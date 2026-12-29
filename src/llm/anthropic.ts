import Anthropic from '@anthropic-ai/sdk';
import type { LLMProvider, LlmStreamEvent, StreamTurnInput, VerifiedGrammarAnswer } from './types.js';
import { getAnthropicTools, isValidPersonaId } from './tools.js';

export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic' as const;
  private client: Anthropic;
  private model: string;
  private verifierModel: string;

  constructor(opts: { apiKey: string; model: string; verifierModel: string }) {
    this.client = new Anthropic({ apiKey: opts.apiKey });
    this.model = opts.model;
    this.verifierModel = opts.verifierModel;
  }

  async *streamTurn(input: StreamTurnInput): AsyncGenerator<LlmStreamEvent, void, unknown> {
    const availableTools = input.disableSwitchTool
      ? getAnthropicTools().filter((t) => t.name !== 'switch_persona')
      : getAnthropicTools();

    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: 300,
        temperature: 0.65,
        system: input.systemPrompt,
        tools: availableTools,
        messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
      },
      { signal: input.signal },
    );

    const toolBlocks = new Map<number, { name: string; inputJson: string }>();

    for await (const event of stream) {
      if (input.signal.aborted) return;

      if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
        toolBlocks.set(event.index, {
          name: event.content_block.name,
          inputJson: '',
        });
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          yield { type: 'token', text: event.delta.text };
        } else if (event.delta.type === 'input_json_delta') {
          const existing = toolBlocks.get(event.index);
          if (existing) {
            existing.inputJson += event.delta.partial_json;
          }
        }
      }
    }

    for (const tb of toolBlocks.values()) {
      const parsed = parseAnthropicToolCall(tb.name, tb.inputJson);
      if (parsed) yield parsed;
    }

    yield { type: 'done' };
  }

  async verifyGrammarRule(params: {
    question: string;
    language: string;
    coachingLanguage?: string;
    topic: string;
    callerUtterance: string;
    kbReferences: Array<{ id: string; title: string; rule: string; examples: string[] }>;
  }): Promise<VerifiedGrammarAnswer> {
    const kbContext = params.kbReferences
      .map(
        (r) =>
          `[${r.id}] ${r.title}\nRule: ${r.rule}\nExamples: ${r.examples.join(' | ')}`,
      )
      .join('\n\n');

    const coachLang = params.coachingLanguage?.trim();
    const isCustomCoach = Boolean(coachLang && coachLang !== 'en-US' && !coachLang.toLowerCase().startsWith('english (en-us)'));
    const explainLangLabel = isCustomCoach ? coachLang! : 'English';

    const res = await this.client.messages.create({
      model: this.verifierModel,
      max_tokens: 450,
      temperature: 0.1,
      system:
        `You are a rigorous linguistics verifier preparing a concise, accurate phone explanation. Reply with ONLY valid JSON containing keys: ruleSummary (in ${explainLangLabel}), spokenExplanationEn (2-3 plain ${explainLangLabel} sentences, no markdown), targetExample, secondExample, commonMistake (in ${explainLangLabel}).`,
      messages: [
        {
          role: 'user',
          content: [
            `Language: ${params.language}`,
            `Topic: ${params.topic}`,
            `Question: ${params.question}`,
            `Caller utterance: ${params.callerUtterance}`,
            kbContext ? `Reference KB:\n${kbContext}` : 'No KB entry matched; rely on verified standard grammar.',
          ].join('\n\n'),
        },
      ],
    });

    const textBlock = res.content.find((b) => b.type === 'text');
    const raw = textBlock && textBlock.type === 'text' ? textBlock.text : '{}';
    const jsonMatch = /\{[\s\S]*\}/.exec(raw);
    const parsed = safeJsonParse(jsonMatch ? jsonMatch[0] : raw);

    return {
      ruleSummary: asString(parsed.ruleSummary, `Verified note on ${params.topic}.`),
      spokenExplanationEn: asString(
        parsed.spokenExplanationEn,
        `Here is the accurate rule for ${params.topic}. Focus on how register and particles shift meaning.`,
      ),
      targetExample: asString(parsed.targetExample, ''),
      secondExample: asString(parsed.secondExample, ''),
      commonMistake: asString(parsed.commonMistake, 'Mixing registers or misplacing particles.'),
      sources: params.kbReferences.map((r) => r.id),
    };
  }

  async summarizeCall(params: {
    existingSummary?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    lastPersonaName?: string;
    recentCorrections: Array<{ heard: string; corrected: string; rule: string }>;
  }): Promise<string> {
    const transcript = params.messages
      .slice(-12)
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n');

    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: 120,
      temperature: 0.2,
      system:
        'Summarize this language-tutoring phone call in 1-2 short plain-text sentences for a future "welcome back" greeting. Mention the persona, practiced topic, and 1 correction if present.',
      messages: [
        {
          role: 'user',
          content: `Prior summary: ${params.existingSummary ?? 'None'}\nPersona: ${params.lastPersonaName ?? 'Lobby'}\nCorrections: ${JSON.stringify(params.recentCorrections.slice(-3))}\nTranscript:\n${transcript}`,
        },
      ],
    });

    const block = res.content.find((b) => b.type === 'text');
    return (block && block.type === 'text' ? block.text.trim() : '') || params.existingSummary || '';
  }
}

function parseAnthropicToolCall(
  name: string,
  rawArgs: string,
): Extract<LlmStreamEvent, { type: 'tool_call' }> | null {
  const args = safeJsonParse(rawArgs);
  if (name === 'switch_persona') {
    const pid = typeof args.personaId === 'string' ? args.personaId : '';
    if (!isValidPersonaId(pid)) return null;
    return {
      type: 'tool_call',
      name: 'switch_persona',
      args: {
        personaId: pid,
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      },
    };
  }
  if (name === 'trigger_verified_callback') {
    const lang = args.language;
    const validLang =
      lang === 'Japanese' ||
      lang === 'Spanish' ||
      lang === 'Mandarin Chinese' ||
      lang === 'General'
        ? lang
        : 'General';
    return {
      type: 'tool_call',
      name: 'trigger_verified_callback',
      args: {
        question: asString(args.question, 'Nuanced grammar rule verification'),
        language: validLang,
        topic: asString(args.topic, 'grammar nuance'),
        callerUtterance: asString(args.callerUtterance, ''),
      },
    };
  }
  return null;
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const val: unknown = JSON.parse(raw);
    return typeof val === 'object' && val !== null ? (val as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function asString(val: unknown, fallback: string): string {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}
