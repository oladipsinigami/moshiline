import type { PersonaId } from '../config/personas.js';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface StreamTurnInput {
  systemPrompt: string;
  messages: ChatMessage[];
  activePersonaId: 'LOBBY' | PersonaId;
  signal: AbortSignal;
  isEnglishQuestionTurn?: boolean;
  disableSwitchTool?: boolean;
}

export type ToolCallEvent =
  | {
      type: 'tool_call';
      name: 'switch_persona';
      args: { personaId: PersonaId; reason?: string };
    }
  | {
      type: 'tool_call';
      name: 'trigger_verified_callback';
      args: {
        question: string;
        language: 'Japanese' | 'Spanish' | 'Mandarin Chinese' | 'General';
        topic: string;
        callerUtterance: string;
      };
    };

export type LlmStreamEvent =
  | { type: 'token'; text: string }
  | ToolCallEvent
  | { type: 'done' };

export interface VerifiedGrammarAnswer {
  ruleSummary: string;
  spokenExplanationEn: string;
  targetExample: string;
  secondExample: string;
  commonMistake: string;
  sources: string[];
}

export interface LLMProvider {
  readonly name: 'openai' | 'anthropic' | 'ollama' | 'mock';
  streamTurn(input: StreamTurnInput): AsyncGenerator<LlmStreamEvent, void, unknown>;
  verifyGrammarRule(params: {
    question: string;
    language: string;
    coachingLanguage?: string;
    topic: string;
    callerUtterance: string;
    kbReferences: Array<{ id: string; title: string; rule: string; examples: string[] }>;
  }): Promise<VerifiedGrammarAnswer>;
  summarizeCall(params: {
    existingSummary?: string;
    messages: ChatMessage[];
    lastPersonaName?: string;
    recentCorrections: Array<{ heard: string; corrected: string; rule: string }>;
  }): Promise<string>;
}
