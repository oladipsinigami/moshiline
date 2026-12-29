import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type MoshiLineApp } from '../src/server.js';
import { loadEnv } from '../src/config/env.js';
import { createLlmProvider } from '../src/llm/index.js';
import { createPersonas } from '../src/config/personas.js';
import {
  VoiceService,
  VoiceUnavailableError,
  type VoiceCapabilities,
  type VoiceServiceLike,
} from '../src/voice/voiceService.js';

function createFakeVoiceService(opts: { failTts?: boolean; failStt?: boolean } = {}): VoiceServiceLike {
  const caps: VoiceCapabilities = {
    ttsProvider: 'edge-tts',
    sttProvider: 'faster-whisper',
    neuralTts: true,
    serverStt: true,
    llmProvider: 'mock',
  };
  return {
    getCapabilities: () => caps,
    async warmup(opts) {
      return {
        warmed: true,
        provider: 'faster-whisper',
        loadMs: 120,
        ...(opts?.greetingText ? { greetingCached: true } : {}),
      };
    },
    async synthesize(req) {
      if (opts.failTts) {
        throw new VoiceUnavailableError('TTS offline');
      }
      return {
        audio: Buffer.from(`MP3:${req.personaId ?? 'LOBBY'}:${req.text}`),
        contentType: 'audio/mpeg',
        provider: 'edge-tts',
        voice: 'ja-JP-NanamiNeural',
        cached: false,
      };
    },
    async transcribe(req) {
      if (opts.failStt) {
        throw new VoiceUnavailableError('STT offline');
      }
      return {
        text: `transcribed(${req.audio.length}B)`,
        language: 'ja',
        provider: 'faster-whisper',
        durationMs: 42,
      };
    },
    close() {
      // noop
    },
  };
}

describe('Voice API routes (/api/voice/*)', () => {
  let instance: MoshiLineApp | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.app.close();
      instance = null;
    }
  });

  it('reports live voice capabilities on GET /api/voice/capabilities and preloads via POST /api/voice/warmup', async () => {
    instance = await createServer({
      env: loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' }),
      voiceService: createFakeVoiceService(),
      logger: false,
    });

    const res = await instance.app.inject({
      method: 'GET',
      url: '/api/voice/capabilities',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ttsProvider: 'edge-tts',
      sttProvider: 'faster-whisper',
      neuralTts: true,
      serverStt: true,
      llmProvider: 'mock',
    });

    const warmRes = await instance.app.inject({
      method: 'POST',
      url: '/api/voice/warmup',
      payload: { greetingText: 'Welcome to MoshiLine.', personaId: 'LOBBY' },
    });
    expect(warmRes.statusCode).toBe(200);
    expect(warmRes.json()).toEqual({
      warmed: true,
      provider: 'faster-whisper',
      loadMs: 120,
      greetingCached: true,
    });
  });

  it('returns audio/mpeg and voice headers on valid POST /api/voice/tts, 400 on invalid body, and 503 when unavailable', async () => {
    instance = await createServer({
      env: loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' }),
      voiceService: createFakeVoiceService(),
      logger: false,
    });

    const okRes = await instance.app.inject({
      method: 'POST',
      url: '/api/voice/tts',
      payload: { text: 'こんにちは', lang: 'ja-JP', personaId: 'ja_standard' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['content-type']).toBe('audio/mpeg');
    expect(okRes.headers['x-voice-provider']).toBe('edge-tts');
    expect(okRes.headers['x-voice-name']).toBe('ja-JP-NanamiNeural');
    expect(okRes.headers['x-voice-cached']).toBe('0');
    expect(okRes.rawPayload.toString('utf8')).toBe('MP3:ja_standard:こんにちは');

    const badRes = await instance.app.inject({
      method: 'POST',
      url: '/api/voice/tts',
      payload: { text: '' },
    });
    expect(badRes.statusCode).toBe(400);

    await instance.app.close();
    instance = await createServer({
      env: loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' }),
      voiceService: createFakeVoiceService({ failTts: true }),
      logger: false,
    });

    const failRes = await instance.app.inject({
      method: 'POST',
      url: '/api/voice/tts',
      payload: { text: 'Hello' },
    });
    expect(failRes.statusCode).toBe(503);
    expect(failRes.json()).toMatchObject({ fallback: 'browser_tts' });
  });

  it('skips tiny audio buffers and transcribes valid raw audio buffers on POST /api/voice/stt', async () => {
    instance = await createServer({
      env: loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' }),
      voiceService: createFakeVoiceService(),
      logger: false,
    });

    const shortRes = await instance.app.inject({
      method: 'POST',
      url: '/api/voice/stt?personaId=ja_standard',
      headers: { 'content-type': 'audio/webm' },
      payload: Buffer.alloc(200, 1),
    });
    expect(shortRes.statusCode).toBe(200);
    expect(shortRes.json()).toEqual({ text: '', skipped: true, provider: 'none' });

    const validAudio = Buffer.alloc(1600, 7);
    const okRes = await instance.app.inject({
      method: 'POST',
      url: '/api/voice/stt?personaId=ja_standard&lang=auto',
      headers: { 'content-type': 'audio/webm' },
      payload: validAudio,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({
      text: 'transcribed(1600B)',
      language: 'ja',
      provider: 'faster-whisper',
      durationMs: 42,
    });
  });

  it('constructs ollama and custom OPENAI_BASE_URL providers without requiring paid OpenAI keys', () => {
    const logs: string[] = [];
    const logger = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) };

    const ollamaEnv = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'ollama',
      OLLAMA_MODEL: 'qwen2.5:3b',
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1',
    });
    const ollamaLlm = createLlmProvider(ollamaEnv, logger);
    expect(ollamaLlm.name).toBe('ollama');
    expect(logs.some((l) => l.includes('ollama (qwen2.5:3b'))).toBe(true);

    const compatEnv = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'test-key',
      OPENAI_BASE_URL: 'https://example.com/v1',
    });
    const compatLlm = createLlmProvider(compatEnv, logger);
    expect(compatLlm.name).toBe('openai');
  });

  it('reports groq-whisper STT capability when OPENAI_BASE_URL points to Groq', () => {
    const groqEnv = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'gsk_test_key',
      OPENAI_BASE_URL: 'https://api.groq.com/openai/v1',
      OPENAI_STT_MODEL: 'whisper-large-v3-turbo',
    });
    const groqSvc = new VoiceService({
      env: groqEnv,
      personas: createPersonas(groqEnv),
      llmProviderName: 'openai',
    });
    expect(groqSvc.getCapabilities().sttProvider).toBe('groq-whisper');
    groqSvc.close();

    const openaiEnv = loadEnv({
      NODE_ENV: 'test',
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk_test_key',
      OPENAI_BASE_URL: '',
    });
    const openaiSvc = new VoiceService({
      env: openaiEnv,
      personas: createPersonas(openaiEnv),
      llmProviderName: 'openai',
    });
    expect(openaiSvc.getCapabilities().sttProvider).toBe('openai-whisper');
    openaiSvc.close();
  });
});
