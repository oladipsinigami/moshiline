import type { PersonaDefinition, PersonaId } from '../config/personas.js';
import { getPersonaByDtmf } from '../config/personas.js';

export type DtmfAction =
  | { kind: 'switch_persona'; personaId: PersonaId }
  | { kind: 'lobby' }
  | { kind: 'english_question_turn' }
  | { kind: 'repeat_slower' }
  | { kind: 'unknown'; digit: string };

/**
 * 1-key 3x3 phone keypad matrix — zero multi-digit timeout ambiguity, works even when STT is in JA/ES/ZH:
 *   [1] JA Yakuza     [2] JA Standard    [3] JA Slang
 *   [4] ES El Pana    [5] ES Ejecutivo   [6] ES El Socio
 *   [7] ZH Elder      [8] ZH Young Pro   [9] ZH Youth
 *   [*] Lobby / Menu  [0] Ask in English [#] Repeat Slower
 */
export function parseDtmfDigit(
  digit: string,
  personas: Record<PersonaId, PersonaDefinition>,
): DtmfAction {
  const cleaned = digit.trim();
  if (cleaned === '*') return { kind: 'lobby' };
  if (cleaned === '0') return { kind: 'english_question_turn' };
  if (cleaned === '#') return { kind: 'repeat_slower' };

  const match = getPersonaByDtmf(personas, cleaned);
  if (match) {
    return { kind: 'switch_persona', personaId: match.id };
  }

  return { kind: 'unknown', digit: cleaned };
}
