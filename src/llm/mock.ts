import type { PersonaId } from '../config/personas.js';
import type { LLMProvider, LlmStreamEvent, StreamTurnInput, VerifiedGrammarAnswer } from './types.js';

export interface MockProviderOptions {
  chunkDelayMs?: number;
  chunkSize?: number;
}

/**
 * Deterministic zero-cost LLM provider for offline development, browser simulator demos,
 * and automated Vitest integration suites.
 * Exercises EVERY core feature:
 * - Voice-driven persona switching across all 9 NPCs
 * - Automatic bilingual <en>/<target>/<correction/> tutoring (including "Watashi wa no desu desu")
 * - Anti-hallucination async callback triggering
 * - In-character target-language responses with ElevenLabs v4 audio tags
 */
export class MockProvider implements LLMProvider {
  readonly name = 'mock' as const;
  private chunkDelayMs: number;
  private chunkSize: number;

  constructor(opts: MockProviderOptions = {}) {
    this.chunkDelayMs = opts.chunkDelayMs ?? 12;
    this.chunkSize = opts.chunkSize ?? 14;
  }

  async *streamTurn(input: StreamTurnInput): AsyncGenerator<LlmStreamEvent, void, unknown> {
    const lastUserMsg = [...input.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const lower = lastUserMsg.toLowerCase();

    // 1. Check nuanced grammar question -> Anti-hallucination callback
    if (shouldTriggerCallback(lower)) {
      const language = detectCallbackLanguage(input.activePersonaId, lower);
      const topic = detectCallbackTopic(lower, language);
      yield {
        type: 'tool_call',
        name: 'trigger_verified_callback',
        args: {
          question: lastUserMsg,
          language,
          topic,
          callerUtterance: lastUserMsg,
        },
      };
      yield { type: 'done' };
      return;
    }

    // 2. Check voice-driven persona switch request
    const switchTarget = detectPersonaSwitch(lower, input.activePersonaId);
    if (switchTarget && switchTarget !== input.activePersonaId) {
      yield {
        type: 'tool_call',
        name: 'switch_persona',
        args: {
          personaId: switchTarget,
          reason: `Caller asked to switch to ${switchTarget}`,
        },
      };
      yield { type: 'done' };
      return;
    }

    // 3. Lobby response
    if (input.activePersonaId === 'LOBBY') {
      const reply =
        '<en>I can connect you to Japanese, Spanish, or Mandarin. Press 1 through 3 for Japanese, 4 through 6 for Spanish, 7 through 9 for Mandarin, or just say a character name like Takeshi or Elena.</en>';
      yield* this.streamString(reply, input.signal);
      yield { type: 'done' };
      return;
    }

    // 4. Active persona — Automatic bilingual correction checks!
    const correctionReply = detectCorrectionScenario(input.activePersonaId, lastUserMsg, lower);
    if (correctionReply) {
      yield* this.streamString(correctionReply, input.signal);
      yield { type: 'done' };
      return;
    }

    // 5. Explicit English question turn (via pressing 0 or asking in English)
    if (input.isEnglishQuestionTurn || lower.includes('how do i say') || lower.includes('in english')) {
      const helpReply = buildEnglishHelpReply(input.activePersonaId, lastUserMsg);
      yield* this.streamString(helpReply, input.signal);
      yield { type: 'done' };
      return;
    }

    // 6. Normal in-character target-language conversation reply
    const normalReply = buildInCharacterReply(input.activePersonaId, lastUserMsg);
    yield* this.streamString(normalReply, input.signal);
    yield { type: 'done' };
  }

  private async *streamString(
    text: string,
    signal: AbortSignal,
  ): AsyncGenerator<LlmStreamEvent, void, unknown> {
    for (let i = 0; i < text.length; i += this.chunkSize) {
      if (signal.aborted) return;
      const slice = text.slice(i, i + this.chunkSize);
      yield { type: 'token', text: slice };
      if (this.chunkDelayMs > 0) {
        await delay(this.chunkDelayMs, signal);
        if (signal.aborted) return;
      }
    }
  }

  async verifyGrammarRule(params: {
    question: string;
    language: string;
    topic: string;
    callerUtterance: string;
    kbReferences: Array<{ id: string; title: string; rule: string; examples: string[] }>;
  }): Promise<VerifiedGrammarAnswer> {
    const first = params.kbReferences[0];
    if (first) {
      return {
        ruleSummary: first.title,
        spokenExplanationEn: `${first.rule}`,
        targetExample: first.examples[0] ?? '',
        secondExample: first.examples[1] ?? '',
        commonMistake: `Learners often confuse the nuance in ${first.title}.`,
        sources: params.kbReferences.map((r) => r.id),
      };
    }

    return {
      ruleSummary: `Verified nuance for ${params.topic}`,
      spokenExplanationEn: `Regarding ${params.topic} in ${params.language}: pay close attention to context and social register before choosing the particle or verb ending.`,
      targetExample:
        params.language === 'Japanese'
          ? '私が確認します。'
          : params.language === 'Spanish'
            ? 'Aunque llueva mañana, iremos a la reunión.'
            : '我昨天买了两本书。',
      secondExample:
        params.language === 'Japanese'
          ? '私は学生です。'
          : params.language === 'Spanish'
            ? 'Usted tiene mucha razón.'
            : '请问您怎么称呼？',
      commonMistake: 'Translating word-for-word from English instead of following the target register.',
      sources: ['mock-general'],
    };
  }

  async summarizeCall(params: {
    existingSummary?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    lastPersonaName?: string;
    recentCorrections: Array<{ heard: string; corrected: string; rule: string }>;
  }): Promise<string> {
    const persona = params.lastPersonaName ?? 'Lobby';
    const lastCorr = params.recentCorrections.at(-1);
    if (lastCorr) {
      return `Practiced with ${persona} and worked on fixing "${lastCorr.heard}" to "${lastCorr.corrected}".`;
    }
    return `Practiced conversation with ${persona} (${params.messages.length} messages).`;
  }
}

function shouldTriggerCallback(lower: string): boolean {
  const triggers = [
    'difference between',
    'wa and ga',
    'wa vs ga',
    'はとが',
    'は と が',
    'nuanced',
    'verify',
    'call me back',
    'callback',
    'etymology',
    'tone sandhi',
    'pitch accent',
    'subjunctive',
    'por vs para',
    'por and para',
    '了',
  ];
  return triggers.some((t) => lower.includes(t));
}

function detectCallbackLanguage(
  personaId: 'LOBBY' | PersonaId,
  lower: string,
): 'Japanese' | 'Spanish' | 'Mandarin Chinese' | 'General' {
  if (lower.includes('wa') || lower.includes('ga') || lower.includes('は') || lower.includes('pitch accent')) {
    return 'Japanese';
  }
  if (lower.includes('subjunctive') || lower.includes('por') || lower.includes('para') || lower.includes('ser') || lower.includes('estar')) {
    return 'Spanish';
  }
  if (lower.includes('tone sandhi') || lower.includes('了') || lower.includes('把')) {
    return 'Mandarin Chinese';
  }
  if (personaId.startsWith('ja_')) return 'Japanese';
  if (personaId.startsWith('es_')) return 'Spanish';
  if (personaId.startsWith('zh_')) return 'Mandarin Chinese';
  return 'General';
}

function detectCallbackTopic(lower: string, language: string): string {
  if (lower.includes('wa') && lower.includes('ga')) return 'wa vs ga particle contrast';
  if (lower.includes('は') && lower.includes('が')) return 'wa vs ga particle contrast';
  if (lower.includes('subjunctive')) return 'Spanish subjunctive usage';
  if (lower.includes('por') && lower.includes('para')) return 'por vs para distinction';
  if (lower.includes('tone sandhi')) return 'Mandarin third-tone sandhi';
  if (lower.includes('了')) return 'Mandarin aspect vs sentence-final le';
  if (lower.includes('pitch accent')) return 'Japanese pitch accent rule';
  return `${language} nuanced grammar rule`;
}

function detectPersonaSwitch(lower: string, current: 'LOBBY' | PersonaId): PersonaId | null {
  const wantsSwitch =
    current === 'LOBBY' ||
    /\b(switch|change|talk to|speak with|try|give me|connect|transfer)\b/.test(lower);
  if (!wantsSwitch) return null;

  if (lower.includes('yakuza') || lower.includes('mafia') || lower.includes('takeshi')) return 'ja_yakuza';
  if (lower.includes('haruka') || (lower.includes('japanese') && (lower.includes('polite') || lower.includes('standard') || lower.includes('regular')))) return 'ja_standard';
  if (lower.includes('ren') || (lower.includes('japanese') && (lower.includes('slang') || lower.includes('youth')))) return 'ja_slang';
  if (lower.includes('japanese')) return 'ja_standard';

  if (lower.includes('pana') || lower.includes('mateo') || (lower.includes('spanish') && lower.includes('street'))) return 'es_pana';
  if (lower.includes('ejecutivo') || lower.includes('elena') || (lower.includes('spanish') && (lower.includes('business') || lower.includes('formal')))) return 'es_ejecutivo';
  if (lower.includes('socio') || lower.includes('carlos') || (lower.includes('spanish') && (lower.includes('casual') || lower.includes('peer')))) return 'es_socio';
  if (lower.includes('spanish')) return 'es_socio';

  if (lower.includes('elder') || lower.includes('master lin') || lower.includes('lin')) return 'zh_elder';
  if (lower.includes('mei') || ((lower.includes('chinese') || lower.includes('mandarin')) && (lower.includes('pro') || lower.includes('business') || lower.includes('adult')))) return 'zh_pro';
  if (lower.includes('xiao bao') || lower.includes('child') || lower.includes('kid') || ((lower.includes('chinese') || lower.includes('mandarin')) && lower.includes('youth'))) return 'zh_youth';
  if (lower.includes('chinese') || lower.includes('mandarin')) return 'zh_pro';

  return null;
}

function detectCorrectionScenario(
  personaId: PersonaId,
  raw: string,
  lower: string,
): string | null {
  // User's signature example: "Watashi wa no desu desu" / "わたしはのですです"
  if (
    lower.includes('no desu desu') ||
    lower.includes('desu desu') ||
    raw.includes('のですです') ||
    raw.includes('ですです')
  ) {
    if (personaId === 'ja_yakuza') {
      return [
        '<en>Hold on—saying watashi wa no desu desu does not make sense in Japanese. You do not need no there, and you only put desu once at the end for polite speech. To show proper respect in standard Japanese, say:</en>',
        '<target>[slowly] 私は学生です。</target>',
        '<en>And with me, drop the stiff politeness and keep it bold like this:</en>',
        '<target>[gruff] 俺は学生だぜ。</target>',
        '<en>Try saying the polite one back to me cleanly!</en>',
        '<correction heard="Watashi wa no desu desu" corrected="私は学生です" rule="Do not insert redundant no or double desu; use desu once at the end for polite respect."/>',
      ].join('');
    }
    return [
      '<en>Hold on! Saying watashi wa no desu desu does not make sense in Japanese. You should not add no before desu, and you only use desu once at the end to show respect. Here is how to say it properly in Japanese:</en>',
      '<target>[slowly] 私は学生です。</target>',
      '<en>Give that a try—repeat it back to me, and we will keep going!</en>',
      '<correction heard="Watashi wa no desu desu" corrected="私は学生です" rule="Drop redundant no and use desu only once at the end to express polite respect."/>',
    ].join('');
  }

  // Register mismatch: polite desu/masu to Yakuza Takeshi
  if (personaId === 'ja_yakuza' && (raw.includes('です') || raw.includes('ます') || lower.includes('desu') || lower.includes('masu'))) {
    return [
      '<en>Whoa there—you used polite desu-masu textbook speech with me! That sounds way too stiff for a Yakuza boss. Keep it punchy and direct like this:</en>',
      '<target>[gruff] おい、俺はわかったぞ！</target>',
      '<en>Try dropping the polite ending and saying it again!</en>',
      '<correction heard="' + escapeAttr(raw) + '" corrected="俺はわかったぞ" rule="Match Yakuza rough register by replacing desu/masu with plain masculine endings."/>',
    ].join('');
  }

  // Register mismatch: informal "tú" with formal executive Elena
  if (
    personaId === 'es_ejecutivo' &&
    /\b(tú|tu|tío|tio|cómo estás|como estas|qué pasa|que pasa|dime|tienes)\b/i.test(lower)
  ) {
    return [
      '<en>Careful—in a formal business meeting you should not use casual tú or slang like tío. Use formal usted to show professional respect. Here is how you say it properly in Spanish:</en>',
      '<target>[professional] Buenos días, ¿cómo está usted? ¿Podría ayudarme?</target>',
      '<en>Repeat that formal phrase back to me and we will continue our meeting.</en>',
      '<correction heard="' + escapeAttr(raw) + '" corrected="Buenos días, ¿cómo está usted?" rule="Use formal usted instead of informal tú in executive business Spanish."/>',
    ].join('');
  }

  // Register mismatch: blunt "你" with elder Master Lin
  if (personaId === 'zh_elder' && (raw.includes('你好吗') || /\bni hao\b/i.test(lower))) {
    return [
      '<en>When addressing an elder in Mandarin, using plain ni sounds a little too casual. Switch to respectful nin to show warmth and honor. Here is the respectful way to say it:</en>',
      '<target>[slow, low voice] 您好，林老先生，请问您身体好吗？</target>',
      '<en>Try greeting me again using nin!</en>',
      '<correction heard="' + escapeAttr(raw) + '" corrected="您好，林老先生，请问您身体好吗？" rule="Use respectful 您 (nin) instead of 你 (ni) when greeting elders."/>',
    ].join('');
  }

  // Broken "我是好" / "wo shi hao" in Mandarin
  if (personaId.startsWith('zh_') && (raw.includes('我是好') || lower.includes('wo shi hao'))) {
    return [
      '<en>In Mandarin, you do not translate English "I am good" literally with shi. Replace shi with hen before adjectives so it sounds natural. Here is how you say it correctly:</en>',
      '<target>[slowly] 我很好，谢谢！</target>',
      '<en>Repeat that back and let us keep practicing!</en>',
      '<correction heard="我是好" corrected="我很好" rule="Use 很 (hen) instead of 是 (shi) before stative adjectives like 好."/>',
    ].join('');
  }

  return null;
}

function buildEnglishHelpReply(personaId: PersonaId, question: string): string {
  if (personaId.startsWith('ja_')) {
    return `<en>Good question! In Japanese, you can politely ask for a moment by saying this phrase:</en><target>[slowly] ちょっと待ってください。</target><en>Repeat it once, or keep talking about ${sanitizeShort(question)}.</en>`;
  }
  if (personaId.startsWith('es_')) {
    return `<en>Sure thing! In Spanish, here is a clean natural way to say "could you repeat that slowly?":</en><target>[slowly] ¿Puede repetir eso más despacio, por favor?</target><en>Try saying that back to me!</en>`;
  }
  return `<en>Great question! In Mandarin, here is a natural way to ask someone to repeat slowly:</en><target>[slowly] 请问可以再说一遍吗？</target><en>Give it a try!</en>`;
}

function buildInCharacterReply(personaId: PersonaId, raw: string): string {
  switch (personaId) {
    case 'ja_yakuza':
      return '<target>[gruff] 悪くねえな、お前！その調子で次は何を言うつもりだ？</target>';
    case 'ja_standard':
      return '<target>[warmly] とても自然で丁寧ですね！今日はどんなことをお話ししますか？</target>';
    case 'ja_slang':
      return '<target>[fast] マジでそれな！めっちゃ上手いじゃん、次はどこ行く？</target>';
    case 'es_pana':
      return '<target>[briskly] ¡Qué guay, tío! Suenas genial, venga cuéntame más.</target>';
    case 'es_ejecutivo':
      return '<target>[professional] Excelente observación. Me parece un punto muy acertado para nuestra reunión.</target>';
    case 'es_socio':
      return '<target>[friendly] ¡Claro que sí! Oye, me encanta cómo suena eso. ¿Qué planes tienes hoy?</target>';
    case 'zh_elder':
      return '<target>[slow, low voice] 甚好，年轻人进步很快。继续说说你的想法吧。</target>';
    case 'zh_pro':
      return '<target>[clear] 表达得很清楚，很有条理。我们继续下一个话题吧。</target>';
    case 'zh_youth':
      return `<target>[excited] 哇，太棒了啦！你说的真好玩！我们再聊一句呀！</target>`;
    default: {
      const _exhaustive: never = personaId;
      void raw;
      return _exhaustive;
    }
  }
}

function escapeAttr(val: string): string {
  return val.replace(/["<>]/g, '').slice(0, 100);
}

function sanitizeShort(val: string): string {
  return val.replace(/[<>]/g, '').slice(0, 40);
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal.aborted) {
      clearTimeout(timer);
      resolve();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
