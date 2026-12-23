import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type MoshiLineApp } from '../src/server.js';
import { loadEnv } from '../src/config/env.js';
import { createPersonas } from '../src/config/personas.js';
import { MockProvider } from '../src/llm/mock.js';
import { resolveCallbackPersonaId } from '../src/routes/ws.js';
import type { OutboundDispatcher, PlaceCallParams, PlaceCallResult } from '../src/twilio/client.js';

describe('Anti-hallucination async callback worker and correlated hangup', () => {
  let instance: MoshiLineApp | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.app.close();
      instance = null;
    }
  });

  it('waits for agentSpeaking on->off before sending end, starts dial countdown only after hangup, retries busy calls, and delivers answer on reconnect', async () => {
    const placedCalls: PlaceCallParams[] = [];
    const fakeDispatcher: OutboundDispatcher = {
      async placeOutboundCall(params: PlaceCallParams): Promise<PlaceCallResult> {
        placedCalls.push(params);
        return { callSid: `CA_OUT_${placedCalls.length}`, mode: 'simulated' };
      },
    };

    const env = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'mock',
      CALLBACK_DELAY_SECONDS: '0',
      CALLBACK_RETRY_BASE_SECONDS: '1',
      CALLBACK_MAX_RETRIES: '3',
      TWILIO_VALIDATE_SIGNATURE: 'false',
    });

    instance = await createServer({
      env,
      llm: new MockProvider({ chunkDelayMs: 1, chunkSize: 30 }),
      dispatcher: fakeDispatcher,
      originEndFallbackMs: 8000,
      logger: false,
    });

    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    // 1. Origin inbound call triggers nuanced grammar question
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs1: Array<Record<string, unknown>> = [];
    ws1.on('message', (d) => msgs1.push(JSON.parse(d.toString()) as Record<string, unknown>));
    await new Promise<void>((res) => ws1.once('open', () => res()));

    ws1.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_CB_ORIGIN',
        sessionId: 'VX_CB_ORIGIN',
        from: '+14155550777',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: { userPhone: '+14155550777', startingPersonaId: 'ja_standard' },
      }),
    );
    await new Promise((r) => setTimeout(r, 40));

    ws1.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'What is the nuanced difference between wa and ga?',
        last: true,
      }),
    );

    await new Promise((r) => setTimeout(r, 100));
    // Must NOT have hung up or dialed before agentSpeaking off!
    expect(msgs1.some((m) => m.type === 'end')).toBe(false);
    expect(placedCalls.length).toBe(0);

    // Simulate Twilio speaking lifecycle for the Call Back Script
    ws1.send(JSON.stringify({ type: 'info', name: 'agentSpeaking', value: 'on' }));
    ws1.send(JSON.stringify({ type: 'info', name: 'agentSpeaking', value: 'off' }));

    // Wait for 400ms tail buffer + end + dial
    await new Promise((r) => setTimeout(r, 650));

    const endFrame = msgs1.find((m) => m.type === 'end');
    expect(endFrame).toBeDefined();
    const handoff = JSON.parse(String(endFrame?.handoffData)) as { reasonCode: string; jobId: string };
    expect(handoff.reasonCode).toBe('async_callback');
    expect(placedCalls.length).toBe(1);
    expect(placedCalls[0].to).toBe('+14155550777');
    ws1.close();

    // 2. Simulate first outbound attempt returning busy -> retries!
    await instance.worker.handleCallStatus(handoff.jobId, 'busy');
    const retryJob = await instance.store.getCallbackJob(handoff.jobId);
    expect(retryJob?.status).toBe('RETRY_SCHEDULED');
    expect(retryJob?.attempts).toBe(1);

    await new Promise((r) => setTimeout(r, 1150));
    expect(placedCalls.length).toBe(2);

    // 3. Simulate caller answering the outbound callback (direction=outbound, From=Twilio, To=Caller!)
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs2: Array<Record<string, unknown>> = [];
    ws2.on('message', (d) => msgs2.push(JSON.parse(d.toString()) as Record<string, unknown>));
    await new Promise<void>((res) => ws2.once('open', () => res()));

    ws2.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_OUT_2',
        sessionId: 'VX_OUT_2',
        from: '+14155550999', // Twilio number on outbound!
        to: '+14155550777',   // Real caller!
        direction: 'outbound',
        customParameters: { callbackJobId: handoff.jobId },
      }),
    );

    await new Promise((r) => setTimeout(r, 120));
    const spoken = msgs2
      .filter((m) => m.type === 'text' && typeof m.token === 'string')
      .map((m) => m.token as string)
      .join(' ');
    expect(spoken).toContain('は (wa) vs が (ga)');

    const deliveredJob = await instance.store.getCallbackJob(handoff.jobId);
    expect(deliveredJob?.status).toBe('DELIVERED');

    // Verify canonical userPhone was NOT corrupted under Twilio's number!
    expect(await instance.store.getProfile('+14155550999')).toBeNull();
    const userProfile = await instance.store.getProfile('+14155550777');
    expect(userProfile?.pendingCallbackJobId).toBeUndefined();

    ws2.close();
  });

  it('switches callback persona from es_ejecutivo to ja_standard for a Japanese wa vs ga question and delivers examples under ja-JP TTS config', async () => {
    const placedCalls: PlaceCallParams[] = [];
    const fakeDispatcher: OutboundDispatcher = {
      async placeOutboundCall(params: PlaceCallParams): Promise<PlaceCallResult> {
        placedCalls.push(params);
        return { callSid: `CA_OUT_CROSS_${placedCalls.length}`, mode: 'simulated' };
      },
    };

    const env = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'mock',
      CALLBACK_DELAY_SECONDS: '0',
      CALLBACK_RETRY_BASE_SECONDS: '1',
      CALLBACK_MAX_RETRIES: '3',
      TWILIO_VALIDATE_SIGNATURE: 'false',
    });

    instance = await createServer({
      env,
      llm: new MockProvider({ chunkDelayMs: 1, chunkSize: 30 }),
      dispatcher: fakeDispatcher,
      originEndFallbackMs: 8000,
      logger: false,
    });

    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    // 1. Start inbound session active in Spanish persona es_ejecutivo (Elena)
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs1: Array<Record<string, unknown>> = [];
    ws1.on('message', (d) => msgs1.push(JSON.parse(d.toString()) as Record<string, unknown>));
    await new Promise<void>((res) => ws1.once('open', () => res()));

    ws1.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_CB_ES_ORIGIN',
        sessionId: 'VX_CB_ES_ORIGIN',
        from: '+14155550888',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: { userPhone: '+14155550888', startingPersonaId: 'es_ejecutivo' },
      }),
    );
    await new Promise((r) => setTimeout(r, 40));

    const initialConfig = msgs1.find((m) => m.type === 'config') as
      | { session?: { ttsLanguage?: string } }
      | undefined;
    expect(initialConfig?.session?.ttsLanguage).toBe('es-ES');

    // Ask a Japanese wa vs ga grammar question while active in es_ejecutivo
    ws1.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'What is the nuanced difference between wa and ga?',
        last: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 100));

    // Complete speaking lifecycle to end origin call and place outbound callback
    ws1.send(JSON.stringify({ type: 'info', name: 'agentSpeaking', value: 'on' }));
    ws1.send(JSON.stringify({ type: 'info', name: 'agentSpeaking', value: 'off' }));
    await new Promise((r) => setTimeout(r, 650));

    const endFrame = msgs1.find((m) => m.type === 'end');
    expect(endFrame).toBeDefined();
    const handoff = JSON.parse(String(endFrame?.handoffData)) as { reasonCode: string; jobId: string };
    expect(handoff.reasonCode).toBe('async_callback');
    expect(placedCalls.length).toBe(1);
    expect(placedCalls[0].simMeta?.personaId).toBe('ja_standard');

    const createdJob = await instance.store.getCallbackJob(handoff.jobId);
    expect(createdJob?.personaId).toBe('ja_standard');
    expect(createdJob?.language).toBe('Japanese');
    ws1.close();

    // 2. Caller answers outbound callback; verify ja-JP TTS config is sent before Japanese examples
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs2: Array<Record<string, unknown>> = [];
    ws2.on('message', (d) => msgs2.push(JSON.parse(d.toString()) as Record<string, unknown>));
    await new Promise<void>((res) => ws2.once('open', () => res()));

    ws2.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_OUT_CROSS_1',
        sessionId: 'VX_OUT_CROSS_1',
        from: '+14155550999',
        to: '+14155550888',
        direction: 'outbound',
        customParameters: { callbackJobId: handoff.jobId },
      }),
    );

    await new Promise((r) => setTimeout(r, 120));

    const configIndex = msgs2.findIndex((m) => m.type === 'config');
    expect(configIndex).toBeGreaterThanOrEqual(0);
    const callbackConfig = msgs2[configIndex] as {
      session?: { ttsLanguage?: string; transcriptionLanguage?: string };
      language?: Array<{ code: string }>;
    };
    expect(callbackConfig.session?.ttsLanguage).toBe('ja-JP');
    expect(callbackConfig.session?.ttsLanguage).not.toBe('es-ES');
    expect(callbackConfig.session?.transcriptionLanguage).toBe('ja-JP');
    expect(callbackConfig.language?.some((l) => l.code === 'ja-JP')).toBe(true);
    expect(callbackConfig.language?.some((l) => l.code === 'es-ES')).toBe(false);

    const targetTextFrames = msgs2
      .map((m, idx) => ({ msg: m, idx }))
      .filter(({ msg }) => msg.type === 'text' && msg.lang === undefined && typeof msg.token === 'string');
    expect(targetTextFrames.length).toBeGreaterThanOrEqual(2);
    for (const frame of targetTextFrames) {
      expect(frame.idx).toBeGreaterThan(configIndex);
    }
    const targetSpoken = targetTextFrames.map(({ msg }) => String(msg.token)).join(' ');
    expect(targetSpoken).toContain('私は学生です。');
    expect(targetSpoken).toContain('私が学生です。');

    const deliveredJob = await instance.store.getCallbackJob(handoff.jobId);
    expect(deliveredJob?.status).toBe('DELIVERED');
    expect(deliveredJob?.personaId).toBe('ja_standard');

    ws2.close();
  });

  it('resolveCallbackPersonaId keeps matching active personas and falls back to language defaults on mismatch or lobby', () => {
    const personas = createPersonas(loadEnv({ NODE_ENV: 'test' }));

    // Mismatching active language switches to the callback language's default persona
    expect(resolveCallbackPersonaId('es_ejecutivo', 'Japanese', personas)).toBe('ja_standard');
    expect(resolveCallbackPersonaId('es_ejecutivo', 'Mandarin Chinese', personas)).toBe('zh_pro');
    expect(resolveCallbackPersonaId('ja_yakuza', 'Spanish', personas)).toBe('es_socio');

    // Matching active language keeps the active persona
    expect(resolveCallbackPersonaId('ja_yakuza', 'Japanese', personas)).toBe('ja_yakuza');
    expect(resolveCallbackPersonaId('es_ejecutivo', 'Spanish', personas)).toBe('es_ejecutivo');
    expect(resolveCallbackPersonaId('zh_elder', 'Mandarin Chinese', personas)).toBe('zh_elder');

    // General matches any active persona
    expect(resolveCallbackPersonaId('es_ejecutivo', 'General', personas)).toBe('es_ejecutivo');
    expect(resolveCallbackPersonaId('ja_slang', 'General', personas)).toBe('ja_slang');

    // Lobby falls back to language default, or ja_standard for General
    expect(resolveCallbackPersonaId('LOBBY', 'Japanese', personas)).toBe('ja_standard');
    expect(resolveCallbackPersonaId('LOBBY', 'Spanish', personas)).toBe('es_socio');
    expect(resolveCallbackPersonaId('LOBBY', 'Mandarin Chinese', personas)).toBe('zh_pro');
    expect(resolveCallbackPersonaId('LOBBY', 'General', personas)).toBe('ja_standard');
  });
});
