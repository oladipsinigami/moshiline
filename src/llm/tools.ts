import type OpenAI from 'openai';
import type Anthropic from '@anthropic-ai/sdk';
import type { PersonaId } from '../config/personas.js';

export const ALL_PERSONA_IDS: PersonaId[] = [
  'ja_yakuza',
  'ja_standard',
  'ja_slang',
  'es_pana',
  'es_ejecutivo',
  'es_socio',
  'zh_elder',
  'zh_pro',
  'zh_youth',
];

const SWITCH_PERSONA_SCHEMA = {
  type: 'object' as const,
  properties: {
    personaId: {
      type: 'string',
      enum: ALL_PERSONA_IDS,
      description:
        'Target persona ID: ja_yakuza (Takeshi), ja_standard (Haruka), ja_slang (Ren), es_pana (Mateo), es_ejecutivo (Elena), es_socio (Carlos), zh_elder (Master Lin), zh_pro (Mei), zh_youth (Xiao Bao).',
    },
    reason: {
      type: 'string',
      description: 'Short reason for switching.',
    },
  },
  required: ['personaId'],
  additionalProperties: false,
};

const TRIGGER_CALLBACK_SCHEMA = {
  type: 'object' as const,
  properties: {
    question: {
      type: 'string',
      description: 'Exact nuanced grammar/linguistic question to verify asynchronously.',
    },
    language: {
      type: 'string',
      enum: ['Japanese', 'Spanish', 'Mandarin Chinese', 'General'],
    },
    topic: {
      type: 'string',
      description: 'Short topic label, e.g. "wa vs ga contrast" or "subjunctive after aunque".',
    },
    callerUtterance: {
      type: 'string',
      description: 'Verbatim caller prompt that triggered the verification.',
    },
  },
  required: ['question', 'language', 'topic', 'callerUtterance'],
  additionalProperties: false,
};

export function getOpenAiTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: 'function',
      function: {
        name: 'switch_persona',
        description:
          'Switch the call immediately to one of the 9 language tutor NPC personas. Call with NO spoken preamble text.',
        parameters: SWITCH_PERSONA_SCHEMA,
      },
    },
    {
      type: 'function',
      function: {
        name: 'trigger_verified_callback',
        description:
          'Anti-hallucination escalation: use when a grammar, etymology, pitch-accent, or tone-sandhi question exceeds confidence threshold or the caller asks to verify it. Ends the call gracefully and triggers an async researched callback. Call with NO spoken preamble text.',
        parameters: TRIGGER_CALLBACK_SCHEMA,
      },
    },
  ];
}

export function getAnthropicTools(): Anthropic.Tool[] {
  return [
    {
      name: 'switch_persona',
      description:
        'Switch the call immediately to one of the 9 language tutor NPC personas. Call with NO spoken preamble text.',
      input_schema: SWITCH_PERSONA_SCHEMA,
    },
    {
      name: 'trigger_verified_callback',
      description:
        'Anti-hallucination escalation: use when a grammar, etymology, pitch-accent, or tone-sandhi question exceeds confidence threshold or the caller asks to verify it. Ends the call gracefully and triggers an async researched callback. Call with NO spoken preamble text.',
      input_schema: TRIGGER_CALLBACK_SCHEMA,
    },
  ];
}

export function isValidPersonaId(value: string): value is PersonaId {
  return (ALL_PERSONA_IDS as string[]).includes(value);
}
