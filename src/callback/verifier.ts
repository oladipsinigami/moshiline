import type { LLMProvider, VerifiedGrammarAnswer } from '../llm/types.js';
import { GRAMMAR_KB, type GrammarKbEntry } from './grammarKb.js';

export function searchGrammarKb(language: string, query: string): GrammarKbEntry[] {
  const lowerQuery = query.toLowerCase();
  const normalizedLang = language.toLowerCase();

  const scored = GRAMMAR_KB.map((entry) => {
    let score = 0;
    const langMatch =
      normalizedLang === 'general' ||
      entry.language.toLowerCase().includes(normalizedLang) ||
      (normalizedLang.includes('zh') && entry.language === 'Mandarin Chinese') ||
      (normalizedLang.includes('mandarin') && entry.language === 'Mandarin Chinese') ||
      (normalizedLang.includes('chinese') && entry.language === 'Mandarin Chinese') ||
      (normalizedLang.includes('ja') && entry.language === 'Japanese') ||
      (normalizedLang.includes('es') && entry.language === 'Spanish');

    if (langMatch) score += 2;

    for (const kw of entry.keywords) {
      if (lowerQuery.includes(kw.toLowerCase())) {
        score += 3;
      }
    }

    if (lowerQuery.includes(entry.title.toLowerCase())) {
      score += 5;
    }

    return { entry, score };
  })
    .filter((item) => item.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  return scored.map((s) => s.entry);
}

export async function verifyGrammarQuestion(
  llm: LLMProvider,
  params: {
    question: string;
    language: string;
    coachingLanguage?: string;
    topic: string;
    callerUtterance: string;
  },
): Promise<VerifiedGrammarAnswer> {
  const refs = searchGrammarKb(params.language, `${params.topic} ${params.question} ${params.callerUtterance}`);
  return llm.verifyGrammarRule({
    question: params.question,
    language: params.language,
    coachingLanguage: params.coachingLanguage,
    topic: params.topic,
    callerUtterance: params.callerUtterance,
    kbReferences: refs.map((r) => ({
      id: r.id,
      title: r.title,
      rule: r.rule,
      examples: r.examples,
    })),
  });
}
