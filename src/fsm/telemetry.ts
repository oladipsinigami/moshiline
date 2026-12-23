import type { PersonaDefinition } from '../config/personas.js';

export interface ScriptComplianceResult {
  compliant: boolean;
  scriptRatio: number;
  checkedChars: number;
  expectedScript: 'japanese' | 'chinese' | 'spanish';
}

/**
 * Lightweight anti-drift telemetry verifying <target> output script matches
 * the active persona's language family (ignores bracketed audio tags and punctuation).
 */
export function checkScriptCompliance(
  persona: Pick<PersonaDefinition, 'languageFamily'>,
  targetText: string,
): ScriptComplianceResult {
  const cleaned = targetText
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[\s\p{P}\p{S}\d]/gu, '');

  const expectedScript =
    persona.languageFamily === 'ja'
      ? 'japanese'
      : persona.languageFamily === 'zh'
        ? 'chinese'
        : 'spanish';

  if (cleaned.length === 0) {
    return { compliant: true, scriptRatio: 1, checkedChars: 0, expectedScript };
  }

  let matched = 0;
  for (const ch of cleaned) {
    if (persona.languageFamily === 'ja') {
      // Hiragana, Katakana, CJK Unified Ideographs, Japanese iteration mark / prolonged sound
      if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff々ー]/.test(ch)) matched++;
    } else if (persona.languageFamily === 'zh') {
      // CJK Unified Ideographs
      if (/[\u3400-\u4dbf\u4e00-\u9fff]/.test(ch)) matched++;
    } else {
      // Latin letters including Spanish diacritics
      if (/[a-zA-ZñÑáéíóúüÁÉÍÓÚÜ]/.test(ch)) matched++;
    }
  }

  const ratio = Number((matched / cleaned.length).toFixed(2));
  const compliant = persona.languageFamily === 'es' ? ratio >= 0.85 : ratio >= 0.5;
  return {
    compliant,
    scriptRatio: ratio,
    checkedChars: cleaned.length,
    expectedScript,
  };
}
