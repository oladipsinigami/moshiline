import type { CoachingLanguageCode } from '../config/coachingLanguages.js';
import type { PersonaId, SessionPersonaKey, TtsProvider } from '../config/personas.js';
import type { VerifiedGrammarAnswer } from '../llm/types.js';

export interface CorrectionRecord {
  heard: string;
  corrected: string;
  rule: string;
  language: string;
  personaId: PersonaId;
  timestamp: string;
}

export interface CallerProfile {
  callerId: string; // canonical E.164 or sim:*
  lastPersonaId?: PersonaId;
  coachingLanguage?: CoachingLanguageCode;
  totalCalls: number;
  rollingSummary?: string;
  recentCorrections: CorrectionRecord[];
  masteredPhrases: string[];
  pendingCallbackJobId?: string;
  updatedAt: string;
}

export interface TurnRecord {
  role: 'user' | 'assistant';
  content: string;
  personaId: SessionPersonaKey;
  timestamp: string;
}

export type SessionLifecycleState =
  | 'LOBBY'
  | 'ACTIVE_PERSONA'
  | 'CALLBACK_CLOSING'
  | 'CALLBACK_DELIVERY'
  | 'ENDED';

export interface ActiveSessionSnapshot {
  callSid: string;
  sessionId: string;
  userPhone: string;
  state: SessionLifecycleState;
  activePersonaId: SessionPersonaKey;
  activeTtsProvider: TtsProvider;
  coachingLanguage?: CoachingLanguageCode;
  englishQuestionMode: boolean;
  lastTargetPhrase?: string;
  pendingCallbackJobId?: string;
  updatedAt: string;
}

export type CallbackJobStatus =
  | 'QUEUED'
  | 'RESEARCHING'
  | 'READY_TO_CALL'
  | 'DIALING'
  | 'DELIVERED'
  | 'RETRY_SCHEDULED'
  | 'FAILED';

export interface CallbackJob {
  jobId: string;
  callerId: string;
  originCallSid: string;
  personaId: PersonaId;
  question: string;
  language: string;
  coachingLanguage?: CoachingLanguageCode;
  topic: string;
  callerUtterance: string;
  status: CallbackJobStatus;
  verifiedAnswer?: VerifiedGrammarAnswer;
  attempts: number;
  maxRetries: number;
  originCallEnded: boolean;
  nextDialAt?: number; // epoch ms
  outboundCallSid?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StateStore {
  readonly kind: 'redis' | 'memory';
  getProfile(callerId: string): Promise<CallerProfile | null>;
  saveProfile(profile: CallerProfile): Promise<void>;
  getHistory(callerId: string): Promise<TurnRecord[]>;
  appendHistory(callerId: string, entry: TurnRecord, maxTurns?: number): Promise<void>;
  replaceLastAssistantTurn(callerId: string, newContent: string): Promise<void>;
  getSession(callSid: string): Promise<ActiveSessionSnapshot | null>;
  saveSession(snapshot: ActiveSessionSnapshot): Promise<void>;
  deleteSession(callSid: string): Promise<void>;
  getCallbackJob(jobId: string): Promise<CallbackJob | null>;
  saveCallbackJob(job: CallbackJob): Promise<void>;
  listPendingCallbacks(): Promise<CallbackJob[]>;
  acquireCallbackLock(jobId: string, ttlSeconds: number): Promise<boolean>;
  releaseCallbackLock(jobId: string): Promise<void>;
  checkRateLimit(key: string, maxRequests: number, windowSeconds: number): Promise<boolean>;
  close(): Promise<void>;
}
