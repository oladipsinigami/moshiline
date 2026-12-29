import type {
  PersonaDefinition,
  PersonaId,
  SessionPersonaKey,
  TtsProvider,
} from '../config/personas.js';
import {
  buildElevenLabsVoiceString,
  getActivePersonaVoiceString,
  getEnglishVoiceForPersona,
  getLobbyVoiceProfile,
} from '../config/personas.js';
import type { AppEnv } from '../config/env.js';
import type { ActiveSessionSnapshot, SessionLifecycleState } from '../store/types.js';

export interface RelayConfigLanguageEntry {
  code: string;
  ttsProvider?: TtsProvider;
  voice?: string;
  transcriptionProvider?: 'Deepgram' | 'Google';
  speechModel?: string;
  hints?: string;
}

export interface RelayConfigMessage {
  type: 'config';
  language?: RelayConfigLanguageEntry[];
  session: {
    ttsLanguage?: string;
    transcriptionLanguage?: string;
    turnDetection?: boolean;
    turnMinSilence?: number;
    speechTimeout?: number;
    eotThreshold?: number;
    interruptSensitivity?: 'low' | 'medium' | 'high';
    ignoreBackchannel?: boolean;
  };
}

export class SessionFSM {
  callSid: string;
  sessionId: string;
  userPhone: string;
  state: SessionLifecycleState;
  activePersonaId: SessionPersonaKey;
  activeTtsProvider: TtsProvider;
  englishQuestionMode = false;
  lastTargetPhrase?: string;
  pendingCallbackJobId?: string;
  generationId = 0;

  private personas: Record<PersonaId, PersonaDefinition>;
  private env: AppEnv;

  constructor(opts: {
    callSid: string;
    sessionId: string;
    userPhone: string;
    personas: Record<PersonaId, PersonaDefinition>;
    env: AppEnv;
    initialPersonaId?: SessionPersonaKey;
    initialState?: SessionLifecycleState;
    initialTtsProvider?: TtsProvider;
  }) {
    this.callSid = opts.callSid;
    this.sessionId = opts.sessionId;
    this.userPhone = opts.userPhone;
    this.personas = opts.personas;
    this.env = opts.env;
    this.activePersonaId = opts.initialPersonaId ?? 'LOBBY';
    this.state = opts.initialState ?? (this.activePersonaId === 'LOBBY' ? 'LOBBY' : 'ACTIVE_PERSONA');
    this.activeTtsProvider = opts.initialTtsProvider ?? opts.env.TTS_PRIMARY_PROVIDER;
  }

  nextGeneration(): number {
    this.generationId += 1;
    return this.generationId;
  }

  isCurrentGeneration(gen: number): boolean {
    return this.generationId === gen;
  }

  getActivePersona(): PersonaDefinition | null {
    if (this.activePersonaId === 'LOBBY') return null;
    return this.personas[this.activePersonaId];
  }

  transitionToPersona(personaId: PersonaId): {
    persona: PersonaDefinition;
    configMessage: RelayConfigMessage;
  } {
    this.activePersonaId = personaId;
    this.state = 'ACTIVE_PERSONA';
    this.englishQuestionMode = false;
    this.lastTargetPhrase = undefined;
    const persona = this.personas[personaId];
    return {
      persona,
      configMessage: buildPersonaConfigMessage(persona, this.activeTtsProvider),
    };
  }

  transitionToLobby(): RelayConfigMessage {
    this.activePersonaId = 'LOBBY';
    this.state = 'LOBBY';
    this.englishQuestionMode = false;
    this.lastTargetPhrase = undefined;
    return buildLobbyConfigMessage(this.env, this.activeTtsProvider);
  }

  enterCallbackClosing(jobId: string): void {
    this.state = 'CALLBACK_CLOSING';
    this.pendingCallbackJobId = jobId;
    this.englishQuestionMode = false;
  }

  enterCallbackDelivery(personaId: PersonaId, jobId: string): {
    persona: PersonaDefinition;
    configMessage: RelayConfigMessage;
  } {
    this.activePersonaId = personaId;
    this.state = 'CALLBACK_DELIVERY';
    this.pendingCallbackJobId = jobId;
    this.englishQuestionMode = false;
    const persona = this.personas[personaId];
    return {
      persona,
      configMessage: buildPersonaConfigMessage(persona, this.activeTtsProvider),
    };
  }

  completeCallbackDelivery(): void {
    this.pendingCallbackJobId = undefined;
    this.state = this.activePersonaId === 'LOBBY' ? 'LOBBY' : 'ACTIVE_PERSONA';
  }

  setEnglishQuestionMode(enabled: boolean): RelayConfigMessage | null {
    const persona = this.getActivePersona();
    if (!persona) {
      this.englishQuestionMode = false;
      return null;
    }
    this.englishQuestionMode = enabled;
    return buildEnglishTurnConfigMessage(enabled, persona);
  }

  setActiveTtsProvider(provider: TtsProvider): void {
    this.activeTtsProvider = provider;
  }

  markEnded(): void {
    this.state = 'ENDED';
    this.nextGeneration();
  }

  toSnapshot(): ActiveSessionSnapshot {
    return {
      callSid: this.callSid,
      sessionId: this.sessionId,
      userPhone: this.userPhone,
      state: this.state,
      activePersonaId: this.activePersonaId,
      activeTtsProvider: this.activeTtsProvider,
      englishQuestionMode: this.englishQuestionMode,
      lastTargetPhrase: this.lastTargetPhrase,
      pendingCallbackJobId: this.pendingCallbackJobId,
      updatedAt: new Date().toISOString(),
    };
  }

  static fromSnapshot(
    snapshot: ActiveSessionSnapshot,
    personas: Record<PersonaId, PersonaDefinition>,
    env: AppEnv,
  ): SessionFSM {
    const fsm = new SessionFSM({
      callSid: snapshot.callSid,
      sessionId: snapshot.sessionId,
      userPhone: snapshot.userPhone,
      personas,
      env,
      initialPersonaId: snapshot.activePersonaId,
      initialState: snapshot.state,
      initialTtsProvider: snapshot.activeTtsProvider,
    });
    fsm.englishQuestionMode = snapshot.englishQuestionMode;
    fsm.lastTargetPhrase = snapshot.lastTargetPhrase;
    fsm.pendingCallbackJobId = snapshot.pendingCallbackJobId;
    return fsm;
  }
}

/**
 * Builds the atomic Twilio Conversation Relay `config` message for a persona.
 * IMPORTANT:
 * - Each language `code` appears at most once (Twilio rejects duplicate codes).
 * - Syncs the persona's ElevenLabs v4 voice onto BOTH target `ttsLanguage` AND `en-US`
 *   so automatic bilingual English corrections speak in the SAME character voice!
 * - For Mandarin where `ttsLanguage` (`cmn-CN`) !== `transcriptionLanguage` (`zh-CN`),
 *   emits 3 unique entries (`cmn-CN` TTS, `zh-CN` STT, `en-US` TTS).
 */
export function buildPersonaConfigMessage(
  persona: PersonaDefinition,
  activeTtsProvider: TtsProvider,
): RelayConfigMessage {
  const targetVoice = getActivePersonaVoiceString(persona, activeTtsProvider);
  const enVoice = getEnglishVoiceForPersona(persona, activeTtsProvider);
  const hints = persona.hints.join(',');

  const languageEntries: RelayConfigLanguageEntry[] = [];

  if (persona.ttsLanguage === persona.transcriptionLanguage) {
    languageEntries.push({
      code: persona.ttsLanguage,
      ttsProvider: activeTtsProvider,
      voice: targetVoice,
      transcriptionProvider: persona.transcriptionProvider,
      speechModel: persona.speechModel,
      hints,
    });
  } else {
    languageEntries.push({
      code: persona.ttsLanguage,
      ttsProvider: activeTtsProvider,
      voice: targetVoice,
    });
    languageEntries.push({
      code: persona.transcriptionLanguage,
      transcriptionProvider: persona.transcriptionProvider,
      speechModel: persona.speechModel,
      hints,
    });
  }

  // Always update en-US TTS voice so <en> coaching corrections match the active persona voice
  languageEntries.push({
    code: 'en-US',
    ttsProvider: activeTtsProvider,
    voice: enVoice,
  });

  return {
    type: 'config',
    language: languageEntries,
    session: {
      ttsLanguage: persona.ttsLanguage,
      transcriptionLanguage: persona.transcriptionLanguage,
      turnDetection: persona.turnDetection.turnDetection,
      turnMinSilence: persona.turnDetection.turnMinSilence,
      speechTimeout: persona.turnDetection.speechTimeout,
      eotThreshold: persona.turnDetection.eotThreshold,
      interruptSensitivity: persona.turnDetection.interruptSensitivity,
      ignoreBackchannel: true,
    },
  };
}

export function buildLobbyConfigMessage(
  env: AppEnv,
  activeTtsProvider: TtsProvider,
): RelayConfigMessage {
  const lobby = getLobbyVoiceProfile(env);
  const enVoice =
    activeTtsProvider === 'ElevenLabs'
      ? buildElevenLabsVoiceString(
          lobby.elevenLabsVoiceId,
          lobby.elevenLabsModel,
          lobby.stability,
          lobby.similarity,
        )
      : activeTtsProvider === 'Google'
        ? lobby.googleVoice
        : lobby.amazonVoice;

  return {
    type: 'config',
    language: [
      {
        code: 'en-US',
        ttsProvider: activeTtsProvider,
        voice: enVoice,
        transcriptionProvider: 'Deepgram',
        speechModel: 'nova-3-general',
        hints:
          'Japanese,Spanish,Mandarin,Chinese,Takeshi,Haruka,Ren,Mateo,Elena,Carlos,Master Lin,Mei,Xiao Bao,Yakuza',
      },
    ],
    session: {
      ttsLanguage: 'en-US',
      transcriptionLanguage: 'en-US',
      turnDetection: true,
      turnMinSilence: 500,
      speechTimeout: 2100,
      eotThreshold: 0.8,
      interruptSensitivity: 'high',
      ignoreBackchannel: true,
    },
  };
}

export function buildEnglishTurnConfigMessage(
  enabled: boolean,
  persona: PersonaDefinition,
): RelayConfigMessage {
  return {
    type: 'config',
    session: {
      transcriptionLanguage: enabled ? 'en-US' : persona.transcriptionLanguage,
    },
  };
}

export function normalizeCanonicalUserPhone(params: {
  direction?: string;
  from?: string;
  to?: string;
  customUserPhone?: string;
}): string {
  if (params.customUserPhone && params.customUserPhone.trim().length > 0) {
    return params.customUserPhone.trim();
  }
  const dir = (params.direction ?? 'inbound').toLowerCase();
  if (dir === 'outbound' || dir === 'outbound-api' || dir === 'outbound-dial') {
    return params.to?.trim() || params.from?.trim() || 'unknown';
  }
  return params.from?.trim() || params.to?.trim() || 'unknown';
}
