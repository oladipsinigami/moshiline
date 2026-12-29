import 'dotenv/config';
import { z } from 'zod';

const emptyToUndefined = (val: unknown) => {
  if (typeof val === 'string' && val.trim() === '') return undefined;
  return val;
};

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const booleanFromString = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (val === undefined || val === '') return defaultValue;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
      if (['false', '0', 'no', 'off'].includes(normalized)) return false;
    }
    return val;
  }, z.boolean());

const intFromString = (defaultValue: number, min: number, max: number) =>
  z.preprocess((val) => {
    if (val === undefined || val === '') return defaultValue;
    return Number(val);
  }, z.number().int().min(min).max(max));

const envSchema = z.object({
  APP_NAME: z.string().default('MoshiLine'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: intFromString(8080, 1, 65535),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_BASE_URL: z.preprocess(
    (val) => (typeof val === 'string' ? val.trim().replace(/\/+$/, '') || undefined : val),
    z.string().url().optional(),
  ),

  LLM_PROVIDER: z.enum(['mock', 'openai', 'anthropic', 'ollama']).default('mock'),
  OPENAI_API_KEY: optionalString,
  OPENAI_BASE_URL: optionalString,
  OPENAI_MODEL: z.string().default('gpt-4o'),
  OPENAI_VERIFIER_MODEL: z.string().default('gpt-4o'),
  OPENAI_STT_MODEL: optionalString,
  OLLAMA_BASE_URL: z.string().default('http://127.0.0.1:11434/v1'),
  OLLAMA_MODEL: z.string().default('qwen2.5:3b'),
  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_MODEL: z.string().default('claude-3-5-sonnet-latest'),
  ANTHROPIC_VERIFIER_MODEL: z.string().default('claude-3-5-sonnet-latest'),

  REDIS_URL: optionalString,

  // Twilio Telephony
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  TWILIO_PHONE_NUMBER: optionalString,
  TWILIO_API_KEY: optionalString,
  TWILIO_API_SECRET: optionalString,
  TWILIO_TWIML_APP_SID: optionalString,
  TWILIO_VALIDATE_SIGNATURE: z.string().optional(),

  ELEVENLABS_MODEL: z
    .enum(['v4', 'v4_turbo', 'v3', 'v3_conversational', 'flash_v2_5', 'flash_v2', 'turbo_v2_5', 'turbo_v2'])
    .default('v4'),
  TTS_PRIMARY_PROVIDER: z.enum(['ElevenLabs', 'Google', 'Amazon']).default('ElevenLabs'),
  TTS_FALLBACK_PROVIDER: z.enum(['Google', 'Amazon']).default('Google'),

  ZH_TTS_LANGUAGE: z.string().default('cmn-CN'),
  ZH_STT_LANGUAGE: z.string().default('zh-CN'),
  ZH_STT_MODEL: z.string().default('nova-2-general'),
  ZH_STT_FALLBACK_LANGUAGE: z.string().default('cmn-Hans-CN'),

  CALLBACK_DELAY_SECONDS: intFromString(20, 0, 3600),
  CALLBACK_MAX_RETRIES: intFromString(3, 0, 10),
  CALLBACK_RETRY_BASE_SECONDS: intFromString(30, 1, 600),
  SILENCE_NUDGE_MS: intFromString(12000, 1000, 120000),

  DEMO_ACCESS_CODE: z.string().default('moshiline-demo'),
  ALLOWED_DIAL_PREFIXES: z.preprocess(
    (val) => {
      if (typeof val !== 'string' || val.trim() === '') return [];
      return val
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
    },
    z.array(z.string()),
  ),
  OUTBOUND_CALL_TIME_LIMIT_SECONDS: intFromString(300, 30, 1800),

  // Optional browser simulator live-voice overrides (Twilio Conversation Relay bundles Deepgram + ElevenLabs natively)
  ELEVENLABS_API_KEY: optionalString,
  DEEPGRAM_API_KEY: optionalString,
  LOCAL_VOICE_ENABLED: booleanFromString(true),
  LOCAL_WHISPER_MODEL: z.string().default('base'),
  LOCAL_VOICE_PYTHON: z.string().default('python3'),

  VOICE_LOBBY: optionalString,
  VOICE_JA_YAKUZA: optionalString,
  VOICE_JA_STANDARD: optionalString,
  VOICE_JA_SLANG: optionalString,
  VOICE_ES_PANA: optionalString,
  VOICE_ES_EJECUTIVO: optionalString,
  VOICE_ES_SOCIO: optionalString,
  VOICE_ZH_ELDER: optionalString,
  VOICE_ZH_PRO: optionalString,
  VOICE_ZH_YOUTH: optionalString,
});

export type AppEnv = Omit<z.infer<typeof envSchema>, 'TWILIO_VALIDATE_SIGNATURE'> & {
  TWILIO_VALIDATE_SIGNATURE: boolean;
  isTwilioConfigured: boolean;
  isTwilioWebrtcConfigured: boolean;
};

export function loadEnv(overrides?: Record<string, string | undefined>): AppEnv {
  const merged = { ...process.env, ...overrides };
  const parsed = envSchema.parse(merged);

  const validateSig = booleanFromString(parsed.NODE_ENV === 'production').parse(
    parsed.TWILIO_VALIDATE_SIGNATURE,
  );

  const isTwilioConfigured = Boolean(
    parsed.TWILIO_ACCOUNT_SID && parsed.TWILIO_AUTH_TOKEN && parsed.TWILIO_PHONE_NUMBER,
  );
  const isTwilioWebrtcConfigured = Boolean(
    parsed.TWILIO_ACCOUNT_SID &&
      parsed.TWILIO_API_KEY &&
      parsed.TWILIO_API_SECRET &&
      parsed.TWILIO_TWIML_APP_SID,
  );

  return {
    ...parsed,
    TWILIO_VALIDATE_SIGNATURE: validateSig,
    isTwilioConfigured,
    isTwilioWebrtcConfigured,
  };
}
