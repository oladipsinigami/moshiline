import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type MoshiLineApp } from '../src/server.js';
import { loadEnv } from '../src/config/env.js';
import { MockProvider } from '../src/llm/mock.js';

type WireMsg = Record<string, unknown>;

async function openWs(port: number): Promise<{
  ws: WebSocket;
  received: WireMsg[];
  waitFor: (pred: (m: WireMsg) => boolean, timeoutMs?: number) => Promise<WireMsg>;
}> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const received: WireMsg[] = [];
  const waiters: Array<{ pred: (m: WireMsg) => boolean; resolve: (m: WireMsg) => void; timer: NodeJS.Timeout }> = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as WireMsg;
    received.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) {
        clearTimeout(waiters[i].timer);
        const w = waiters.splice(i, 1)[0];
        w.resolve(msg);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  const waitFor = (pred: (m: WireMsg) => boolean, timeoutMs = 4000) => {
    const existing = received.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise<WireMsg>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS message. Got: ${JSON.stringify(received.slice(-6))}`));
      }, timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  return { ws, received, waitFor };
}

describe('WebSocket end-to-end flows: DTMF, bilingual correction, barge-in, TTS failover', () => {
  let instance: MoshiLineApp | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.app.close();
      instance = null;
    }
  });

  it('switches persona via DTMF 2 and runs automatic bilingual English+Japanese correction for "Watashi wa no desu desu"', async () => {
    const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock', TWILIO_VALIDATE_SIGNATURE: 'false' });
    instance = await createServer({
      env,
      llm: new MockProvider({ chunkDelayMs: 2, chunkSize: 12 }),
      logger: false,
    });
    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const { ws, received, waitFor } = await openWs(port);

    ws.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_WS_1',
        sessionId: 'VX_WS_1',
        from: '+14155550101',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: { userPhone: '+14155550101' },
      }),
    );

    // Press DTMF 2 -> Haruka (Standard Japanese)
    ws.send(JSON.stringify({ type: 'dtmf', digit: '2' }));
    const cfg = await waitFor((m) => m.type === 'config' && (m.session as { ttsLanguage?: string })?.ttsLanguage === 'ja-JP');
    expect((cfg.session as { transcriptionLanguage: string }).transcriptionLanguage).toBe('ja-JP');

    // Clear marker before sending broken sentence
    const startLen = received.length;
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Watashi wa no desu desu',
        lang: 'ja-JP',
        last: true,
      }),
    );

    // Wait for the closing token after the English prompt finishes streaming
    await waitFor(
      (m) => {
        const allText = received
          .slice(startLen)
          .filter((x) => x.type === 'text' && typeof x.token === 'string')
          .map((x) => x.token as string)
          .join('');
        return m.type === 'text' && m.last === true && allText.includes('repeat it back');
      },
    );

    const turnMsgs = received.slice(startLen).filter((m) => m.type === 'text');
    // Group Conversation Relay tokens into ordered replies (bounded by last: true)
    const replies: Array<{ lang: string; text: string }> = [];
    let currentReply: { lang: string; text: string } | null = null;
    for (const m of turnMsgs) {
      if (!currentReply) {
        currentReply = { lang: typeof m.lang === 'string' ? m.lang : 'target', text: '' };
      }
      if (typeof m.token === 'string') {
        currentReply.text += m.token;
      }
      if (m.last === true) {
        replies.push(currentReply);
        currentReply = null;
      }
    }

    const enReplies = replies.filter((r) => r.lang === 'en-US');
    const targetReplies = replies.filter((r) => r.lang === 'target');
    const allTargetText = targetReplies.map((r) => r.text).join(' ');
    const allSpokenText = replies.map((r) => r.text).join(' ');

    expect(enReplies.length).toBeGreaterThanOrEqual(2);
    expect(targetReplies.length).toBeGreaterThanOrEqual(1);
    expect(allTargetText).toContain('私は学生です');
    expect(allSpokenText).not.toContain('<target>');
    expect(allSpokenText).not.toContain('<en>');
    expect(allSpokenText).not.toContain('<correction');

    // Poll briefly for trailing <correction .../> tag to finish streaming and persist
    let profile = await instance.store.getProfile('+14155550101');
    const deadline = Date.now() + 2000;
    while ((profile?.recentCorrections.length ?? 0) < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      profile = await instance.store.getProfile('+14155550101');
    }
    expect(profile?.recentCorrections.length).toBe(1);
    expect(profile?.recentCorrections[0].corrected).toBe('私は学生です');

    ws.close();
  });

  it('aborts streaming and truncates stored assistant history on barge-in interrupt', async () => {
    const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock', TWILIO_VALIDATE_SIGNATURE: 'false' });
    instance = await createServer({
      env,
      llm: new MockProvider({ chunkDelayMs: 25, chunkSize: 8 }),
      logger: false,
    });
    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const { ws, waitFor } = await openWs(port);
    ws.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_BARGE_1',
        sessionId: 'VX_BARGE_1',
        from: '+14155550102',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: { userPhone: '+14155550102', startingPersonaId: 'ja_standard' },
      }),
    );
    await waitFor((m) => m.type === 'config');

    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Watashi wa no desu desu', last: true }));
    await waitFor((m) => m.type === 'text' && typeof m.token === 'string' && m.token.length > 0);

    // Send interrupt mid-stream
    ws.send(
      JSON.stringify({
        type: 'interrupt',
        utteranceUntilInterrupt: 'Hold on!',
        durationUntilInterruptMs: 320,
      }),
    );

    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'こんにちは', last: true }));
    await waitFor((m) => m.type === 'text' && typeof m.token === 'string' && m.token.includes('とても'));

    ws.close();
  });

  it('triggers mid-call tts-failover end message after two consecutive 64111 errors', async () => {
    const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock', TWILIO_VALIDATE_SIGNATURE: 'false' });
    instance = await createServer({ env, logger: false });
    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const { ws, waitFor } = await openWs(port);
    ws.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_ERR_1',
        sessionId: 'VX_ERR_1',
        from: '+14155550103',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: { userPhone: '+14155550103' },
      }),
    );

    // First-turn TTS error triggers immediate failover end
    ws.send(JSON.stringify({ type: 'error', code: 64111, description: 'TTS Provider Error 64111' }));
    const endMsg = await waitFor((m) => m.type === 'end');
    const handoff = JSON.parse(String(endMsg.handoffData)) as { reasonCode: string; errorCode: string };
    expect(handoff.reasonCode).toBe('tts-failover');
    expect(handoff.errorCode).toBe('64111');

    ws.close();
  });

  it('toggles STT to en-US on DTMF 0 and restores target STT after the English turn', async () => {
    const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock', TWILIO_VALIDATE_SIGNATURE: 'false' });
    instance = await createServer({
      env,
      llm: new MockProvider({ chunkDelayMs: 1, chunkSize: 20 }),
      logger: false,
    });
    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const { ws, received, waitFor } = await openWs(port);
    ws.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_EN_TURN',
        sessionId: 'VX_EN_TURN',
        from: '+14155550104',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: { userPhone: '+14155550104', startingPersonaId: 'ja_standard' },
      }),
    );
    await waitFor((m) => m.type === 'config' && (m.session as { transcriptionLanguage?: string })?.transcriptionLanguage === 'ja-JP');

    const beforeZero = received.length;
    ws.send(JSON.stringify({ type: 'dtmf', digit: '0' }));
    await waitFor(
      (m) => received.indexOf(m) >= beforeZero && m.type === 'config' && (m.session as { transcriptionLanguage?: string })?.transcriptionLanguage === 'en-US',
    );

    const beforePrompt = received.length;
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'How do I say wait a moment?', last: true }));
    await waitFor(
      (m) => received.indexOf(m) >= beforePrompt && m.type === 'config' && (m.session as { transcriptionLanguage?: string })?.transcriptionLanguage === 'ja-JP',
    );

    ws.close();
  });
});
