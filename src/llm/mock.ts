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
    if (
      input.isEnglishQuestionTurn ||
      lower.includes('how do i say') ||
      lower.includes('how to say') ||
      lower.includes('in english') ||
      /\b(what is .+ in (japanese|spanish|mandarin|chinese)|translate)\b/.test(lower)
    ) {
      const helpReply = buildEnglishHelpReply(input.activePersonaId, lastUserMsg);
      yield* this.streamString(helpReply, input.signal);
      yield { type: 'done' };
      return;
    }

    // 6. Normal in-character target-language conversation reply (rotated by turn)
    const turnIndex = Math.floor(Math.max(0, input.messages.length - 1) / 2);
    const normalReply = buildInCharacterReply(input.activePersonaId, lastUserMsg, turnIndex);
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
    coachingLanguage?: string;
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
  // User's signature example (including Whisper phonetic variants like "disudisu" / "des des")
  if (
    lower.includes('no desu desu') ||
    lower.includes('desu desu') ||
    lower.includes('des des') ||
    lower.includes('disu disu') ||
    lower.includes('disudisu') ||
    /\bno\s+(?:desu|des|disu)\b/.test(lower) ||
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

  // Register mismatch: confrontational omae/kisama/temee with polite Haruka
  if (
    personaId === 'ja_standard' &&
    (/\b(omae|kisama|temee|teme)\b/.test(lower) || /お前|貴様|てめえ/.test(raw))
  ) {
    return [
      '<en>Careful! Words like omae, kisama, or temee sound rough and confrontational—save those for Takeshi! To stay respectful in standard polite Japanese, say:</en>',
      '<target>[slowly] すみません、もう少し丁寧に話します。</target>',
      '<en>Try repeating that polite version back to me.</en>',
      '<correction heard="' + escapeAttr(raw) + '" corrected="すみません、もう少し丁寧に話します。" rule="Avoid rough pronouns like omae/kisama in polite Japanese; use respectful desu/masu speech."/>',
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

  // Register mismatch: overly formal "usted" with street Mateo
  if (
    personaId === 'es_pana' &&
    /\b(usted|podría|podria|señor|senor|señora|senora|disculpe)\b/i.test(lower)
  ) {
    return [
      '<en>Relax, tío—using usted sounds way too stiff on the street with me! Keep it relaxed with tú and Madrid street banter like this:</en>',
      '<target>[briskly] ¿Qué pasa, tío? ¿Todo bien?</target>',
      '<en>Try hitting me with that casual vibe!</en>',
      '<correction heard="' + escapeAttr(raw) + '" corrected="¿Qué pasa, tío? ¿Todo bien?" rule="Use relaxed tú and casual phrasing instead of formal usted in street Spanish."/>',
    ].join('');
  }

  // Grammar error: Spanish ser vs estar ("soy bien", "soy mal", "estoy estudiante", "estoy profesor")
  if (
    personaId.startsWith('es_') &&
    /\b(soy bien|soy mal|estoy estudiante|estoy profesor)\b/i.test(lower)
  ) {
    const isState = /\b(soy bien|soy mal)\b/i.test(lower);
    const fix = isState ? 'Estoy bien, gracias.' : 'Soy estudiante.';
    const explain = isState
      ? 'Quick Spanish fix: use estar, not ser, for temporary feelings and states like good or bad. Say it like this:'
      : 'Quick Spanish fix: use ser, not estar, for identity and professions. Say it like this:';
    const rule = isState
      ? 'Use estar for temporary feelings or states instead of ser.'
      : 'Use ser for identity and professions instead of estar.';
    return [
      `<en>${explain}</en>`,
      `<target>[slowly] ${fix}</target>`,
      '<en>Give that a try right back to me!</en>',
      `<correction heard="${escapeAttr(raw)}" corrected="${fix}" rule="${rule}"/>`,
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

  // Grammar error: Mandarin age with redundant 有 ("我有20岁" / "wo you 20 sui")
  if (
    personaId.startsWith('zh_') &&
    (/我有.{1,6}岁/.test(raw) || /\bwo\s+you\s+.{1,12}\s+sui\b/i.test(lower))
  ) {
    return [
      '<en>In Mandarin, do not use you for "have" when stating your age. Drop you and put the number right before sui, like this:</en>',
      '<target>[slowly] 我二十岁。</target>',
      '<en>Try saying your age cleanly without you!</en>',
      `<correction heard="${escapeAttr(raw)}" corrected="我二十岁。" rule="Drop 有 (you) when stating age in Mandarin; use Subject + Number + 岁."/>`,
    ].join('');
  }

  return null;
}

interface PhraseEntry {
  match: RegExp;
  label: string;
  ja: Record<'ja_yakuza' | 'ja_standard' | 'ja_slang', string>;
  es: Record<'es_pana' | 'es_ejecutivo' | 'es_socio', string>;
  zh: Record<'zh_elder' | 'zh_pro' | 'zh_youth', string>;
}

const PHRASEBOOK: PhraseEntry[] = [
  {
    match: /\b(thank you|thanks)\b/i,
    label: 'thank you',
    ja: {
      ja_yakuza: 'サンキューな。恩に着るぜ。',
      ja_standard: 'ありがとうございます。',
      ja_slang: 'ありがとー！助かる！',
    },
    es: {
      es_pana: '¡Mil gracias, tío!',
      es_ejecutivo: 'Muchas gracias, le agradezco mucho.',
      es_socio: '¡Muchas gracias!',
    },
    zh: {
      zh_elder: '多谢您，真是有劳了。',
      zh_pro: '谢谢您，非常感谢！',
      zh_youth: '谢谢你呀，你真好！',
    },
  },
  {
    match: /\b(sorry|excuse me|apologize)\b/i,
    label: 'excuse me / sorry',
    ja: {
      ja_yakuza: 'わりいな。手間をかけた。',
      ja_standard: 'すみません、失礼いたしました。',
      ja_slang: 'ごめんごめん！',
    },
    es: {
      es_pana: '¡Perdona, colega!',
      es_ejecutivo: 'Disculpe usted las molestias.',
      es_socio: '¡Perdón, disculpa!',
    },
    zh: {
      zh_elder: '抱歉，打扰您了。',
      zh_pro: '不好意思，打扰一下。',
      zh_youth: '对不起呀！',
    },
  },
  {
    match: /\b(delicious|tasty|yummy)\b/i,
    label: 'this is delicious',
    ja: {
      ja_yakuza: 'うめえじゃねえか！',
      ja_standard: 'とても美味しいです。',
      ja_slang: 'マジでうまっ！ヤバい！',
    },
    es: {
      es_pana: '¡Esto está buenísimo, tío!',
      es_ejecutivo: 'Está verdaderamente exquisito.',
      es_socio: '¡Qué rico está esto!',
    },
    zh: {
      zh_elder: '此菜味道甚佳。',
      zh_pro: '这个味道非常好，很好吃。',
      zh_youth: '哇，超级好吃！',
    },
  },
  {
    match: /\b(water|coffee)\b/i,
    label: 'water or coffee, please',
    ja: {
      ja_yakuza: '水を一杯くれよ。',
      ja_standard: 'お水かコーヒーをお願いします。',
      ja_slang: '水かコーヒーちょうだい！',
    },
    es: {
      es_pana: 'Ponme un agua o un café, porfa.',
      es_ejecutivo: '¿Me podría traer un agua o un café, por favor?',
      es_socio: 'Un agua o un café, por favor.',
    },
    zh: {
      zh_elder: '劳驾给我一杯水或茶。',
      zh_pro: '麻烦给我一杯水或咖啡，谢谢。',
      zh_youth: '我想喝一杯水或者咖啡！',
    },
  },
  {
    match: /\b(bill|check|pay)\b/i,
    label: 'the check, please',
    ja: {
      ja_yakuza: '会計を頼むぜ。',
      ja_standard: 'お会計をお願いします。',
      ja_slang: 'お会計お願いしまーす！',
    },
    es: {
      es_pana: 'Oye, la cuenta cuando puedas, tío.',
      es_ejecutivo: '¿Nos podría traer la cuenta, por favor?',
      es_socio: '¿Me traes la cuenta, por favor?',
    },
    zh: {
      zh_elder: '小二，劳驾结账。',
      zh_pro: '你好，麻烦买单。',
      zh_youth: '老板，我们结账啦！',
    },
  },
  {
    match: /\b(nice to meet you)\b/i,
    label: 'nice to meet you',
    ja: {
      ja_yakuza: 'よう、覚えておけよ。',
      ja_standard: 'はじめまして、よろしくお願いします。',
      ja_slang: 'はじめまして！よろしくね！',
    },
    es: {
      es_pana: '¡Encantado, tío! Qué guay conocerte.',
      es_ejecutivo: 'Es un placer conocerle a usted.',
      es_socio: '¡Mucho gusto conocerte!',
    },
    zh: {
      zh_elder: '幸会幸会，请多指教。',
      zh_pro: '很高兴认识您，请多关照。',
      zh_youth: '你好呀，很高兴认识你！',
    },
  },
  {
    match: /\b(goodbye|bye|see you)\b/i,
    label: 'goodbye / see you soon',
    ja: {
      ja_yakuza: 'じゃあな、気をつけろよ。',
      ja_standard: 'さようなら、またお話ししましょう。',
      ja_slang: 'バイバイ！またねー！',
    },
    es: {
      es_pana: '¡Venga, nos vemos luego, colega!',
      es_ejecutivo: 'Hasta pronto, que tenga un excelente día.',
      es_socio: '¡Nos vemos pronto, cuídate!',
    },
    zh: {
      zh_elder: '后会有期，保重身体。',
      zh_pro: '再见，祝您今天顺利！',
      zh_youth: '拜拜啦，下次见！',
    },
  },
];

function buildEnglishHelpReply(personaId: PersonaId, question: string): string {
  const entry = PHRASEBOOK.find((e) => e.match.test(question));
  if (entry) {
    if (personaId.startsWith('ja_')) {
      const phrase = entry.ja[personaId as 'ja_yakuza' | 'ja_standard' | 'ja_slang'];
      return `<en>In this Japanese register, you can say ${entry.label} like this:</en><target>[slowly] ${phrase}</target><en>Try repeating that back to me!</en>`;
    }
    if (personaId.startsWith('es_')) {
      const phrase = entry.es[personaId as 'es_pana' | 'es_ejecutivo' | 'es_socio'];
      return `<en>In this Spanish register, you can say ${entry.label} like this:</en><target>[slowly] ${phrase}</target><en>Try saying that back to me!</en>`;
    }
    const phrase = entry.zh[personaId as 'zh_elder' | 'zh_pro' | 'zh_youth'];
    return `<en>In this Mandarin register, you can say ${entry.label} like this:</en><target>[slowly] ${phrase}</target><en>Give that a try!</en>`;
  }

  if (personaId.startsWith('ja_')) {
    return `<en>Good question! In Japanese, you can politely ask for a moment by saying this phrase:</en><target>[slowly] ちょっと待ってください。</target><en>Repeat it once, or keep talking about ${sanitizeShort(question)}.</en>`;
  }
  if (personaId.startsWith('es_')) {
    return `<en>Sure thing! In Spanish, here is a clean natural way to say "could you repeat that slowly?":</en><target>[slowly] ¿Puede repetir eso más despacio, por favor?</target><en>Try saying that back to me!</en>`;
  }
  return `<en>Great question! In Mandarin, here is a natural way to ask someone to repeat slowly:</en><target>[slowly] 请问可以再说一遍吗？</target><en>Give it a try!</en>`;
}

const PERSONA_REPLIES: Record<PersonaId, string[]> = {
  ja_yakuza: [
    '<target>[gruff] 悪くねえな、お前！その調子で次は何を言うつもりだ？</target>',
    '<target>[gruff] おう、筋が通ってるぜ。次は今日どこへ行ったか言ってみろ。</target>',
    '<target>[gruff] へえ、やるじゃねえか。腹減ったな、何食いてえんだ？</target>',
    '<target>[gruff] 悪くない度胸だ。もっと堂々としゃべってみろよ。</target>',
  ],
  ja_standard: [
    '<target>[warmly] とても自然で丁寧ですね！今日はどんなことをお話ししますか？</target>',
    '<target>[warmly] よく言えましたよ。好きな食べ物や趣味について教えていただけますか？</target>',
    '<target>[warmly] 素晴らしい発音ですね！今度、日本へ行くならどこに行ってみたいですか？</target>',
    '<target>[warmly] とても分かりやすいです。週末はどんなふうに過ごすのが好きですか？</target>',
  ],
  ja_slang: [
    '<target>[fast] マジでそれな！めっちゃ上手いじゃん、次はどこ行く？</target>',
    '<target>[fast] やば、今のめっちゃ自然だったよ！最近ハマってることある？</target>',
    '<target>[fast] うけるー！もっとノリよく話そ、週末なにしてた？</target>',
    '<target>[fast] エモい感じじゃん！次のおすすめカフェとかある？</target>',
  ],
  es_pana: [
    '<target>[briskly] ¡Qué guay, tío! Suenas genial, venga cuéntame más.</target>',
    '<target>[briskly] ¡Mola mogollón! Oye, ¿te apetece tomar algo o qué plan llevas?</target>',
    '<target>[briskly] ¡Flipo con tu ritmo, colega! Sigue así, suelta otra frase.</target>',
    '<target>[briskly] ¡De locos! ¿Qué música escuchas cuando sales por ahí?</target>',
  ],
  es_ejecutivo: [
    '<target>[professional] Excelente observación. Me parece un punto muy acertado para nuestra reunión.</target>',
    '<target>[professional] Muy bien expresado. ¿Cómo desea proceder usted con el proyecto esta semana?</target>',
    '<target>[professional] Agradezco su claridad. ¿Podría detallar brevemente su propuesta?</target>',
    '<target>[professional] Perfecto, tomamos nota. ¿Tiene usted alguna consulta sobre el presupuesto?</target>',
  ],
  es_socio: [
    '<target>[friendly] ¡Claro que sí! Oye, me encanta cómo suena eso. ¿Qué planes tienes hoy?</target>',
    '<target>[friendly] Muy bien dicho. Por cierto, ¿qué música o películas te gustan?</target>',
    '<target>[friendly] ¡Genial! Me da gusto charlar contigo. Cuéntame algo curioso de tu semana.</target>',
    '<target>[friendly] ¡Buenísimo! ¿Prefieres café o té para empezar el día?</target>',
  ],
  zh_elder: [
    '<target>[slow, low voice] 甚好，年轻人进步很快。继续说说你的想法吧。</target>',
    '<target>[slow, low voice] 言之有理。你平时喜欢喝茶，还是读书呢？</target>',
    '<target>[slow, low voice] 难得可贵，语气颇有礼貌。再讲一句听听吧。</target>',
    '<target>[slow, low voice] 心静则明，你的中文越来越稳当了。说说你的家乡吧。</target>',
  ],
  zh_pro: [
    '<target>[clear] 表达得很清楚，很有条理。我们继续下一个话题吧。</target>',
    '<target>[clear] 没问题，发音很自然。你这周的工作忙不忙？</target>',
    '<target>[clear] 很好的思路！下次会议我们可以用这个说法。再试一句吧。</target>',
    '<target>[clear] 非常棒，节奏很好。平时你怎么安排学习和休息呢？</target>',
  ],
  zh_youth: [
    '<target>[excited] 哇，太棒了啦！你说的真好玩！我们再聊一句呀！</target>',
    '<target>[excited] 真的吗？好酷哦！你最喜欢吃什么好吃的呀？</target>',
    '<target>[excited] 加油加油！你讲得超级好！下一个句子是什么呢？</target>',
    '<target>[excited] 耶！太开心啦！你今天有没有好玩的事情呀？</target>',
  ],
};

function buildInCharacterReply(personaId: PersonaId, raw: string, turnIndex = 0): string {
  const lower = raw.toLowerCase();
  if (/\b(thank you|thanks|arigato|arigatou|gracias|xiexie)\b/.test(lower) || /ありがとう|ありがと|谢谢|謝謝|多谢/.test(raw)) {
    const thanksReply: Record<PersonaId, string> = {
      ja_yakuza: '<target>[gruff] 礼なんかいいっての！ほら、次に行けよ。</target>',
      ja_standard: '<target>[warmly] どういたしまして！またいつでも聞いてくださいね。</target>',
      ja_slang: '<target>[fast] いえいえー！こちらこそサンキュー！</target>',
      es_pana: '<target>[briskly] ¡De nada, tío! Pa eso estamos.</target>',
      es_ejecutivo: '<target>[professional] Con mucho gusto. Estoy a su disposición.</target>',
      es_socio: '<target>[friendly] ¡De nada! Cuando quieras practicamos más.</target>',
      zh_elder: '<target>[slow, low voice] 不必客气，好好学习便是。</target>',
      zh_pro: '<target>[clear] 不客气，很高兴能帮到你！</target>',
      zh_youth: '<target>[excited] 不客气呀！我们继续玩吧！</target>',
    };
    return thanksReply[personaId];
  }
  const pool = PERSONA_REPLIES[personaId];
  return pool[Math.abs(turnIndex) % pool.length];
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
