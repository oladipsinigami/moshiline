import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenAI, { toFile } from 'openai';
import {
  resolveCoachingLanguage,
} from '../config/coachingLanguages.js';
import type { AppEnv } from '../config/env.js';
import {
  getPersonaGender,
  type PersonaDefinition,
  type PersonaId,
  type SessionPersonaKey,
} from '../config/personas.js';

export interface EdgeVoiceSpec {
  voice: string;
  rate: string;
  pitch: string;
}

export interface PersonaEdgeVoicePair {
  target: EdgeVoiceSpec;
  en: EdgeVoiceSpec;
}

/**
 * Verified Microsoft Edge Neural voices for every MoshiLine persona and Lobby.
 * Active personas use their OWN native voice for both target speech and English coaching,
 * giving authentic Japanese / Spanish / Mandarin intonation even when coaching in English.
 */
export const EDGE_VOICE_PROFILES: Record<SessionPersonaKey, PersonaEdgeVoicePair> = {
  LOBBY: {
    target: { voice: 'en-US-AndrewNeural', rate: '+0%', pitch: '+0Hz' },
    en: { voice: 'en-US-AndrewNeural', rate: '+0%', pitch: '+0Hz' },
  },
  ja_yakuza: {
    target: { voice: 'ja-JP-KeitaNeural', rate: '-4%', pitch: '-8Hz' },
    en: { voice: 'ja-JP-KeitaNeural', rate: '-2%', pitch: '-6Hz' },
  },
  ja_standard: {
    target: { voice: 'ja-JP-NanamiNeural', rate: '+0%', pitch: '+0Hz' },
    en: { voice: 'ja-JP-NanamiNeural', rate: '+0%', pitch: '+0Hz' },
  },
  ja_slang: {
    target: { voice: 'ja-JP-KeitaNeural', rate: '+8%', pitch: '+4Hz' },
    en: { voice: 'ja-JP-KeitaNeural', rate: '+6%', pitch: '+4Hz' },
  },
  es_pana: {
    target: { voice: 'es-ES-AlvaroNeural', rate: '+8%', pitch: '+0Hz' },
    en: { voice: 'es-ES-AlvaroNeural', rate: '+6%', pitch: '+0Hz' },
  },
  es_ejecutivo: {
    target: { voice: 'es-ES-ElviraNeural', rate: '+0%', pitch: '+0Hz' },
    en: { voice: 'es-ES-ElviraNeural', rate: '+0%', pitch: '+0Hz' },
  },
  es_socio: {
    target: { voice: 'es-MX-JorgeNeural', rate: '+0%', pitch: '-2Hz' },
    en: { voice: 'es-MX-JorgeNeural', rate: '+0%', pitch: '-2Hz' },
  },
  zh_elder: {
    target: { voice: 'zh-CN-YunyangNeural', rate: '-10%', pitch: '-8Hz' },
    en: { voice: 'zh-CN-YunyangNeural', rate: '-8%', pitch: '-6Hz' },
  },
  zh_pro: {
    target: { voice: 'zh-CN-XiaoxiaoNeural', rate: '+0%', pitch: '+0Hz' },
    en: { voice: 'zh-CN-XiaoxiaoNeural', rate: '+0%', pitch: '+0Hz' },
  },
  zh_youth: {
    target: { voice: 'zh-CN-XiaoyiNeural', rate: '+6%', pitch: '+6Hz' },
    en: { voice: 'zh-CN-XiaoyiNeural', rate: '+4%', pitch: '+4Hz' },
  },
};

export interface SynthesizeRequest {
  text: string;
  lang?: string;
  personaId?: string;
  slow?: boolean;
  accentMode?: 'target' | 'native';
}

export interface SynthesizeResult {
  audio: Buffer;
  contentType: string;
  provider: string;
  voice: string;
  cached: boolean;
}

export interface TranscribeRequest {
  audio: Buffer;
  mimeType?: string;
  personaId?: string;
  langHint?: string;
}

export interface TranscribeResult {
  text: string;
  language: string | null;
  provider: string;
  durationMs: number;
}

export interface VoiceCapabilities {
  ttsProvider: string;
  sttProvider: string;
  neuralTts: boolean;
  serverStt: boolean;
  llmProvider: string;
}

export interface WarmupOptions {
  greetingText?: string;
  personaId?: string;
  coachingLanguage?: string;
  accentMode?: 'target' | 'native';
}

export interface WarmupResult {
  warmed: boolean;
  provider: string;
  loadMs?: number;
  greetingCached?: boolean;
}

export interface VoiceServiceLike {
  synthesize(req: SynthesizeRequest): Promise<SynthesizeResult>;
  transcribe(req: TranscribeRequest): Promise<TranscribeResult>;
  getCapabilities(): VoiceCapabilities;
  warmup(opts?: WarmupOptions): Promise<WarmupResult>;
  close(): void;
}

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LoggerLike {
  info: (msg: string) => void;
  warn: (msg: string) => void;
}

const MAX_TTS_CACHE_ENTRIES = 120;
const WORKER_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../scripts/voice_worker.py',
);

function parseSignedInt(raw: string, unit: string): number {
  const m = raw.match(new RegExp(`^([+-]?\\d+)${unit}$`));
  return m ? Number(m[1]) : 0;
}

function formatSigned(val: number, unit: string, min: number, max: number): string {
  const clamped = Math.max(min, Math.min(max, Math.round(val)));
  return `${clamped >= 0 ? '+' : ''}${clamped}${unit}`;
}

function extractTagProsody(rawText: string, base: EdgeVoiceSpec, forceSlow?: boolean): {
  cleanText: string;
  rate: string;
  pitch: string;
} {
  let rateVal = parseSignedInt(base.rate, '%');
  let pitchVal = parseSignedInt(base.pitch, 'Hz');
  let slowApplied = false;

  const tags = [...rawText.matchAll(/\[([^\[\]]*)\]/g)].map((m) => m[1].trim().toLowerCase());
  for (const tag of tags) {
    if (tag.includes('slow, low voice')) {
      rateVal = Math.min(rateVal, -16);
      pitchVal = Math.min(pitchVal, -10);
      slowApplied = true;
    } else if (tag.includes('slow')) {
      rateVal = Math.min(rateVal, -18);
      slowApplied = true;
    } else if (tag.includes('fast') || tag.includes('brisk')) {
      rateVal = Math.max(rateVal, 12);
    } else if (tag.includes('gruff') || tag.includes('stern')) {
      pitchVal = Math.min(pitchVal, -10);
    } else if (tag.includes('excited') || tag.includes('cheerful')) {
      rateVal = Math.max(rateVal, 10);
      pitchVal = Math.max(pitchVal, 8);
    }
  }

  if (forceSlow && !slowApplied) {
    rateVal = Math.min(rateVal, -18);
  }

  const cleanText = rawText
    .replace(/\[[^\[\]]*\]/g, '')
    .replace(/\*+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    cleanText,
    rate: formatSigned(rateVal, '%', -25, 18),
    pitch: formatSigned(pitchVal, 'Hz', -14, 12),
  };
}

const WHISPER_SILENCE_PHRASES = new Set([
  'thank you',
  'thanks for watching',
  'thank you for watching',
  'thanks for listening',
  'thank you for listening',
  'subscribe',
  'please subscribe',
  'you',
  'bye',
  'bye bye',
  'okay',
  'so',
  'hmm',
  'uh',
  'um',
  'ah',
  'oh',
]);

/**
 * Filters common Whisper silence/noise hallucinations on short audio clips
 * while preserving genuine short caller replies like "Hai", "Hola", "Ni hao".
 */
export function isLikelyWhisperHallucination(text: string, audioBytes: number): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();

  // Prompt echo guards (never legitimate caller speech)
  if (
    lower.includes('moshi line') ||
    lower.includes('moshiline') && lower.includes('tutoring') ||
    lower.includes('caller may speak') ||
    lower.includes('subtitles by') ||
    lower.includes('amara.org') ||
    lower.includes('captions by')
  ) {
    return true;
  }

  // Punctuation / symbols only
  if (/^[\s.,!?…\-_~'"()\[\]♪♫*]+$/.test(trimmed)) {
    return true;
  }

  // Boilerplate silence hallucinations on short audio (< ~2.8s at 16kHz 16-bit mono PCM)
  if (audioBytes < 90000) {
    const norm = lower.replace(/[.,!?…'"♪♫]+/g, '').replace(/\s+/g, ' ').trim();
    if (WHISPER_SILENCE_PHRASES.has(norm)) {
      return true;
    }
    if (norm.startsWith('thank you for watching') || norm.startsWith('thanks for watching')) {
      return true;
    }
  }

  return false;
}

const EN_CONTRACTIONS: Array<[RegExp, string]> = [
  [/\bI'll\b/gi, 'I will'],
  [/\bI'm\b/gi, 'I am'],
  [/\blet's\b/gi, 'let us'],
  [/\bdon't\b/gi, 'do not'],
  [/\bcan't\b/gi, 'cannot'],
  [/\byou're\b/gi, 'you are'],
  [/\bit's\b/gi, 'it is'],
  [/\bthat's\b/gi, 'that is'],
  [/\bwon't\b/gi, 'will not'],
  [/\bwe'll\b/gi, 'we will'],
  [/\byou'll\b/gi, 'you will'],
  [/\bdidn't\b/gi, 'did not'],
  [/\bdoesn't\b/gi, 'does not'],
  [/\bisn't\b/gi, 'is not'],
  [/\baren't\b/gi, 'are not'],
];

/**
 * Spanish neural voices spell out some English contractions letter-by-letter (e.g. "I'll").
 * Expand common contractions cleanly only when an `es-*` voice speaks English text.
 */
export function normalizeEnglishForNativeVoice(text: string, voice: string, lang: string): string {
  const normVoice = voice.toLowerCase();
  const normLang = (lang || 'en-US').trim().toLowerCase();
  if (!normVoice.startsWith('es-') || !normLang.startsWith('en')) {
    return text;
  }
  let out = text;
  for (const [pattern, replacement] of EN_CONTRACTIONS) {
    out = out.replace(pattern, (match) =>
      match[0] === match[0].toUpperCase() && replacement[0] !== 'I'
        ? replacement[0].toUpperCase() + replacement.slice(1)
        : replacement,
    );
  }
  return out;
}

export function resolveEdgeVoiceForRequest(
  personaKey: SessionPersonaKey,
  lang: string,
  personas: Record<PersonaId, PersonaDefinition>,
  accentMode: 'target' | 'native' = 'target',
): EdgeVoiceSpec {
  const pair = EDGE_VOICE_PROFILES[personaKey];
  const normLang = (lang || 'en-US').trim().toLowerCase();
  const prefix = normLang.split(/[-_]/)[0];

  if (personaKey !== 'LOBBY' && personaKey in personas) {
    const persona = personas[personaKey as PersonaId];
    const targetNorm = persona.ttsLanguage.toLowerCase();
    const isTargetLang =
      normLang === targetNorm ||
      prefix === persona.languageFamily ||
      (persona.languageFamily === 'zh' && (prefix === 'cmn' || prefix === 'zh'));
    if (isTargetLang) {
      return pair.target;
    }
  }

  if (prefix === 'en') {
    if (personaKey !== 'LOBBY' && accentMode !== 'native') {
      return pair.en;
    }
    const coachDef = resolveCoachingLanguage(lang);
    const gender = getPersonaGender(personaKey);
    return {
      voice: gender === 'female' ? coachDef.edgeFemaleVoice : coachDef.edgeMaleVoice,
      rate: pair.en.rate,
      pitch: pair.en.pitch,
    };
  }

  const coachDef = resolveCoachingLanguage(lang);
  const gender = getPersonaGender(personaKey);
  return {
    voice: gender === 'female' ? coachDef.edgeFemaleVoice : coachDef.edgeMaleVoice,
    rate: pair.en.rate,
    pitch: pair.en.pitch,
  };
}

function resolveMimeExtension(mimeType?: string): string {
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (mime === 'audio/ogg') return '.ogg';
  if (mime === 'audio/wav' || mime === 'audio/wave' || mime === 'audio/x-wav') return '.wav';
  if (mime === 'audio/mp4' || mime === 'audio/x-m4a' || mime === 'audio/aac') return '.m4a';
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return '.mp3';
  return '.webm';
}

function normalizePersonaKey(personaId?: string): SessionPersonaKey {
  if (!personaId || personaId === 'LOBBY') return 'LOBBY';
  if (personaId in EDGE_VOICE_PROFILES) return personaId as SessionPersonaKey;
  return 'LOBBY';
}

export class VoiceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceUnavailableError';
  }
}

export class VoiceService implements VoiceServiceLike {
  private readonly env: AppEnv;
  private readonly personas: Record<PersonaId, PersonaDefinition>;
  private readonly llmProviderName: string;
  private readonly logger?: LoggerLike;
  private readonly openaiClient: OpenAI | null;
  private readonly ttsCache = new Map<
    string,
    { audio: Buffer; contentType: string; provider: string; voice: string }
  >();
  private readonly inFlightTts = new Map<
    string,
    Promise<{ audio: Buffer; contentType: string; provider: string; voice: string }>
  >();

  private worker: ChildProcessWithoutNullStreams | null = null;
  private workerRl: readline.Interface | null = null;
  private pending = new Map<number, PendingRpc>();
  private nextReqId = 1;
  private closed = false;

  constructor(deps: {
    env: AppEnv;
    personas: Record<PersonaId, PersonaDefinition>;
    llmProviderName: string;
    logger?: LoggerLike;
  }) {
    this.env = deps.env;
    this.personas = deps.personas;
    this.llmProviderName = deps.llmProviderName;
    this.logger = deps.logger;
    this.openaiClient = deps.env.OPENAI_API_KEY
      ? new OpenAI({
          apiKey: deps.env.OPENAI_API_KEY,
          ...(deps.env.OPENAI_BASE_URL ? { baseURL: deps.env.OPENAI_BASE_URL } : {}),
          timeout: 8000,
          maxRetries: 1,
        })
      : null;

    // Eagerly spawn persistent edge-tts worker on server boot so first call skips Python cold-start
    if (this.env.LOCAL_VOICE_ENABLED && !this.env.ELEVENLABS_API_KEY && this.env.NODE_ENV !== 'test') {
      try {
        this.ensureWorker();
      } catch (err) {
        this.logger?.warn(`Eager voice_worker spawn skipped: ${(err as Error).message}`);
      }
    }
  }

  private isGroqBaseUrl(): boolean {
    return Boolean(this.env.OPENAI_BASE_URL?.toLowerCase().includes('groq.com'));
  }

  getCapabilities(): VoiceCapabilities {
    const ttsProvider = this.env.ELEVENLABS_API_KEY
      ? 'elevenlabs'
      : this.env.LOCAL_VOICE_ENABLED
        ? 'edge-tts'
        : 'browser_tts';
    const sttProvider = this.env.OPENAI_API_KEY
      ? this.isGroqBaseUrl()
        ? 'groq-whisper'
        : 'openai-whisper'
      : this.env.DEEPGRAM_API_KEY
        ? 'deepgram'
        : this.env.LOCAL_VOICE_ENABLED
          ? 'faster-whisper'
          : 'browser_stt';

    return {
      ttsProvider,
      sttProvider,
      neuralTts: ttsProvider !== 'browser_tts',
      serverStt: sttProvider !== 'browser_stt',
      llmProvider: this.llmProviderName,
    };
  }

  private getCacheKey(text: string, lang: string, personaKey: SessionPersonaKey, provider: string): string {
    return `${provider}|${personaKey}|${lang}|${text}`;
  }

  private setCache(
    key: string,
    val: { audio: Buffer; contentType: string; provider: string; voice: string },
  ): void {
    if (this.ttsCache.has(key)) this.ttsCache.delete(key);
    this.ttsCache.set(key, val);
    while (this.ttsCache.size > MAX_TTS_CACHE_ENTRIES) {
      const oldest = this.ttsCache.keys().next().value;
      if (oldest === undefined) break;
      this.ttsCache.delete(oldest);
    }
  }

  private getCache(key: string) {
    const hit = this.ttsCache.get(key);
    if (!hit) return undefined;
    // Refresh LRU order
    this.ttsCache.delete(key);
    this.ttsCache.set(key, hit);
    return hit;
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.closed) {
      throw new VoiceUnavailableError('VoiceService is closed');
    }
    if (this.worker && !this.worker.killed && this.worker.exitCode === null) {
      return this.worker;
    }

    const child = spawn(this.env.LOCAL_VOICE_PYTHON, [WORKER_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        this.logger?.warn(`voice_worker emitted non-JSON stdout: ${trimmed.slice(0, 120)}`);
        return;
      }
      const id = typeof msg.id === 'number' ? msg.id : -1;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (msg.ok === true) {
        entry.resolve(msg);
      } else {
        entry.reject(new Error(String(msg.error || 'Voice worker error')));
      }
    });

    child.stderr.on('data', (buf: Buffer) => {
      const txt = buf.toString('utf8').trim();
      if (txt) this.logger?.warn(`voice_worker stderr: ${txt.slice(0, 240)}`);
    });

    const onExit = (reason: string) => {
      if (this.worker === child) {
        this.worker = null;
        this.workerRl?.close();
        this.workerRl = null;
      }
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`voice_worker exited: ${reason}`));
        this.pending.delete(id);
      }
    };

    child.on('exit', (code, sig) => onExit(`code=${code ?? 'null'} sig=${sig ?? 'null'}`));
    child.on('error', (err) => onExit(err.message));

    this.worker = child;
    this.workerRl = rl;
    this.logger?.info(`Spawned voice_worker (${this.env.LOCAL_VOICE_PYTHON} ${WORKER_SCRIPT})`);
    return child;
  }

  private callWorker(payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const child = this.ensureWorker();
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`voice_worker timeout after ${timeoutMs}ms for cmd=${String(payload.cmd)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  private async synthesizeElevenLabs(
    cleanText: string,
    personaKey: SessionPersonaKey,
  ): Promise<{ audio: Buffer; contentType: string; provider: string; voice: string }> {
    const voiceId =
      personaKey === 'LOBBY'
        ? this.env.VOICE_LOBBY || 'UgBBYS2sOqTuMpoF3BR0'
        : this.personas[personaKey].voice.elevenLabsVoiceId;

    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_44100_128`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': this.env.ELEVENLABS_API_KEY!,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: cleanText,
        model_id: 'eleven_multilingual_v2',
      }),
    });
    if (!res.ok) {
      throw new Error(`ElevenLabs HTTP ${res.status}: ${await res.text().catch(() => 'error')}`);
    }
    const arr = await res.arrayBuffer();
    return {
      audio: Buffer.from(arr),
      contentType: 'audio/mpeg',
      provider: 'elevenlabs',
      voice: voiceId,
    };
  }

  async synthesize(req: SynthesizeRequest): Promise<SynthesizeResult> {
    const personaKey = normalizePersonaKey(req.personaId);
    const lang = (req.lang || 'en-US').trim();
    const accentMode: 'target' | 'native' = req.accentMode === 'native' ? 'native' : 'target';
    const baseSpec = resolveEdgeVoiceForRequest(personaKey, lang, this.personas, accentMode);
    const extracted = extractTagProsody(req.text, baseSpec, req.slow);
    const cleanText = normalizeEnglishForNativeVoice(extracted.cleanText, baseSpec.voice, lang);
    const { rate, pitch } = extracted;
    if (!cleanText) {
      throw new Error('Text is empty after stripping TTS tags');
    }

    const preferElevenLabs = Boolean(this.env.ELEVENLABS_API_KEY);
    if (!preferElevenLabs && !this.env.LOCAL_VOICE_ENABLED) {
      throw new VoiceUnavailableError('No server TTS engine configured');
    }

    const cacheKey = this.getCacheKey(
      cleanText,
      lang,
      personaKey,
      preferElevenLabs ? 'el' : `edge:${baseSpec.voice}:${rate}:${pitch}`,
    );
    const cached = this.getCache(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }

    const existingInFlight = this.inFlightTts.get(cacheKey);
    if (existingInFlight) {
      const result = await existingInFlight;
      return { ...result, cached: true };
    }

    const synthesisTask = (async () => {
      if (preferElevenLabs) {
        try {
          const result = await this.synthesizeElevenLabs(cleanText, personaKey);
          this.setCache(cacheKey, result);
          return result;
        } catch (err) {
          this.logger?.warn(`ElevenLabs TTS failed, falling back to edge-tts: ${(err as Error).message}`);
          if (!this.env.LOCAL_VOICE_ENABLED) {
            throw new VoiceUnavailableError((err as Error).message);
          }
        }
      }

      const resp = await this.callWorker(
        {
          cmd: 'tts',
          text: cleanText,
          voice: baseSpec.voice,
          rate,
          pitch,
        },
        20000,
      );
      const b64 = String(resp.audioBase64 || '');
      if (!b64) {
        throw new VoiceUnavailableError('edge-tts returned empty audio');
      }
      const result = {
        audio: Buffer.from(b64, 'base64'),
        contentType: String(resp.contentType || 'audio/mpeg'),
        provider: 'edge-tts',
        voice: String(resp.voice || baseSpec.voice),
      };
      this.setCache(cacheKey, result);
      return result;
    })();

    this.inFlightTts.set(cacheKey, synthesisTask);
    try {
      const result = await synthesisTask;
      return { ...result, cached: false };
    } finally {
      this.inFlightTts.delete(cacheKey);
    }
  }

  private buildInitialPrompt(personaKey: SessionPersonaKey): string {
    if (personaKey === 'LOBBY') {
      return 'Takeshi, Haruka, Ren, Mateo, Elena, Carlos, Master Lin, Mei, Xiao Bao';
    }
    const p = this.personas[personaKey];
    return p.hints.slice(0, 8).join(', ');
  }

  async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    const personaKey = normalizePersonaKey(req.personaId);
    const ext = resolveMimeExtension(req.mimeType);
    const prompt = this.buildInitialPrompt(personaKey);
    const rawHint = (req.langHint || '').trim();
    const useAuto = !rawHint || rawHint.toLowerCase() === 'auto';
    const t0 = Date.now();

    // Priority 1: OpenAI-compatible Whisper (OpenAI or Groq)
    if (this.openaiClient) {
      const isGroq = this.isGroqBaseUrl();
      const sttModel = this.env.OPENAI_STT_MODEL ?? (isGroq ? 'whisper-large-v3-turbo' : 'whisper-1');
      const sttProvider = isGroq ? 'groq-whisper' : 'openai-whisper';
      try {
        const file = await toFile(req.audio, `speech${ext}`, {
          type: req.mimeType || 'audio/webm',
        });
        const resp = await this.openaiClient.audio.transcriptions.create({
          file,
          model: sttModel,
          prompt,
          ...(useAuto ? {} : { language: rawHint.split('-')[0].toLowerCase() }),
        });
        const rawText = (resp.text || '').trim();
        if (isLikelyWhisperHallucination(rawText, req.audio.length)) {
          return {
            text: '',
            language: null,
            provider: sttProvider,
            durationMs: Date.now() - t0,
          };
        }
        return {
          text: rawText,
          language: useAuto ? null : rawHint,
          provider: sttProvider,
          durationMs: Date.now() - t0,
        };
      } catch (err) {
        this.logger?.warn(`${sttProvider} failed, trying fallback: ${(err as Error).message}`);
      }
    }

    // Priority 2: Deepgram REST
    if (this.env.DEEPGRAM_API_KEY) {
      try {
        const res = await fetch(
          'https://api.deepgram.com/v1/listen?model=nova-3&detect_language=true&smart_format=true',
          {
            method: 'POST',
            headers: {
              Authorization: `Token ${this.env.DEEPGRAM_API_KEY}`,
              'Content-Type': req.mimeType || 'audio/webm',
            },
            body: new Uint8Array(req.audio),
          },
        );
        if (!res.ok) {
          throw new Error(`Deepgram HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          results?: {
            channels?: Array<{
              detected_language?: string;
              alternatives?: Array<{ transcript?: string }>;
            }>;
          };
        };
        const ch = json.results?.channels?.[0];
        return {
          text: (ch?.alternatives?.[0]?.transcript || '').trim(),
          language: ch?.detected_language || null,
          provider: 'deepgram',
          durationMs: Date.now() - t0,
        };
      } catch (err) {
        this.logger?.warn(`Deepgram STT failed, trying fallback: ${(err as Error).message}`);
      }
    }

    // Priority 3: Local persistent faster-whisper
    if (!this.env.LOCAL_VOICE_ENABLED) {
      throw new VoiceUnavailableError('No server STT engine configured');
    }

    const resp = await this.callWorker(
      {
        cmd: 'stt',
        audioBase64: req.audio.toString('base64'),
        ext,
        language: useAuto ? null : rawHint,
        initialPrompt: prompt,
        model: this.env.LOCAL_WHISPER_MODEL,
      },
      this.openaiClient ? 8000 : 25000,
    );

    const rawText = String(resp.text || '').trim();
    return {
      text: isLikelyWhisperHallucination(rawText, req.audio.length) ? '' : rawText,
      language: typeof resp.language === 'string' ? resp.language : null,
      provider: 'faster-whisper',
      durationMs: typeof resp.durationMs === 'number' ? resp.durationMs : Date.now() - t0,
    };
  }

  async warmup(opts?: WarmupOptions): Promise<WarmupResult> {
    const caps = this.getCapabilities();
    const greetingText = opts?.greetingText?.trim();
    const coachLang = resolveCoachingLanguage(opts?.coachingLanguage);
    const targetPersonaId = opts?.personaId && opts.personaId in this.personas
      ? (opts.personaId as PersonaId)
      : null;

    const greetingPromise = (async () => {
      if (!caps.neuralTts) return false;
      let ok = false;
      if (targetPersonaId) {
        const persona = this.personas[targetPersonaId];
        const sameAsTarget = coachLang.code.split('-')[0].toLowerCase() === persona.languageFamily;
        const coachEntrance =
          coachLang.code === 'en-US'
            ? persona.entranceLineEn
            : sameAsTarget
              ? null
              : coachLang.buildEntranceCoachingLine(persona.name, persona.languageName);

        const tasks: Promise<boolean>[] = [];
        if (persona.entranceLineTarget?.trim()) {
          tasks.push(
            this.synthesize({
              text: persona.entranceLineTarget,
              lang: persona.ttsLanguage,
              personaId: targetPersonaId,
            })
              .then(() => true)
              .catch((err) => {
                this.logger?.warn(`Entrance target TTS pre-cache skipped: ${(err as Error).message}`);
                return false;
              }),
          );
        }
        if (coachEntrance?.trim()) {
          tasks.push(
            this.synthesize({
              text: coachEntrance,
              lang: coachLang.code,
              personaId: targetPersonaId,
              accentMode: opts?.accentMode,
            })
              .then(() => true)
              .catch((err) => {
                this.logger?.warn(`Entrance coaching TTS pre-cache skipped: ${(err as Error).message}`);
                return false;
              }),
          );
        }
        if (tasks.length > 0) {
          const results = await Promise.all(tasks);
          ok = results.some(Boolean);
        }
      } else if (greetingText) {
        ok = await this.synthesize({
          text: greetingText,
          lang: coachLang.code,
          personaId: opts?.personaId || 'LOBBY',
          accentMode: opts?.accentMode,
        })
          .then(() => true)
          .catch((err) => {
            this.logger?.warn(`Greeting TTS pre-cache skipped: ${(err as Error).message}`);
            return false;
          });
      }
      return ok;
    })();

    if (this.env.OPENAI_API_KEY || this.env.DEEPGRAM_API_KEY || !this.env.LOCAL_VOICE_ENABLED) {
      const greetingCached = await greetingPromise;
      return {
        warmed: true,
        provider: caps.sttProvider,
        ...(greetingText || targetPersonaId ? { greetingCached } : {}),
      };
    }

    const [resp, greetingCached] = await Promise.all([
      this.callWorker(
        {
          cmd: 'warmup',
          model: this.env.LOCAL_WHISPER_MODEL,
        },
        60000,
      ),
      greetingPromise,
    ]);
    return {
      warmed: true,
      provider: 'faster-whisper',
      loadMs: typeof resp.loadMs === 'number' ? resp.loadMs : undefined,
      ...(greetingText ? { greetingCached } : {}),
    };
  }

  close(): void {
    this.closed = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('VoiceService closed'));
      this.pending.delete(id);
    }
    if (this.workerRl) {
      this.workerRl.close();
      this.workerRl = null;
    }
    if (this.worker) {
      try {
        this.worker.kill('SIGTERM');
      } catch {
        // Ignore already exited
      }
      this.worker = null;
    }
  }
}
