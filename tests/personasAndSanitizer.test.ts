import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import {
  buildElevenLabsVoiceString,
  createPersonas,
  getEnglishVoiceForPersona,
  validateVoiceString,
} from '../src/config/personas.js';
import { sanitizeForTts } from '../src/llm/sanitizer.js';
import { checkScriptCompliance } from '../src/fsm/telemetry.js';
import { buildPersonaConfigMessage } from '../src/fsm/sessionFsm.js';

describe('personas and voice validation', () => {
  const env = loadEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'mock' });
  const personas = createPersonas(env);

  it('defines all 9 unique personas with valid DTMF 1-9 and Turn Detection rules', () => {
    const list = Object.values(personas);
    expect(list).toHaveLength(9);
    const digits = new Set(list.map((p) => p.dtmfDigit));
    expect(digits.size).toBe(9);

    for (const p of list) {
      expect(p.turnDetection.turnMinSilence).toBeGreaterThanOrEqual(100);
      expect(p.turnDetection.turnMinSilence).toBeLessThanOrEqual(2000);
      expect(p.turnDetection.speechTimeout).toBeGreaterThanOrEqual(p.turnDetection.turnMinSilence + 300);
      expect(p.turnDetection.speechTimeout).toBeLessThanOrEqual(5000);
      expect(p.turnDetection.eotThreshold).toBeGreaterThanOrEqual(0.5);
      expect(p.turnDetection.eotThreshold).toBeLessThanOrEqual(0.9);
    }
  });

  it('rejects numeric speed != 1.0 on ElevenLabs v3/v4 voice strings', () => {
    expect(() =>
      buildElevenLabsVoiceString('UgBBYS2sOqTuMpoF3BR0', 'v4', 0.4, 0.8, 1.2),
    ).toThrow(/speed != 1\.0/);
    expect(() =>
      validateVoiceString('UgBBYS2sOqTuMpoF3BR0-v4-1.2_0.4_0.8', 'ElevenLabs'),
    ).toThrow(/speed=1\.2/);
    expect(buildElevenLabsVoiceString('UgBBYS2sOqTuMpoF3BR0', 'v4', 0.4, 0.8)).toBe(
      'UgBBYS2sOqTuMpoF3BR0-v4-0.4_0.8',
    );
  });

  it('decouples Mandarin TTS (cmn-CN) from Deepgram STT (zh-CN / nova-2-general) with unique config codes', () => {
    const msg = buildPersonaConfigMessage(personas.zh_elder, 'ElevenLabs');
    expect(msg.session.ttsLanguage).toBe('cmn-CN');
    expect(msg.session.transcriptionLanguage).toBe('zh-CN');
    const codes = msg.language?.map((l) => l.code) ?? [];
    expect(codes).toEqual(['cmn-CN', 'zh-CN', 'en-US']);
    expect(new Set(codes).size).toBe(3);

    const sttEntry = msg.language?.find((l) => l.code === 'zh-CN');
    expect(sttEntry?.speechModel).toBe('nova-2-general');
    expect(sttEntry?.transcriptionProvider).toBe('Deepgram');

    // Same-voice bilingual sync on ElevenLabs
    const cmnVoice = msg.language?.find((l) => l.code === 'cmn-CN')?.voice;
    const enVoice = msg.language?.find((l) => l.code === 'en-US')?.voice;
    expect(enVoice).toBe(cmnVoice);
  });

  it('switches en-US backup voice cleanly when active TTS provider fails over to Google', () => {
    const msg = buildPersonaConfigMessage(personas.ja_yakuza, 'Google');
    expect(msg.language?.find((l) => l.code === 'ja-JP')?.voice).toBe(personas.ja_yakuza.voice.googleVoice);
    expect(msg.language?.find((l) => l.code === 'en-US')?.voice).toBe(
      getEnglishVoiceForPersona(personas.ja_yakuza, 'Google'),
    );
  });
});

describe('provider-aware TTS sanitizer', () => {
  it('preserves allowlisted ElevenLabs v4 audio tags and strips [neutral], markdown, and SSML', () => {
    const out = sanitizeForTts(
      '[gruff] **Oi**, <break time="1s"/> [unknownTag] 俺は [slowly] 学生だ。[neutral] ',
      { ttsProvider: 'ElevenLabs', elevenLabsModel: 'v4' },
    );
    expect(out).toContain('[gruff]');
    expect(out).toContain('[slowly]');
    expect(out).not.toContain('[neutral]');
    expect(out).not.toContain('[unknownTag]');
    expect(out).not.toContain('**');
    expect(out).not.toContain('<break');
    // Streaming trailing space preserved
    expect(out.endsWith(' ')).toBe(true);
  });

  it('strips ALL bracketed audio tags when provider fails over to Google or Amazon', () => {
    const out = sanitizeForTts('[gruff] おい、[slow, low voice] 俺は学生だ。', {
      ttsProvider: 'Google',
    });
    expect(out).not.toContain('[');
    expect(out).not.toContain(']');
    expect(out).not.toContain('gruff');
    expect(out).toContain('おい、');
  });
});

describe('script compliance drift telemetry', () => {
  const personas = createPersonas(loadEnv({ NODE_ENV: 'test' }));

  it('detects Japanese/Chinese/Spanish script compliance accurately', () => {
    expect(checkScriptCompliance(personas.ja_standard, '[slowly] 私は学生です。').compliant).toBe(true);
    expect(checkScriptCompliance(personas.ja_standard, 'I am a student in English').compliant).toBe(false);
    expect(checkScriptCompliance(personas.zh_elder, '[slow, low voice] 您好，请教一下。').compliant).toBe(true);
    expect(checkScriptCompliance(personas.es_ejecutivo, 'Buenos días, ¿cómo está usted?').compliant).toBe(true);
  });
});
