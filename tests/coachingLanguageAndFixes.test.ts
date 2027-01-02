import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type MoshiLineApp } from '../src/server.js';
import { loadEnv } from '../src/config/env.js';
import {
  COACHING_LANGUAGE_LIST,
  DEFAULT_COACHING_LANGUAGE,
  resolveCoachingLanguage,
} from '../src/config/coachingLanguages.js';
import {
  buildPersonaSystemPrompt,
  createPersonas,
  type PersonaId,
} from '../src/config/personas.js';
import { buildPersonaConfigMessage } from '../src/fsm/sessionFsm.js';
import { SegmentStreamParser } from '../src/llm/segmentParser.js';
import type { LLMProvider, LlmStreamEvent, StreamTurnInput, VerifiedGrammarAnswer } from '../src/llm/types.js';
import {
  isLikelyWhisperHallucination,
  normalizeEnglishForNativeVoice,
  resolveEdgeVoiceForRequest,
  VoiceService,
} from '../src/voice/voiceService.js';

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

describe('coaching languages registry & config generation', () => {
  const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' });
  const personas = createPersonas(env);

  it('exposes 15 verified coaching languages with en-US default and prefix fallback', () => {
    expect(DEFAULT_COACHING_LANGUAGE).toBe('en-US');
    expect(COACHING_LANGUAGE_LIST).toHaveLength(15);
    expect(resolveCoachingLanguage('fr').code).toBe('fr-FR');
    expect(resolveCoachingLanguage('en-NG').edgeFemaleVoice).toBe('en-NG-EzinneNeural');
    expect(resolveCoachingLanguage('xx-UNKNOWN').code).toBe('en-US');
  });

  it('never emits duplicate language codes even when coaching language matches target language', () => {
    const cases: Array<[PersonaId, 'fr-FR' | 'en-NG' | 'ja-JP' | 'es-ES' | 'zh-CN']> = [
      ['ja_yakuza', 'fr-FR'],
      ['ja_standard', 'en-NG'],
      ['ja_standard', 'ja-JP'],
      ['es_pana', 'es-ES'],
      ['zh_elder', 'zh-CN'],
      ['zh_pro', 'fr-FR'],
    ];

    for (const [personaId, coachCode] of cases) {
      const msg = buildPersonaConfigMessage(personas[personaId], 'ElevenLabs', coachCode);
      const codes = (msg.language ?? []).map((l) => l.code);
      expect(new Set(codes).size).toBe(codes.length);
      expect(codes).toContain(coachCode);
      const coachEntry = msg.language?.find((l) => l.code === coachCode);
      expect(coachEntry?.ttsProvider).toBe('ElevenLabs');
      expect(coachEntry?.voice).toBeTruthy();
    }
  });

  it('includes coaching language instruction and anti-self-switch rule in system prompt', () => {
    const prompt = buildPersonaSystemPrompt(personas.ja_yakuza, {
      appName: 'MoshiLine',
      isReturningCaller: false,
      coachingLanguage: 'fr-FR',
    });
    expect(prompt).toContain('French (Français, fr-FR)');
    expect(prompt).toContain('NOT English');
    expect(prompt).toContain('NEVER call switch_persona for your own persona ID (ja_yakuza)');
  });

  it('parses <coach>...</coach> tags identically to <en>...</en> without leaking tags', () => {
    const parser = new SegmentStreamParser('target');
    const events = [
      ...parser.push('<coach>Attention à '),
      ...parser.push('la particule!</coach><target>私は学生です。</target>'),
      ...parser.flush(),
    ];
    const spoken = events.filter((e) => e.type === 'token');
    expect(spoken.map((e) => (e.type === 'token' ? `${e.lang}:${e.text}` : ''))).toEqual([
      'en-US:Attention à ',
      'en-US:la particule!',
      'target:私は学生です。',
    ]);
  });
});

describe('VoiceService multilingual coaching & Whisper hallucination guard', () => {
  const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' });
  const personas = createPersonas(env);

  it('uses each persona native-intonation voice for ALL English coaching (en-US & en-NG) when accentMode is target', () => {
    expect(resolveEdgeVoiceForRequest('LOBBY', 'en-US', personas).voice).toBe('en-US-AndrewNeural');
    expect(resolveEdgeVoiceForRequest('ja_yakuza', 'en-US', personas).voice).toBe('ja-JP-KeitaNeural');
    expect(resolveEdgeVoiceForRequest('ja_standard', 'en-US', personas).voice).toBe('ja-JP-NanamiNeural');
    expect(resolveEdgeVoiceForRequest('ja_slang', 'en-NG', personas, 'target').voice).toBe('ja-JP-KeitaNeural');
    expect(resolveEdgeVoiceForRequest('zh_elder', 'en-NG', personas, 'target').voice).toBe('zh-CN-YunyangNeural');
    expect(resolveEdgeVoiceForRequest('es_pana', 'en-US', personas).voice).toBe('es-ES-AlvaroNeural');
    expect(resolveEdgeVoiceForRequest('es_ejecutivo', 'en-US', personas).voice).toBe('es-ES-ElviraNeural');
    expect(resolveEdgeVoiceForRequest('zh_elder', 'en-US', personas).voice).toBe('zh-CN-YunyangNeural');
    expect(resolveEdgeVoiceForRequest('zh_pro', 'en-US', personas).voice).toBe('zh-CN-XiaoxiaoNeural');
    expect(resolveEdgeVoiceForRequest('zh_youth', 'en-US', personas).voice).toBe('zh-CN-XiaoyiNeural');

    // accentMode="native" falls back to the caller's own English locale voice
    expect(resolveEdgeVoiceForRequest('ja_slang', 'en-NG', personas, 'native').voice).toBe('en-NG-AbeoNeural');
    expect(resolveEdgeVoiceForRequest('es_ejecutivo', 'en-NG', personas, 'native').voice).toBe('en-NG-EzinneNeural');
    expect(resolveEdgeVoiceForRequest('ja_yakuza', 'en-US', personas, 'native').voice).toBe('en-US-AndrewNeural');

    // Non-English coaching languages always use their own native voice
    expect(resolveEdgeVoiceForRequest('ja_yakuza', 'fr-FR', personas).voice).toBe('fr-FR-YvesNeural');
    expect(resolveEdgeVoiceForRequest('ja_standard', 'fr-FR', personas).voice).toBe('fr-FR-YvetteNeural');
    expect(resolveEdgeVoiceForRequest('zh_elder', 'hi-IN', personas).voice).toBe('hi-IN-MadhurNeural');
    expect(resolveEdgeVoiceForRequest('ja_yakuza', 'ja-JP', personas).voice).toBe('ja-JP-KeitaNeural');
  });

  it('expands English contractions only when Spanish neural voices speak English', () => {
    expect(normalizeEnglishForNativeVoice("I'll fix it — don't worry, it's fine!", 'es-ES-AlvaroNeural', 'en-US')).toBe(
      'I will fix it — do not worry, it is fine!',
    );
    expect(normalizeEnglishForNativeVoice("I'll fix it!", 'ja-JP-KeitaNeural', 'en-US')).toBe("I'll fix it!");
  });

  it('deduplicates concurrent in-flight TTS requests and shares cache across redundant slow flag', async () => {
    const svc = new VoiceService({
      env,
      personas,
      llmProviderName: 'mock',
    });
    let workerCalls = 0;
    const fakeCallWorker = async () => {
      workerCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return {
        ok: true,
        audioBase64: Buffer.from('fake-mp3').toString('base64'),
        contentType: 'audio/mpeg',
        voice: 'zh-CN-YunyangNeural',
      };
    };
    (svc as unknown as { callWorker: typeof fakeCallWorker }).callWorker = fakeCallWorker;

    // Warmup sends slow=undefined while NeuralPlayer sends slow=true when [slow, low voice] is in the text
    const [r1, r2] = await Promise.all([
      svc.synthesize({ text: personas.zh_elder.entranceLineTarget, lang: 'cmn-CN', personaId: 'zh_elder' }),
      svc.synthesize({ text: personas.zh_elder.entranceLineTarget, lang: 'cmn-CN', personaId: 'zh_elder', slow: true }),
    ]);

    expect(workerCalls).toBe(1);
    expect(r1.audio.toString()).toBe('fake-mp3');
    expect(r2.audio.toString()).toBe('fake-mp3');
    expect(r2.cached).toBe(true);

    const r3 = await svc.synthesize({
      text: personas.zh_elder.entranceLineTarget,
      lang: 'cmn-CN',
      personaId: 'zh_elder',
      slow: true,
    });
    expect(workerCalls).toBe(1);
    expect(r3.cached).toBe(true);
    svc.close();
  });

  it('filters short Whisper silence hallucinations while preserving real short phrases', () => {
    expect(isLikelyWhisperHallucination('Thank you.', 32000)).toBe(true);
    expect(isLikelyWhisperHallucination('Thanks for watching!', 48000)).toBe(true);
    expect(isLikelyWhisperHallucination('MoshiLine Japanese tutoring with Haruka', 120000)).toBe(true);
    expect(isLikelyWhisperHallucination('...', 16000)).toBe(true);

    expect(isLikelyWhisperHallucination('Hai', 32000)).toBe(false);
    expect(isLikelyWhisperHallucination('Hola Mateo', 32000)).toBe(false);
    expect(isLikelyWhisperHallucination('Ni hao', 32000)).toBe(false);
    expect(isLikelyWhisperHallucination('Switch to Elena', 32000)).toBe(false);
    expect(isLikelyWhisperHallucination('Thank you', 160000)).toBe(false);
  });
});

describe('WebSocket coaching language, direct start, and repeat-loop fixes', () => {
  let instance: MoshiLineApp | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.app.close();
      instance = null;
    }
  });

  it('starts directly in ja_yakuza with French coaching, switches coaching mid-call, and ignores self-switch loops', async () => {
    const capturedCalls: StreamTurnInput[] = [];
    let attempt = 0;

    const fakeLlm: LLMProvider = {
      name: 'mock',
      async *streamTurn(input: StreamTurnInput): AsyncGenerator<LlmStreamEvent, void, unknown> {
        capturedCalls.push(input);
        attempt += 1;
        if (attempt === 1) {
          // Simulate buggy LLM trying to switch_persona to the ALREADY active persona!
          yield {
            type: 'tool_call',
            name: 'switch_persona',
            args: { personaId: input.activePersonaId as PersonaId },
          };
          yield { type: 'done' };
          return;
        }
        yield {
          type: 'token',
          text: '<en>Bien essayé !</en><target>いいぞ、続けろ！</target>',
        };
        yield { type: 'done' };
      },
      async verifyGrammarRule(): Promise<VerifiedGrammarAnswer> {
        return {
          ruleSummary: 'test',
          spokenExplanationEn: 'test',
          targetExample: '',
          secondExample: '',
          commonMistake: '',
          sources: [],
        };
      },
      async summarizeCall(): Promise<string> {
        return '';
      },
    };

    const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock', TWILIO_VALIDATE_SIGNATURE: 'false' });
    instance = await createServer({ env, llm: fakeLlm, logger: false });
    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = instance.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const { ws, received, waitFor } = await openWs(port);
    ws.send(
      JSON.stringify({
        type: 'setup',
        callSid: 'CA_COACH_1',
        sessionId: 'VX_COACH_1',
        from: '+14155550202',
        to: '+14155550999',
        direction: 'inbound',
        customParameters: {
          userPhone: '+14155550202',
          startingPersonaId: 'ja_yakuza',
          coachingLanguage: 'fr-FR',
          announceStart: 'true',
        },
      }),
    );

    const cfg = await waitFor(
      (m) =>
        m.type === 'config' &&
        Array.isArray(m.language) &&
        m.language.some((l) => (l as { code?: string }).code === 'fr-FR'),
    );
    expect((cfg.session as { ttsLanguage?: string }).ttsLanguage).toBe('ja-JP');

    const frIntro = await waitFor(
      (m) => m.type === 'text' && m.lang === 'fr-FR' && typeof m.token === 'string' && m.token.includes('français'),
    );
    expect(frIntro).toBeTruthy();

    // Caller speaks -> LLM erroneously returns switch_persona(ja_yakuza) -> server must retry with disableSwitchTool=true!
    const preTurnLen = received.length;
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Konnichiwa', lang: 'ja-JP', last: true }));
    await waitFor(
      (m) =>
        received.indexOf(m) >= preTurnLen &&
        m.type === 'text' &&
        typeof m.token === 'string' &&
        m.token.includes('続けろ'),
    );
    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0].disableSwitchTool).toBe(false);
    expect(capturedCalls[1].disableSwitchTool).toBe(true);
    expect(received.slice(preTurnLen).some((m) => m.type === 'text' && m.lang === 'fr-FR' && String(m.token).includes('Bien essayé'))).toBe(true);

    // Switch coaching language mid-call to en-NG
    ws.send(JSON.stringify({ type: 'set_coaching_language', coachingLanguage: 'en-NG' }));
    await waitFor(
      (m) =>
        m.type === 'config' &&
        Array.isArray(m.language) &&
        m.language.some((l) => (l as { code?: string }).code === 'en-NG'),
    );

    // Verify switching to es_pana resets history so prior Japanese turn doesn't leak into Spanish persona
    ws.send(JSON.stringify({ type: 'dtmf', digit: '4' }));
    await waitFor((m) => m.type === 'config' && (m.session as { ttsLanguage?: string }).ttsLanguage === 'es-ES');
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Hola Mateo', lang: 'es-ES', last: true }));
    await new Promise((r) => setTimeout(r, 150));
    const mateoCall = capturedCalls[capturedCalls.length - 1];
    expect(mateoCall.activePersonaId).toBe('es_pana');
    expect(mateoCall.messages.some((m) => m.content.includes('Konnichiwa'))).toBe(false);
    expect(mateoCall.messages.some((m) => m.content.includes('Mateo'))).toBe(true);

    ws.close();
  });
});
