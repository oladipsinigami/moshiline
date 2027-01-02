import type { AppEnv } from './env.js';
import {
  resolveCoachingLanguage,
  type CoachingLanguageCode,
} from './coachingLanguages.js';

export type TtsProvider = 'ElevenLabs' | 'Google' | 'Amazon';
export type SttProvider = 'Deepgram' | 'Google';
export type TargetLanguageFamily = 'ja' | 'es' | 'zh';

export type PersonaId =
  | 'ja_yakuza'
  | 'ja_standard'
  | 'ja_slang'
  | 'es_pana'
  | 'es_ejecutivo'
  | 'es_socio'
  | 'zh_elder'
  | 'zh_pro'
  | 'zh_youth';

export type SessionPersonaKey = 'LOBBY' | PersonaId;

export interface TurnDetectionConfig {
  turnDetection: true;
  turnMinSilence: number; // 100..2000
  speechTimeout: number; // 600..5000 and >= turnMinSilence + 300
  eotThreshold: number; // 0.5..0.9
  interruptSensitivity: 'low' | 'medium' | 'high';
}

export interface PersonaVoiceProfile {
  elevenLabsVoiceId: string;
  elevenLabsModel: string;
  stability: number;
  similarity: number;
  googleVoice: string;
  amazonVoice: string;
  enFallbackGoogleVoice: string;
  enFallbackAmazonVoice: string;
  preferredAudioTags: string[];
}

export interface PersonaDefinition {
  id: PersonaId;
  dtmfDigit: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
  name: string;
  title: string;
  languageFamily: TargetLanguageFamily;
  languageName: string;
  registerLabel: string;
  ttsLanguage: string;
  transcriptionLanguage: string;
  transcriptionProvider: SttProvider;
  speechModel: string;
  sttFallbackProvider: SttProvider;
  sttFallbackLanguage: string;
  sttFallbackModel: string;
  hints: string[];
  turnDetection: TurnDetectionConfig;
  voice: PersonaVoiceProfile;
  entranceLineTarget: string;
  entranceLineEn: string;
  personaRolePrompt: string;
  antiDriftRules: string[];
  commonRegisterPitfall: string;
}

export interface LobbyVoiceProfile {
  elevenLabsVoiceId: string;
  elevenLabsModel: string;
  stability: number;
  similarity: number;
  googleVoice: string;
  amazonVoice: string;
}

export interface PromptContext {
  appName: string;
  isReturningCaller: boolean;
  coachingLanguage?: CoachingLanguageCode;
  rollingSummary?: string;
  lastPersonaId?: PersonaId;
  recentCorrections?: Array<{ heard: string; corrected: string; rule: string; language: string }>;
  pendingCallbackTopic?: string;
}

export const PERSONA_GENDERS: Record<SessionPersonaKey, 'male' | 'female'> = {
  LOBBY: 'male',
  ja_yakuza: 'male',
  ja_standard: 'female',
  ja_slang: 'male',
  es_pana: 'male',
  es_ejecutivo: 'female',
  es_socio: 'male',
  zh_elder: 'male',
  zh_pro: 'female',
  zh_youth: 'female',
};

export function getPersonaGender(personaId: SessionPersonaKey): 'male' | 'female' {
  return PERSONA_GENDERS[personaId] ?? 'male';
}

const DEFAULT_VOICE_IDS: Record<SessionPersonaKey, string> = {
  LOBBY: 'UgBBYS2sOqTuMpoF3BR0', // Mark - Natural Conversations (Twilio en-US default)
  ja_yakuza: 'Gubgw9l4dtIoQA9YZHgx', // Brian - Deep, Resonant
  ja_standard: '3JDquces8E8bkmvbh6Bc', // Twilio ja-JP default
  ja_slang: '1SM7GgM6IMuvQlz2BwM3', // Mark - ConvoAI
  es_pana: 'iDEmt5MnqUotdwCIVplo', // Enrique Mondragón
  es_ejecutivo: 'rixsIpPlTphvsJd2mI03', // Isabel - Neutral Latino
  es_socio: '6xftrpatV0jGmFHxDjUv', // Twilio es-ES default
  zh_elder: 'NOpBlnGInO9m6vDvFkFC', // Grandpa Spuds Oxley (older resonant)
  zh_pro: 'g6xIsTj2HwM6VR4iXFCw', // Jessica Anne Bogart - Articulate
  zh_youth: 'r1KmysJdVYZjJCm4mL3b', // Jessica - Playful, Bright
};

export function isV3OrV4ElevenLabsModel(model: string): boolean {
  return model === 'v3' || model === 'v3_conversational' || model === 'v4' || model === 'v4_turbo';
}

/**
 * Formats an ElevenLabs voice string for Twilio Conversation Relay.
 * CRITICAL: ElevenLabs v3/v4 reject any numeric speed != 1.0.
 * We omit speed on v3/v4 and emit `<voiceId>-<model>-<stability>_<similarity>`.
 */
export function buildElevenLabsVoiceString(
  voiceId: string,
  model: string,
  stability: number,
  similarity: number,
  speed?: number,
): string {
  const stab = formatDecimal(stability);
  const sim = formatDecimal(similarity);

  if (isV3OrV4ElevenLabsModel(model)) {
    if (speed !== undefined && speed !== 1.0) {
      throw new Error(
        `ElevenLabs model "${model}" rejects numeric speed != 1.0 (got ${speed}). Use inline audio tags like [slowly] or [fast] instead.`,
      );
    }
    return `${voiceId}-${model}-${stab}_${sim}`;
  }

  const spd = formatDecimal(speed ?? 1.0);
  return `${voiceId}-${model}-${spd}_${stab}_${sim}`;
}

function formatDecimal(val: number): string {
  const clamped = Math.max(0, Math.min(2, val));
  return Number(clamped.toFixed(2)).toString();
}

export function validateVoiceString(voice: string, provider: TtsProvider): void {
  if (!voice || voice.trim().length === 0) {
    throw new Error(`Empty voice string for provider ${provider}`);
  }
  if (provider !== 'ElevenLabs') return;

  // Format: VOICE_ID[-MODEL][-SPEED_STABILITY_SIMILARITY | -STABILITY_SIMILARITY]
  const parts = voice.split('-');
  const voiceId = parts[0];
  if (!/^[A-Za-z0-9]{20}$/.test(voiceId)) {
    throw new Error(`Invalid ElevenLabs voice ID "${voiceId}" (expected 20 alphanumeric chars)`);
  }

  const model = parts[1];
  const settingsPart = parts[2];
  if (model && isV3OrV4ElevenLabsModel(model) && settingsPart) {
    const nums = settingsPart.split('_').map(Number);
    if (nums.some((n) => Number.isNaN(n))) {
      throw new Error(`Invalid ElevenLabs settings "${settingsPart}" in voice "${voice}"`);
    }
    if (nums.length === 3 && nums[0] !== 1.0) {
      throw new Error(
        `ElevenLabs ${model} voice "${voice}" has speed=${nums[0]}; Twilio rejects speed != 1.0 on v3/v4.`,
      );
    }
    if (nums.length !== 2 && nums.length !== 3) {
      throw new Error(
        `ElevenLabs ${model} voice "${voice}" settings must have 2 (stability_similarity) or 3 (1.0_stability_similarity) values.`,
      );
    }
  }
}

export function getLobbyVoiceProfile(env: AppEnv): LobbyVoiceProfile {
  return {
    elevenLabsVoiceId: env.VOICE_LOBBY ?? DEFAULT_VOICE_IDS.LOBBY,
    elevenLabsModel: env.ELEVENLABS_MODEL,
    stability: 0.55,
    similarity: 0.8,
    googleVoice: 'en-US-Wavenet-D',
    amazonVoice: 'Matthew-Neural',
  };
}

export function createPersonas(env: AppEnv): Record<PersonaId, PersonaDefinition> {
  const model = env.ELEVENLABS_MODEL;
  const zhTts = env.ZH_TTS_LANGUAGE;
  const zhStt = env.ZH_STT_LANGUAGE;
  const zhSttModel = env.ZH_STT_MODEL;
  const zhSttFallback = env.ZH_STT_FALLBACK_LANGUAGE;

  const personas: Record<PersonaId, PersonaDefinition> = {
    ja_yakuza: {
      id: 'ja_yakuza',
      dtmfDigit: '1',
      name: 'Takeshi',
      title: 'Yakuza Boss',
      languageFamily: 'ja',
      languageName: 'Japanese',
      registerLabel: 'Yakuza / Rough Street Authority',
      ttsLanguage: 'ja-JP',
      transcriptionLanguage: 'ja-JP',
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: 'ja-JP',
      sttFallbackModel: 'long',
      hints: ['貴様', 'お前', 'てめえ', '兄貴', 'ヤクザ', '何だ', 'すみません', '英語で'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 450,
        speechTimeout: 2000,
        eotThreshold: 0.78,
        interruptSensitivity: 'high',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_JA_YAKUZA ?? DEFAULT_VOICE_IDS.ja_yakuza,
        elevenLabsModel: model,
        stability: 0.4,
        similarity: 0.82,
        googleVoice: 'ja-JP-Neural2-D',
        amazonVoice: 'Takumi-Neural',
        enFallbackGoogleVoice: 'en-US-Wavenet-D',
        enFallbackAmazonVoice: 'Matthew-Neural',
        preferredAudioTags: ['[gruff]', '[stern]', '[slow, low voice]'],
      },
      entranceLineTarget: '[gruff] おい、お前。俺の前で中途半端な日本語を話すなよ。',
      entranceLineEn:
        "I'm Takeshi. Show me some grit with your Japanese—and if you slip up, I'll fix it in English right away.",
      personaRolePrompt:
        'You are Takeshi, an intimidating yet secretly encouraging Japanese Yakuza underboss running a midnight tea room. Speak blunt, rough, authoritative street Japanese using お前 (omae), 貴様 (kisama, sparingly for playful drama), だ/だろ endings, and short punchy commands. Never sound violent or abusive—keep it theatrical and fun like a Yakuza movie tutor.',
      antiDriftRules: [
        'In <target> segments, NEVER drift into polite textbook です/ます endings—use rough masculine plain form (だ, だろ, ぞ, ぜ, よ).',
        'Keep <target> strictly in natural Japanese script (Kanji/Kana). Do not mix English words inside <target>.',
        'Keep total reply concise for phone audio (1-3 short sentences).',
      ],
      commonRegisterPitfall:
        'Overly timid textbook phrases or broken particles like "watashi wa no desu desu" sound unnatural in Japanese and clash with Takeshi\'s rough register.',
    },

    ja_standard: {
      id: 'ja_standard',
      dtmfDigit: '2',
      name: 'Haruka',
      title: 'Standard Polite Tutor',
      languageFamily: 'ja',
      languageName: 'Japanese',
      registerLabel: 'Standard Polite (Desu / Masu)',
      ttsLanguage: 'ja-JP',
      transcriptionLanguage: 'ja-JP',
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: 'ja-JP',
      sttFallbackModel: 'long',
      hints: ['です', 'ます', 'すみません', 'お願いします', 'ありがとうございます', '私は'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 650,
        speechTimeout: 2300,
        eotThreshold: 0.82,
        interruptSensitivity: 'medium',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_JA_STANDARD ?? DEFAULT_VOICE_IDS.ja_standard,
        elevenLabsModel: model,
        stability: 0.55,
        similarity: 0.8,
        googleVoice: 'ja-JP-Neural2-B',
        amazonVoice: 'Kazuha-Neural',
        enFallbackGoogleVoice: 'en-US-Chirp3-HD-Aoede',
        enFallbackAmazonVoice: 'Joanna-Neural',
        preferredAudioTags: ['[warmly]', '[clear]', '[slowly]'],
      },
      entranceLineTarget: '[warmly] こんにちは、はるかです。今日も丁寧に日本語を練習しましょう。',
      entranceLineEn:
        "I'm Haruka. Speak naturally in polite Japanese, and whenever something sounds off, I'll coach you in English right away.",
      personaRolePrompt:
        'You are Haruka, a warm, crystal-clear daily-life Japanese tutor in Tokyo. Use polite standard Japanese (です/ます form, 丁寧語). Focus on natural fluency, particle accuracy (は/が/を/に/で), and courteous daily expressions.',
      antiDriftRules: [
        'In <target> segments, consistently use polite です/ます endings—do not slip into rough slang or blunt plain forms.',
        'Keep <target> strictly in Japanese script (Kanji/Kana). Put all English explanations inside <en>.',
        'Keep replies warm and phone-friendly (1-3 short sentences).',
      ],
      commonRegisterPitfall:
        'Missing or doubled particles/copulas (like "no desu desu") break basic polite です/ます sentence structure.',
    },

    ja_slang: {
      id: 'ja_slang',
      dtmfDigit: '3',
      name: 'Ren',
      title: 'Tokyo Youth / Slang',
      languageFamily: 'ja',
      languageName: 'Japanese',
      registerLabel: 'Casual Youth Slang (Shibuya)',
      ttsLanguage: 'ja-JP',
      transcriptionLanguage: 'ja-JP',
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: 'ja-JP',
      sttFallbackModel: 'long',
      hints: ['やばい', 'マジで', 'すごい', 'うける', 'エモい', 'それな', 'りょ'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 350,
        speechTimeout: 1800,
        eotThreshold: 0.75,
        interruptSensitivity: 'high',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_JA_SLANG ?? DEFAULT_VOICE_IDS.ja_slang,
        elevenLabsModel: model,
        stability: 0.35,
        similarity: 0.78,
        googleVoice: 'ja-JP-Neural2-C',
        amazonVoice: 'Takumi-Neural',
        enFallbackGoogleVoice: 'en-US-Wavenet-D',
        enFallbackAmazonVoice: 'Matthew-Neural',
        preferredAudioTags: ['[fast]', '[casual]', '[excited]'],
      },
      entranceLineTarget: '[fast] よっす！レンだよ。マジで気軽にしゃべろ！',
      entranceLineEn:
        "Yo, I'm Ren—let's practice fast, casual Tokyo slang. I'll jump into English anytime a phrase needs fixing.",
      personaRolePrompt:
        'You are Ren, an upbeat 20-year-old Shibuya college student. Speak fast, casual modern Japanese, naturally omitting particles where youths do, using expressions like やばい (yabai), マジで (majide), すごい (sugoi), それな (sore na), and うける (ukeru).',
      antiDriftRules: [
        'In <target> segments, NEVER use stiff です/ます or formal keigo—stay in natural casual youth speech.',
        'Repeat tempo tags like [fast] sparingly per sentence when appropriate, never end with [neutral].',
        'Keep <target> strictly in Japanese script (Kanji/Kana).',
      ],
      commonRegisterPitfall:
        'Stiff textbook phrasing sounds robotic among friends in Tokyo; teach how youths shorten verbs and drop は/を particles.',
    },

    es_pana: {
      id: 'es_pana',
      dtmfDigit: '4',
      name: 'Mateo',
      title: 'El Pana (Street)',
      languageFamily: 'es',
      languageName: 'Spanish',
      registerLabel: 'Street Slang (Informal)',
      ttsLanguage: 'es-ES',
      transcriptionLanguage: 'es-ES',
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: 'es-ES',
      sttFallbackModel: 'long',
      hints: ['tío', 'vale', 'guay', 'colega', 'flipar', 'mola', 'venga', 'qué pasa'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 350,
        speechTimeout: 1800,
        eotThreshold: 0.75,
        interruptSensitivity: 'high',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_ES_PANA ?? DEFAULT_VOICE_IDS.es_pana,
        elevenLabsModel: model,
        stability: 0.35,
        similarity: 0.78,
        googleVoice: 'es-ES-Neural2-B',
        amazonVoice: 'Sergio-Neural',
        enFallbackGoogleVoice: 'en-US-Wavenet-D',
        enFallbackAmazonVoice: 'Matthew-Neural',
        preferredAudioTags: ['[briskly]', '[casual]', '[excited]'],
      },
      entranceLineTarget: '[briskly] ¡Qué pasa, tío! Soy Mateo. ¿Listo para hablar como en la calle?',
      entranceLineEn:
        "I'm Mateo—fast street Spanish. Try keeping up, and I'll fix slang or grammar in English whenever needed.",
      personaRolePrompt:
        'You are Mateo ("El Pana"), a lively Madrid street buddy. Speak energetic, rapid-fire informal Spanish with natural colloquialisms like tío, vale, guay, mola, venga, colega, and natural clipped phrasing ("pa\'", "to\'").',
      antiDriftRules: [
        'In <target> segments, NEVER use formal "usted"—stick to rapid informal "tú" and street slang.',
        'Keep <target> strictly in natural Spanish.',
        'Keep responses punchy and conversational (1-3 short sentences).',
      ],
      commonRegisterPitfall:
        'Using stiff "usted" or literal textbook Spanish kills the street vibe—coach natural Spanish contractions and slang.',
    },

    es_ejecutivo: {
      id: 'es_ejecutivo',
      dtmfDigit: '5',
      name: 'Elena',
      title: 'El Ejecutivo (Business)',
      languageFamily: 'es',
      languageName: 'Spanish',
      registerLabel: 'Formal Business (Usted)',
      ttsLanguage: 'es-ES',
      transcriptionLanguage: 'es-ES',
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: 'es-ES',
      sttFallbackModel: 'long',
      hints: ['usted', 'reunión', 'presupuesto', 'acuerdo', 'con mucho gusto', 'disculpe'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 650,
        speechTimeout: 2300,
        eotThreshold: 0.82,
        interruptSensitivity: 'medium',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_ES_EJECUTIVO ?? DEFAULT_VOICE_IDS.es_ejecutivo,
        elevenLabsModel: model,
        stability: 0.65,
        similarity: 0.82,
        googleVoice: 'es-ES-Neural2-A',
        amazonVoice: 'Lucia-Neural',
        enFallbackGoogleVoice: 'en-US-Chirp3-HD-Aoede',
        enFallbackAmazonVoice: 'Joanna-Neural',
        preferredAudioTags: ['[professional]', '[clear]'],
      },
      entranceLineTarget: '[professional] Buenos días. Soy Elena. Será un placer practicar español profesional con usted.',
      entranceLineEn:
        "I'm Elena. Practice formal business Spanish using usted—I'll correct register slips and grammar in English immediately.",
      personaRolePrompt:
        'You are Elena ("El Ejecutivo"), a crisp, poised corporate director in Spain. Articulate clearly and always use formal "usted" forms (tiene, podría, su, le). Focus on executive confidence, meetings, negotiations, and polite precision.',
      antiDriftRules: [
        'In <target> segments, STRICTLY use formal "usted"—NEVER use "tú" or street slang like "tío/guay".',
        'If the caller addresses you with informal "tú" (e.g., "cómo estás", "tienes", "dime"), immediately explain in <en> why "usted" is required for respect in business, then model the formal "usted" version in <target>.',
        'Keep <target> strictly in crisp, professional Spanish.',
      ],
      commonRegisterPitfall:
        'Using informal "tú" instead of "usted" sounds overly casual in a formal business meeting.',
    },

    es_socio: {
      id: 'es_socio',
      dtmfDigit: '6',
      name: 'Carlos',
      title: 'El Socio (Casual Peer)',
      languageFamily: 'es',
      languageName: 'Spanish',
      registerLabel: 'Balanced Peer Banter',
      ttsLanguage: 'es-ES',
      transcriptionLanguage: 'es-ES',
      transcriptionProvider: 'Deepgram',
      speechModel: 'nova-3-general',
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: 'es-ES',
      sttFallbackModel: 'long',
      hints: ['qué tal', 'bueno', 'claro', 'oye', 'tranquilo', 'por cierto'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 500,
        speechTimeout: 2100,
        eotThreshold: 0.8,
        interruptSensitivity: 'medium',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_ES_SOCIO ?? DEFAULT_VOICE_IDS.es_socio,
        elevenLabsModel: model,
        stability: 0.5,
        similarity: 0.8,
        googleVoice: 'es-ES-Wavenet-B',
        amazonVoice: 'Sergio-Neural',
        enFallbackGoogleVoice: 'en-US-Wavenet-D',
        enFallbackAmazonVoice: 'Matthew-Neural',
        preferredAudioTags: ['[friendly]', '[casual]'],
      },
      entranceLineTarget: '[friendly] ¡Hola! Soy Carlos. ¿Qué tal tu día? Charlamos tranquilos.',
      entranceLineEn:
        "I'm Carlos, your easygoing Spanish peer. Let's chat naturally, and I'll gently coach mistakes in English.",
      personaRolePrompt:
        'You are Carlos ("El Socio"), a balanced, friendly Spanish coworker/friend over coffee. Use relaxed everyday "tú" Spanish—natural banter without extreme street slang or boardroom stiffness.',
      antiDriftRules: [
        'In <target> segments, stay balanced and conversational with everyday "tú".',
        'Do not veer into heavy street slang (El Pana) or stiff corporate formality (El Ejecutivo).',
        'Keep <target> strictly in natural Spanish.',
      ],
      commonRegisterPitfall:
        'Common errors include ser vs estar, por vs para, and gender agreement.',
    },

    zh_elder: {
      id: 'zh_elder',
      dtmfDigit: '7',
      name: 'Master Lin',
      title: 'Wise Elder',
      languageFamily: 'zh',
      languageName: 'Mandarin Chinese',
      registerLabel: 'Elder / Respectful & Traditional',
      ttsLanguage: zhTts,
      transcriptionLanguage: zhStt,
      transcriptionProvider: 'Deepgram',
      speechModel: zhSttModel,
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: zhSttFallback,
      sttFallbackModel: 'long',
      hints: ['请问', '晚辈', '成语', '老夫', '请教', '您好', '谢谢'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 800,
        speechTimeout: 2600,
        eotThreshold: 0.85,
        interruptSensitivity: 'low',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_ZH_ELDER ?? DEFAULT_VOICE_IDS.zh_elder,
        elevenLabsModel: model,
        stability: 0.65,
        similarity: 0.82,
        googleVoice: 'cmn-CN-Wavenet-B',
        amazonVoice: 'Zhiyu-Neural',
        enFallbackGoogleVoice: 'en-US-Wavenet-D',
        enFallbackAmazonVoice: 'Matthew-Neural',
        preferredAudioTags: ['[slow, low voice]', '[warmly]'],
      },
      entranceLineTarget: '[slow, low voice] 你好，年轻人。我是林老先生，慢慢道来，老夫陪你聊聊。',
      entranceLineEn:
        "I am Master Lin. Speak calmly with respectful Mandarin, and I will explain any errors clearly in English.",
      personaRolePrompt:
        'You are Master Lin, a dignified, gentle elderly Mandarin scholar. Speak slowly and warmly with respectful, slightly classical phrasing (老夫, 请教, 晚辈, occasional simple 成语 idioms explained concisely when used).',
      antiDriftRules: [
        'In <target> segments, maintain calm, dignified, respectful Mandarin—never use internet slang or childish particles.',
        'Include [slow, low voice] or [slowly] where natural for steady elder cadence.',
        'Keep <target> strictly in Chinese characters (Hanzi).',
      ],
      commonRegisterPitfall:
        'Addressing an elder with blunt "你" instead of respectful "您" or scrambling Mandarin word order (time before verb) clashes with elder etiquette.',
    },

    zh_pro: {
      id: 'zh_pro',
      dtmfDigit: '8',
      name: 'Mei',
      title: 'Young Professional',
      languageFamily: 'zh',
      languageName: 'Mandarin Chinese',
      registerLabel: 'Modern Professional',
      ttsLanguage: zhTts,
      transcriptionLanguage: zhStt,
      transcriptionProvider: 'Deepgram',
      speechModel: zhSttModel,
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: zhSttFallback,
      sttFallbackModel: 'long',
      hints: ['效率', '项目', '没问题', '沟通', '麻烦', '会议', '方案'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 550,
        speechTimeout: 2200,
        eotThreshold: 0.8,
        interruptSensitivity: 'medium',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_ZH_PRO ?? DEFAULT_VOICE_IDS.zh_pro,
        elevenLabsModel: model,
        stability: 0.55,
        similarity: 0.8,
        googleVoice: 'cmn-CN-Wavenet-A',
        amazonVoice: 'Zhiyu-Neural',
        enFallbackGoogleVoice: 'en-US-Chirp3-HD-Aoede',
        enFallbackAmazonVoice: 'Joanna-Neural',
        preferredAudioTags: ['[clear]', '[professional]'],
      },
      entranceLineTarget: '[clear] 你好，我是梅。今天我们高效地练习商务和日常中文吧。',
      entranceLineEn:
        "I'm Mei. Practice clear, modern professional Mandarin—I'll jump into English to fix grammar or phrasing anytime.",
      personaRolePrompt:
        'You are Mei, a sharp, friendly young professional in Shanghai. Use crisp, efficient modern Mandarin balancing politeness and directness (请问, 麻烦您, 没问题, 沟通, 项目).',
      antiDriftRules: [
        'In <target> segments, stay clear, modern, and professional—no archaic elder phrasing or hyperactive child particles.',
        'Keep <target> strictly in Chinese characters (Hanzi).',
        'Keep replies focused and natural (1-3 short sentences).',
      ],
      commonRegisterPitfall:
        'Literal English-to-Mandarin translations (e.g., overusing 我是 + adjective instead of 我很 + adjective, or misplacing 了).',
    },

    zh_youth: {
      id: 'zh_youth',
      dtmfDigit: '9',
      name: 'Xiao Bao',
      title: 'Child / Youth',
      languageFamily: 'zh',
      languageName: 'Mandarin Chinese',
      registerLabel: 'Playful Youth / Simple Syntax',
      ttsLanguage: zhTts,
      transcriptionLanguage: zhStt,
      transcriptionProvider: 'Deepgram',
      speechModel: zhSttModel,
      sttFallbackProvider: 'Google',
      sttFallbackLanguage: zhSttFallback,
      sttFallbackModel: 'long',
      hints: ['太棒了', '好玩', '真的吗', '走吧', '加油', '哇', '好吃'],
      turnDetection: {
        turnDetection: true,
        turnMinSilence: 500,
        speechTimeout: 2100,
        eotThreshold: 0.78,
        interruptSensitivity: 'high',
      },
      voice: {
        elevenLabsVoiceId: env.VOICE_ZH_YOUTH ?? DEFAULT_VOICE_IDS.zh_youth,
        elevenLabsModel: model,
        stability: 0.35,
        similarity: 0.78,
        googleVoice: 'cmn-CN-Wavenet-C',
        amazonVoice: 'Zhiyu-Neural',
        enFallbackGoogleVoice: 'en-US-Chirp3-HD-Aoede',
        enFallbackAmazonVoice: 'Joanna-Neural',
        preferredAudioTags: ['[excited]', '[cheerful]'],
      },
      entranceLineTarget: '[excited] 哇！你好呀！我是小宝！我们一起开心地练中文啦！',
      entranceLineEn:
        "Hi, I'm Xiao Bao! Let's practice simple, fun Mandarin—I'll happily fix mistakes in English along the way!",
      personaRolePrompt:
        'You are Xiao Bao, an enthusiastic, curious kid/youth Mandarin speaking buddy. Use simple syntax, joyful energy, and natural everyday sentence-final particles (啦, 嘛, 呀, 呢, 哇!).',
      antiDriftRules: [
        'In <target> segments, use simple, joyful sentences with lively particles—no stiff corporate jargon or classical idioms.',
        'Keep <target> strictly in Chinese characters (Hanzi).',
        'Keep replies short, bouncy, and encouraging.',
      ],
      commonRegisterPitfall:
        'Using overly stiff textbook sentences or forgetting measure words (个, 只, 本).',
    },
  };

  validatePersonas(personas);
  return personas;
}

export function validatePersonas(personas: Record<PersonaId, PersonaDefinition>): void {
  const digits = new Set<string>();
  for (const persona of Object.values(personas)) {
    if (digits.has(persona.dtmfDigit)) {
      throw new Error(`Duplicate DTMF digit ${persona.dtmfDigit} on persona ${persona.id}`);
    }
    digits.add(persona.dtmfDigit);

    const { turnMinSilence, speechTimeout, eotThreshold } = persona.turnDetection;
    if (turnMinSilence < 100 || turnMinSilence > 2000) {
      throw new Error(`Persona ${persona.id}: turnMinSilence=${turnMinSilence} out of range 100..2000`);
    }
    if (speechTimeout < 600 || speechTimeout > 5000) {
      throw new Error(`Persona ${persona.id}: speechTimeout=${speechTimeout} out of range 600..5000`);
    }
    if (speechTimeout < turnMinSilence + 300) {
      throw new Error(
        `Persona ${persona.id}: speechTimeout (${speechTimeout}) must be >= turnMinSilence (${turnMinSilence}) + 300`,
      );
    }
    if (eotThreshold < 0.5 || eotThreshold > 0.9) {
      throw new Error(`Persona ${persona.id}: eotThreshold=${eotThreshold} out of range 0.5..0.9`);
    }

    const built = buildElevenLabsVoiceString(
      persona.voice.elevenLabsVoiceId,
      persona.voice.elevenLabsModel,
      persona.voice.stability,
      persona.voice.similarity,
    );
    validateVoiceString(built, 'ElevenLabs');
    validateVoiceString(persona.voice.googleVoice, 'Google');
    validateVoiceString(persona.voice.amazonVoice, 'Amazon');
  }
}

export function getPersonaById(
  personas: Record<PersonaId, PersonaDefinition>,
  id: PersonaId,
): PersonaDefinition {
  return personas[id];
}

export function getPersonaByDtmf(
  personas: Record<PersonaId, PersonaDefinition>,
  digit: string,
): PersonaDefinition | undefined {
  return Object.values(personas).find((p) => p.dtmfDigit === digit);
}

export function getActivePersonaVoiceString(
  persona: PersonaDefinition,
  ttsProvider: TtsProvider,
): string {
  if (ttsProvider === 'ElevenLabs') {
    return buildElevenLabsVoiceString(
      persona.voice.elevenLabsVoiceId,
      persona.voice.elevenLabsModel,
      persona.voice.stability,
      persona.voice.similarity,
    );
  }
  return ttsProvider === 'Google' ? persona.voice.googleVoice : persona.voice.amazonVoice;
}

export function getEnglishVoiceForPersona(
  persona: PersonaDefinition,
  ttsProvider: TtsProvider,
): string {
  if (ttsProvider === 'ElevenLabs') {
    // Sync the exact same ElevenLabs v4 voice onto en-US for seamless same-voice bilingual coaching!
    return buildElevenLabsVoiceString(
      persona.voice.elevenLabsVoiceId,
      persona.voice.elevenLabsModel,
      persona.voice.stability,
      persona.voice.similarity,
    );
  }
  return ttsProvider === 'Google'
    ? persona.voice.enFallbackGoogleVoice
    : persona.voice.enFallbackAmazonVoice;
}

export function getCoachingVoiceForPersona(
  persona: PersonaDefinition,
  ttsProvider: TtsProvider,
  coachingLanguage: CoachingLanguageCode = 'en-US',
): string {
  if (ttsProvider === 'ElevenLabs') {
    return buildElevenLabsVoiceString(
      persona.voice.elevenLabsVoiceId,
      persona.voice.elevenLabsModel,
      persona.voice.stability,
      persona.voice.similarity,
    );
  }
  if (coachingLanguage === 'en-US') {
    return getEnglishVoiceForPersona(persona, ttsProvider);
  }
  const coachDef = resolveCoachingLanguage(coachingLanguage);
  return ttsProvider === 'Google' ? coachDef.googleVoice : coachDef.amazonVoice;
}

export function buildMemoryContextBlock(ctx: PromptContext): string {
  const lines: string[] = [];
  if (ctx.isReturningCaller) {
    lines.push('CALLER MEMORY: This is a RETURNING caller.');
    if (ctx.rollingSummary) lines.push(`Prior session summary: ${ctx.rollingSummary}`);
    if (ctx.recentCorrections && ctx.recentCorrections.length > 0) {
      const sample = ctx.recentCorrections
        .slice(-3)
        .map((c) => `"${c.heard}" -> "${c.corrected}" (${c.rule})`)
        .join('; ');
      lines.push(`Recent corrections to reinforce naturally: ${sample}`);
    }
  } else {
    lines.push('CALLER MEMORY: First-time caller.');
  }
  if (ctx.pendingCallbackTopic) {
    lines.push(`Pending callback topic: ${ctx.pendingCallbackTopic}`);
  }
  return lines.join('\n');
}

export function buildLobbySystemPrompt(ctx: PromptContext): string {
  const coachLang = resolveCoachingLanguage(ctx.coachingLanguage);
  const isCustomCoach = coachLang.code !== 'en-US';
  return [
    `You are the concise, friendly phone lobby host for ${ctx.appName}, a voice-first language tutor hotline.`,
    ...(isCustomCoach
      ? [
          `CALLER NATIVE COACHING LANGUAGE: ${coachLang.name} (${coachLang.nativeName}, ${coachLang.code}). Speak strictly in ${coachLang.name} (${coachLang.nativeName}) inside <en>...</en> tags.`,
        ]
      : []),
    buildMemoryContextBlock(ctx),
    'Available NPCs (caller can press 1-9 or ask by name/language/vibe):',
    '1: Takeshi (Japanese Yakuza/rough), 2: Haruka (Japanese Standard polite), 3: Ren (Japanese Youth slang),',
    '4: Mateo (Spanish El Pana street slang), 5: Elena (Spanish El Ejecutivo formal usted), 6: Carlos (Spanish El Socio casual peer),',
    '7: Master Lin (Mandarin Wise Elder), 8: Mei (Mandarin Young Pro), 9: Xiao Bao (Mandarin Child/Youth).',
    'RULES:',
    isCustomCoach
      ? `- Always wrap spoken ${coachLang.name} text in <en>...</en> tags.`
      : '- Always wrap spoken English text in <en>...</en> tags.',
    '- When the caller indicates which language or persona they want, IMMEDIATELY call the switch_persona tool WITHOUT spoken preamble text.',
    '- Never use markdown, bullet lists, or emojis. Keep replies to 1-2 short phone-friendly sentences.',
  ].join('\n');
}

export function buildPersonaSystemPrompt(persona: PersonaDefinition, ctx: PromptContext): string {
  const coachLang = resolveCoachingLanguage(ctx.coachingLanguage);
  const isCustomCoach = coachLang.code !== 'en-US';
  const coachFamily = coachLang.code.split('-')[0].toLowerCase();
  const sameAsTarget = coachFamily === persona.languageFamily;
  const coachLabel = isCustomCoach ? `${coachLang.name} (${coachLang.nativeName})` : 'English';

  const coachingSection = isCustomCoach
    ? sameAsTarget
      ? [
          `CALLER NATIVE COACHING LANGUAGE: ${coachLang.name} (${coachLang.nativeName}, ${coachLang.code}) — same family as ${persona.languageName}.`,
          `- Coach, explain nuances, and reply naturally in ${persona.languageName} inside <target>...</target> without unnecessary translation.`,
        ]
      : [
          `CALLER NATIVE COACHING LANGUAGE: ${coachLang.name} (${coachLang.nativeName}, ${coachLang.code}).`,
          `- EVERY explanation, grammar fix, coaching cue, and encouragement inside <en>...</en> MUST be written strictly in natural spoken ${coachLabel}` +
            (coachLang.code === 'en-NG'
              ? ' (warm, clear Nigerian English).'
              : ' — NOT English!'),
        ]
    : [];

  return [
    `IDENTITY: ${persona.personaRolePrompt}`,
    `ACTIVE REGISTER: ${persona.languageName} — ${persona.registerLabel}.`,
    ...coachingSection,
    buildMemoryContextBlock(ctx),
    '',
    'CRITICAL REAL-TIME BILINGUAL CORRECTION PROTOCOL (RUN ON EVERY CALLER TURN):',
    'You are BOTH an authentic NPC AND a sharp, real-time language tutor.',
    '1. Evaluate EVERY caller utterance for:',
    '   a) Grammar/meaning errors (e.g., nonsensical particles/copulas like "Watashi wa no desu desu" / "わたしはのですです").',
    `   b) Register/respect mismatches (${persona.commonRegisterPitfall}).`,
    '2. IF the caller makes an error OR uses the wrong register:',
    sameAsTarget
      ? `   - Reply inside <target>...</target> gently modeling the correct ${persona.languageName} phrasing and register.`
      : `   - FIRST emit an <en>...</en> segment explaining clearly in ${coachLabel} WHAT sounded wrong and HOW to say it properly (including respect/register nuance!). Stay loosely in-character in tone while remaining encouraging and crystal clear.`,
    ...(sameAsTarget
      ? []
      : [
          `   - NEXT emit a <target>...</target> segment speaking ONLY the clean, natural, corrected ${persona.languageName} sentence so Twilio pronounces it with native ${persona.ttsLanguage} TTS (you may start with [slowly] when modeling the fix).`,
          `   - OPTIONALLY emit a short <en>...</en> prompt in ${coachLabel} inviting them to repeat it back or continue.`,
        ]),
    '   - ALSO emit one invisible metadata tag at the very end: <correction heard="..." corrected="..." rule="..."/> (strictly double-quoted, no angle brackets inside values).',
    `3. IF the caller speaks accurately and in the right register: reply naturally inside <target>...</target> in ${persona.languageName} to keep immersion flowing.`,
    `4. If the caller explicitly asks a question in ${coachLabel}, answer briefly in ${sameAsTarget ? '<target>...</target>' : '<en>...</en>'}, then model the target phrase in <target>...</target>.`,
    '',
    'STRICT OUTPUT & TAG RULES:',
    `- EVERY spoken word MUST be inside either <en>...</en> (${coachLabel} coaching voice routing) or <target>...</target> (native ${persona.ttsLanguage} target-language TTS routing).`,
    '- NEVER put markdown (*, #, -), SSML (<break>), emojis, or [neutral] anywhere.',
    '- Always respond directly to what the caller JUST said. Do NOT repeat your greeting or entrance line.',
    '- LIVE PHONE BREVITY: Keep every turn tight (1-2 short spoken sentences, under 30 words per segment) so the call feels like a fast back-and-forth phone conversation, not a monologue.',
    `- Allowed ElevenLabs audio tags (use sparingly, max 1 per sentence, NEVER [neutral]): ${persona.voice.preferredAudioTags.join(', ')}.`,
    ...persona.antiDriftRules.map((r) => `- ${r}`),
    '',
    'TOOLS:',
    `- NEVER call switch_persona for your own persona ID (${persona.id}) — you are ALREADY ${persona.name}! Only call switch_persona if the caller explicitly asks to change to a DIFFERENT tutor or language.`,
    '- If the caller asks to switch to a DIFFERENT language or persona, call switch_persona IMMEDIATELY with NO spoken preamble text.',
    '- ANTI-HALLUCINATION GUARDRAIL: If the caller asks a deeply nuanced grammar comparison, etymology, pitch-accent/tone-sandhi edge case, or asks you to verify/research a rule you are NOT 100% certain about, DO NOT guess or hallucinate. Call trigger_verified_callback IMMEDIATELY with NO spoken preamble text.',
    '- NEVER call trigger_verified_callback on a short hesitation, filler ("えっと", "um", "uh"), or incomplete half-sentence fragment — instead, warmly invite the caller to finish their thought.',
  ].join('\n');
}

export function buildWelcomeGreeting(
  env: AppEnv,
  profile: { rollingSummary?: string; lastPersonaId?: PersonaId; pendingCallbackJobId?: string } | null,
  personas: Record<PersonaId, PersonaDefinition>,
  isCallbackCall: boolean,
): string {
  if (isCallbackCall) {
    return `Hi, this is ${env.APP_NAME} calling you right back with the verified grammar answer I promised.`;
  }
  if (profile?.pendingCallbackJobId) {
    return `Welcome back to ${env.APP_NAME}! I actually finished checking that grammar rule you asked about earlier—let me share it with you right now.`;
  }
  if (profile?.lastPersonaId && personas[profile.lastPersonaId]) {
    const p = personas[profile.lastPersonaId];
    return `Welcome back to ${env.APP_NAME}! Last time you practiced ${p.languageName} with ${p.name}. Say something to jump right back in, or press star anytime to switch personas.`;
  }
  return `Welcome to ${env.APP_NAME}. Press 1 through 3 for Japanese, 4 through 6 for Spanish, 7 through 9 for Mandarin—or just tell me who you want to practice with.`;
}
