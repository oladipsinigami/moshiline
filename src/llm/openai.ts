import OpenAI from 'openai';
import type { LLMProvider, LlmStreamEvent, StreamTurnInput, VerifiedGrammarAnswer } from './types.js';
import { getOpenAiTools, isValidPersonaId } from './tools.js';

export class OpenAiProvider implements LLMProvider {
  readonly name: 'openai' | 'ollama';
  private client: OpenAI;
  private model: string;
  private verifierModel: string;

  constructor(opts: {
    apiKey: string;
    model: string;
    verifierModel: string;
    baseURL?: string;
    providerName?: 'openai' | 'ollama';
  }) {
    this.name = opts.providerName ?? 'openai';
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
      timeout: 12000,
      maxRetries: 1,
    });
    this.model = opts.model;
    this.verifierModel = opts.verifierModel;
  }

  async *streamTurn(input: StreamTurnInput): AsyncGenerator<LlmStreamEvent, void, unknown> {
    const messages = [
      { role: 'system' as const, content: input.systemPrompt },
      ...input.messages.map((m) => ({ role: m.role, content: m.content })),
    ];

    const availableTools = input.disableSwitchTool
      ? getOpenAiTools().filter((t) => t.type === 'function' && t.function.name !== 'switch_persona')
      : getOpenAiTools();

    let stream;
    try {
      stream = await this.client.chat.completions.create(
        {
          model: this.model,
          stream: true,
          max_tokens: 170,
          temperature: 0.65,
          tools: availableTools,
          tool_choice: 'auto',
          messages,
        },
        { signal: input.signal },
      );
    } catch (err) {
      if (this.name === 'ollama' && isUnsupportedOptionError(err, 'tool')) {
        stream = await this.client.chat.completions.create(
          {
            model: this.model,
            stream: true,
            max_tokens: 170,
            temperature: 0.65,
            messages,
          },
          { signal: input.signal },
        );
      } else {
        throw err;
      }
    }

    const toolBuffers = new Map<number, { name: string; args: string }>();

    for await (const chunk of stream) {
      if (input.signal.aborted) return;
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;

      if (delta.content) {
        yield { type: 'token', text: delta.content };
      }

      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const existing = toolBuffers.get(idx) ?? { name: '', args: '' };
          if (tc.function?.name) existing.name += tc.function.name;
          if (tc.function?.arguments) existing.args += tc.function.arguments;
          toolBuffers.set(idx, existing);
        }
      }
    }

    for (const tb of toolBuffers.values()) {
      const event = parseToolCall(tb.name, tb.args);
      if (event) yield event;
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

    const messages = [
      {
        role: 'system' as const,
        content: [
          'You are a rigorous linguistics verifier preparing a concise, accurate phone explanation.',
          'Return strict JSON with keys:',
          `ruleSummary (string in ${explainLangLabel}), spokenExplanationEn (2-3 plain ${explainLangLabel} sentences, no markdown),`,
          'targetExample (single clean example sentence in the target language only),',
          'secondExample (second clean example sentence in the target language only),',
          `commonMistake (1 concise sentence in ${explainLangLabel} explaining what learners get wrong).`,
        ].join(' '),
      },
      {
        role: 'user' as const,
        content: [
          `Language: ${params.language}`,
          `Topic: ${params.topic}`,
          `Question: ${params.question}`,
          `Caller utterance: ${params.callerUtterance}`,
          kbContext ? `Reference KB:\n${kbContext}` : 'No KB entry matched; rely on verified standard grammar.',
        ].join('\n\n'),
      },
    ];

    let res;
    try {
      res = await this.client.chat.completions.create({
        model: this.verifierModel,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages,
      });
    } catch (err) {
      if (this.name === 'ollama' && isUnsupportedOptionError(err, 'format')) {
        res = await this.client.chat.completions.create({
          model: this.verifierModel,
          temperature: 0.1,
          messages,
        });
      } else {
        throw err;
      }
    }

    const raw = res.choices[0]?.message?.content ?? '{}';
    const parsed = safeJsonParse(raw);
    return {
      ruleSummary: asString(parsed.ruleSummary, `Verified note on ${params.topic}.`),
      spokenExplanationEn: asString(
        parsed.spokenExplanationEn,
        `Here is the accurate rule for ${params.topic}. Pay attention to the particle or verb form that matches context.`,
      ),
      targetExample: asString(parsed.targetExample, ''),
      secondExample: asString(parsed.secondExample, ''),
      commonMistake: asString(parsed.commonMistake, 'Mixing registers or dropping required markers.'),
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

    const res = await this.client.chat.completions.create({
      model: this.model,
      max_tokens: 100,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content:
            'Summarize this language-tutoring phone call in 1-2 short plain-text sentences for a future "welcome back" greeting. Mention the persona, practiced topic, and 1 correction if present.',
        },
        {
          role: 'user',
          content: `Prior summary: ${params.existingSummary ?? 'None'}\nPersona: ${params.lastPersonaName ?? 'Lobby'}\nCorrections: ${JSON.stringify(params.recentCorrections.slice(-3))}\nTranscript:\n${transcript}`,
        },
      ],
    });

    return (res.choices[0]?.message?.content ?? '').trim() || params.existingSummary || '';
  }
}

function isUnsupportedOptionError(err: unknown, keyword: string): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: number }).status;
  const msg = String((err as { message?: string }).message ?? '').toLowerCase();
  return status === 400 || msg.includes(keyword) || msg.includes('unsupported') || msg.includes('does not support');
}

function parseToolCall(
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
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    const val: unknown = JSON.parse(stripped);
    return typeof val === 'object' && val !== null ? (val as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function asString(val: unknown, fallback: string): string {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}
