export interface GrammarKbEntry {
  id: string;
  language: 'Japanese' | 'Spanish' | 'Mandarin Chinese';
  title: string;
  keywords: string[];
  rule: string;
  examples: string[];
}

export const GRAMMAR_KB: GrammarKbEntry[] = [
  {
    id: 'ja-wa-vs-ga',
    language: 'Japanese',
    title: 'は (wa) vs が (ga) Topic and Subject Particles',
    keywords: ['wa', 'ga', 'は', 'が', 'topic', 'subject', 'difference between'],
    rule: 'は marks the known topic you are talking about and highlights what comes after it, while が marks the specific subject providing new or contrastive information before it. In questions, always use が with question words like だれが or なにが.',
    examples: ['私は学生です。', '私が学生です。'],
  },
  {
    id: 'ja-desu-copula',
    language: 'Japanese',
    title: 'Single Copula です (desu) and Particle の (no)',
    keywords: ['desu', 'no', 'です', 'の', 'watashi wa no desu desu', 'respect', 'polite'],
    rule: 'Use の only to connect two nouns for possession or modification, never right before です without a noun. Place です once at the end of a polite sentence to show respect—never repeat it.',
    examples: ['私は学生です。', '私の本です。'],
  },
  {
    id: 'ja-register-yakuza-keigo',
    language: 'Japanese',
    title: 'Japanese Register: Yakuza Plain Form vs Polite です/ます',
    keywords: ['yakuza', 'omae', 'kisama', 'keigo', 'register', 'rough', 'polite', 'slang'],
    rule: 'Polite です/ます shows social distance and respect to strangers or elders. Rough masculine speech drops です/ます for plain forms like だ, だろ, or ぜ and uses blunt pronouns like お前 or 貴様—save those strictly for fictional roleplay, never real-life strangers.',
    examples: ['俺はわかったぜ。', '私はわかりました。'],
  },
  {
    id: 'ja-pitch-accent',
    language: 'Japanese',
    title: 'Japanese Pitch Accent (高低アクセント)',
    keywords: ['pitch', 'accent', 'hashi', 'ame', 'intonation'],
    rule: 'Japanese uses high-low pitch per mora rather than English stress. Classic minimal pairs include あめ (rain, high-low) versus あめ (candy, low-high), and はし (chopsticks, high-low) versus はし (bridge, low-high).',
    examples: ['雨が降っています。', '飴を食べます。'],
  },
  {
    id: 'es-ser-vs-estar',
    language: 'Spanish',
    title: 'ser vs estar (Inherent Identity vs State/Location)',
    keywords: ['ser', 'estar', 'state', 'identity', 'location'],
    rule: 'Use ser for lasting identity, origin, time, and inherent traits. Use estar for temporary states, emotions, ongoing actions, and physical location of people or objects—while event locations still use ser.',
    examples: ['Ella es doctora y la reunión es en Madrid.', 'Estoy cansado porque estoy en la oficina.'],
  },
  {
    id: 'es-por-vs-para',
    language: 'Spanish',
    title: 'por vs para (Cause/Exchange vs Destination/Goal)',
    keywords: ['por', 'para', 'reason', 'purpose', 'deadline'],
    rule: 'Use por for cause, duration, exchange, or means of travel. Use para for goals, recipients, deadlines, and final destinations.',
    examples: ['Gracias por llamarme hoy.', 'Este informe es para el director mañana.'],
  },
  {
    id: 'es-tu-vs-usted',
    language: 'Spanish',
    title: 'Spanish Register: Informal tú vs Formal usted',
    keywords: ['tu', 'tú', 'usted', 'formal', 'business', 'respect', 'ejecutivo'],
    rule: 'Use tú with peers, friends, and street banter; use usted with executives, elders, or formal clients, conjugating verbs in the third-person singular.',
    examples: ['¿Cómo está usted hoy?', '¿Qué tal estás, tío?'],
  },
  {
    id: 'es-subjunctive-aunque',
    language: 'Spanish',
    title: 'Spanish Subjunctive with aunque',
    keywords: ['subjunctive', 'aunque', 'mood', 'trigger', 'hypothetical'],
    rule: 'With aunque, use the indicative when stating a known fact ("even though it IS raining") and the subjunctive when expressing a hypothetical or uncertain situation ("even if it rains tomorrow").',
    examples: ['Aunque llueve ahora, salimos.', 'Aunque llueva mañana, iremos a la reunión.'],
  },
  {
    id: 'zh-le-particles',
    language: 'Mandarin Chinese',
    title: 'Mandarin Aspect 了 vs Sentence-Final 了',
    keywords: ['了', 'le', 'aspect', 'completed', 'change of state'],
    rule: 'Verb-suffix 了 shows a completed action relative to a timeframe, while sentence-final 了 signals a new situation or change of state. Using both together highlights that something has happened so far and may continue.',
    examples: ['我昨天买了两本书。', '下雨了，我们进去吧。'],
  },
  {
    id: 'zh-third-tone-sandhi',
    language: 'Mandarin Chinese',
    title: 'Mandarin Third-Tone Sandhi (变调)',
    keywords: ['tone', 'sandhi', 'third', 'ni hao', 'nihao', 'pronunciation'],
    rule: 'When two third-tone syllables appear back to back, the first shifts up to sound like a second tone in speech while keeping its written third-tone mark—for example 你好 sounds like ní hǎo.',
    examples: ['你好。', '我也很好。'],
  },
  {
    id: 'zh-nin-vs-ni',
    language: 'Mandarin Chinese',
    title: 'Mandarin Polite Pronoun 您 (nín) vs 你 (nǐ)',
    keywords: ['nin', 'ni', '您', '你', 'elder', 'respect', 'polite'],
    rule: 'Use 您 when speaking to elders, teachers, clients, or anyone you wish to honor formally; use 你 with peers, friends, and younger speakers.',
    examples: ['您好，请问您贵姓？', '你好，我们走吧！'],
  },
  {
    id: 'zh-ba-construction',
    language: 'Mandarin Chinese',
    title: 'Mandarin 把 (bǎ) Disposal Construction',
    keywords: ['把', 'ba', 'disposal', 'object', 'order'],
    rule: 'The 把 structure moves a specific known object before the verb to emphasize how it gets handled or changed. Always include a result or direction after the verb—never leave the verb bare.',
    examples: ['请把门关上。', '我把作业做完了。'],
  },
];
