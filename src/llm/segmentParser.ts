export type SegmentLang = 'en-US' | 'target';

export type SegmentEvent =
  | { type: 'segment_start'; lang: SegmentLang }
  | { type: 'token'; lang: SegmentLang; text: string }
  | { type: 'segment_end'; lang: SegmentLang }
  | { type: 'correction'; heard: string; corrected: string; rule: string };

const OPEN_EN = '<en>';
const CLOSE_EN = '</en>';
const OPEN_COACH = '<coach>';
const CLOSE_COACH = '</coach>';
const OPEN_TARGET = '<target>';
const CLOSE_TARGET = '</target>';
const CORRECTION_PREFIX = '<correction';

const KNOWN_OPENERS = [
  OPEN_EN,
  CLOSE_EN,
  OPEN_COACH,
  CLOSE_COACH,
  OPEN_TARGET,
  CLOSE_TARGET,
  CORRECTION_PREFIX,
];

/**
 * Streaming parser for ordered bilingual LLM output:
 *   <en>Explanation...</en><target>正しい日本語です。</target><en>Try it!</en>
 *   <correction heard="..." corrected="..." rule="..."/>
 *
 * Guarantees:
 * - Handles tags split across arbitrary token boundaries.
 * - Never leaks <en>, </en>, <target>, </target>, or <correction .../> into spoken tokens.
 * - Falls back cleanly to defaultLang when a model emits plain untagged prose.
 */
export class SegmentStreamParser {
  private buffer = '';
  private currentTag: SegmentLang | null = null;
  private segmentOpen = false;
  private currentSegmentLang: SegmentLang | null = null;
  private sawAnyTag = false;
  private defaultLang: SegmentLang;

  constructor(defaultLang: SegmentLang = 'target') {
    this.defaultLang = defaultLang;
  }

  push(chunk: string): SegmentEvent[] {
    if (!chunk) return [];
    this.buffer += chunk;
    return this.drain(false);
  }

  flush(): SegmentEvent[] {
    const events = this.drain(true);
    if (this.buffer.length > 0) {
      // Any leftover text at EOF that was not a valid complete tag
      if (this.buffer.trim().length > 0 && !this.buffer.startsWith('<correction')) {
        this.emitText(events, this.currentTag ?? this.defaultLang, this.buffer);
      }
      this.buffer = '';
    }
    this.closeCurrentSegment(events);
    return events;
  }

  private emitText(events: SegmentEvent[], lang: SegmentLang, text: string): void {
    if (!text) return;
    // Skip pure whitespace before a segment actually begins speaking
    if (!this.segmentOpen && text.trim().length === 0) return;

    if (!this.segmentOpen || this.currentSegmentLang !== lang) {
      this.closeCurrentSegment(events);
      events.push({ type: 'segment_start', lang });
      this.segmentOpen = true;
      this.currentSegmentLang = lang;
    }
    events.push({ type: 'token', lang, text });
  }

  private closeCurrentSegment(events: SegmentEvent[]): void {
    if (this.segmentOpen && this.currentSegmentLang) {
      events.push({ type: 'segment_end', lang: this.currentSegmentLang });
      this.segmentOpen = false;
      this.currentSegmentLang = null;
    }
  }

  private drain(eof: boolean): SegmentEvent[] {
    const events: SegmentEvent[] = [];

    while (this.buffer.length > 0) {
      const ltIdx = this.buffer.indexOf('<');

      if (ltIdx === -1) {
        this.emitText(events, this.currentTag ?? this.defaultLang, this.buffer);
        this.buffer = '';
        break;
      }

      if (ltIdx > 0) {
        const prefix = this.buffer.slice(0, ltIdx);
        this.emitText(events, this.currentTag ?? this.defaultLang, prefix);
        this.buffer = this.buffer.slice(ltIdx);
      }

      // Now buffer starts with '<'
      const lowerHead = this.buffer.slice(0, 12).toLowerCase();
      if (lowerHead.startsWith(OPEN_EN)) {
        this.sawAnyTag = true;
        this.closeCurrentSegment(events);
        this.currentTag = 'en-US';
        this.buffer = this.buffer.slice(OPEN_EN.length);
        continue;
      }

      if (lowerHead.startsWith(CLOSE_EN)) {
        this.sawAnyTag = true;
        this.closeCurrentSegment(events);
        this.currentTag = null;
        this.buffer = this.buffer.slice(CLOSE_EN.length);
        continue;
      }

      if (lowerHead.startsWith(OPEN_COACH)) {
        this.sawAnyTag = true;
        this.closeCurrentSegment(events);
        this.currentTag = 'en-US';
        this.buffer = this.buffer.slice(OPEN_COACH.length);
        continue;
      }

      if (lowerHead.startsWith(CLOSE_COACH)) {
        this.sawAnyTag = true;
        this.closeCurrentSegment(events);
        this.currentTag = null;
        this.buffer = this.buffer.slice(CLOSE_COACH.length);
        continue;
      }

      if (lowerHead.startsWith(OPEN_TARGET)) {
        this.sawAnyTag = true;
        this.closeCurrentSegment(events);
        this.currentTag = 'target';
        this.buffer = this.buffer.slice(OPEN_TARGET.length);
        continue;
      }

      if (lowerHead.startsWith(CLOSE_TARGET)) {
        this.sawAnyTag = true;
        this.closeCurrentSegment(events);
        this.currentTag = null;
        this.buffer = this.buffer.slice(CLOSE_TARGET.length);
        continue;
      }

      if (lowerHead.startsWith(CORRECTION_PREFIX)) {
        const closeSelfIdx = this.buffer.indexOf('/>');
        const closeGtIdx = this.buffer.indexOf('>');
        const endIdx =
          closeSelfIdx !== -1 && (closeGtIdx === -1 || closeSelfIdx < closeGtIdx)
            ? closeSelfIdx + 2
            : closeGtIdx !== -1
              ? closeGtIdx + 1
              : -1;

        if (endIdx === -1) {
          if (eof) {
            // Unterminated correction tag at EOF — drop silently so it is never spoken
            this.buffer = '';
          }
          break;
        }

        this.sawAnyTag = true;
        const fullTag = this.buffer.slice(0, endIdx);
        this.buffer = this.buffer.slice(endIdx);
        const parsed = parseCorrectionTag(fullTag);
        if (parsed) {
          events.push(parsed);
        }
        continue;
      }

      // Check if buffer could be a partial prefix of a known tag
      if (!eof && isPotentialTagPrefix(this.buffer)) {
        break;
      }

      // Not a recognized tag prefix — treat the '<' as literal text and keep moving
      this.emitText(events, this.currentTag ?? this.defaultLang, '<');
      this.buffer = this.buffer.slice(1);
    }

    // Silence unused warning helper check — exposed via getter if needed
    void this.sawAnyTag;
    return events;
  }

  hasSeenStructuredTags(): boolean {
    return this.sawAnyTag;
  }
}

function isPotentialTagPrefix(buf: string): boolean {
  const lower = buf.toLowerCase();
  for (const tag of KNOWN_OPENERS) {
    if (tag.startsWith(lower)) {
      return true;
    }
  }
  return false;
}

function parseCorrectionTag(tag: string): SegmentEvent | null {
  const heard = extractAttr(tag, 'heard');
  const corrected = extractAttr(tag, 'corrected');
  const rule = extractAttr(tag, 'rule');
  if (!heard && !corrected && !rule) return null;
  return {
    type: 'correction',
    heard: heard ?? '',
    corrected: corrected ?? '',
    rule: rule ?? '',
  };
}

function extractAttr(tag: string, name: string): string | null {
  const regex = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i');
  const match = regex.exec(tag);
  if (match) return decodeEntities(match[1]);
  const singleRegex = new RegExp(`${name}\\s*=\\s*'([^']*)'`, 'i');
  const singleMatch = singleRegex.exec(tag);
  return singleMatch ? decodeEntities(singleMatch[1]) : null;
}

function decodeEntities(val: string): string {
  return val
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
