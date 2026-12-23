import type { TtsProvider } from '../config/personas.js';
import { isV3OrV4ElevenLabsModel } from '../config/personas.js';

export const ALLOWLISTED_AUDIO_TAGS = new Set<string>([
  'slowly',
  'fast',
  'briskly',
  'gruff',
  'stern',
  'warmly',
  'excited',
  'cheerful',
  'slow, low voice',
  'sighs',
  'laughs',
  'whispering',
  'casual',
  'friendly',
  'professional',
  'clear',
]);

export interface SanitizeOptions {
  ttsProvider: TtsProvider;
  elevenLabsModel?: string;
}

/**
 * Provider-aware TTS sanitizer.
 * - Preserves allowlisted ElevenLabs v3/v4 audio tags ONLY when activeTtsProvider === 'ElevenLabs'
 *   and model is v3/v4.
 * - Strips [neutral] always (Twilio warns v4 can speak it aloud or drop pitch).
 * - Strips ALL [...] tags when activeTtsProvider is Google or Amazon so fallback TTS never says "bracket gruff bracket".
 * - Strips SSML XML tags and markdown tokens while PRESERVING surrounding whitespace for streaming tokens.
 */
export function sanitizeForTts(text: string, opts: SanitizeOptions): string {
  if (!text) return '';

  const allowAudioTags =
    opts.ttsProvider === 'ElevenLabs' &&
    isV3OrV4ElevenLabsModel(opts.elevenLabsModel ?? 'v4');

  let out = text;

  // Strip SSML / stray XML tags (do not remove normal punctuation).
  out = out.replace(/<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:\s+[^<>]*)?\/?>/g, '');

  // Strip markdown emphasis / code markers while preserving spaces.
  out = out.replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, ''));
  out = out.replace(/[*_`~]+/g, '');
  // Strip heading hashes at start of line or after newline
  out = out.replace(/(^|\n)\s*#{1,6}\s+/g, '$1');
  // Convert markdown list bullets at start of line into clean pause
  out = out.replace(/(^|\n)\s*[-•]\s+/g, '$1');

  // Strip emojis / pictographs that sound awkward or break synthesis
  out = out.replace(/\p{Extended_Pictographic}/gu, '');

  // Handle bracketed tags [...]
  out = out.replace(/\[([^\[\]]*)\]/g, (full, rawInner: string) => {
    const inner = rawInner.trim().toLowerCase();
    if (inner === 'neutral' || inner === '') return '';
    if (allowAudioTags && ALLOWLISTED_AUDIO_TAGS.has(inner)) {
      return `[${inner}]`;
    }
    return '';
  });

  // Collapse only excessive multi-space runs created by stripped tags, NEVER trimming single leading/trailing spaces
  out = out.replace(/ {2,}/g, ' ');

  return out;
}
