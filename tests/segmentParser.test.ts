import { describe, expect, it } from 'vitest';
import { SegmentStreamParser } from '../src/llm/segmentParser.js';

describe('SegmentStreamParser', () => {
  it('splits ordered <en>, <target>, <en>, and <correction/> across arbitrary chunk boundaries', () => {
    const input =
      '<en>Hold on—that does not make sense.</en>' +
      '<target>[slowly] 私は学生です。</target>' +
      '<en>Try repeating that!</en>' +
      '<correction heard="Watashi wa no desu desu" corrected="私は学生です" rule="Single desu at the end"/>';

    const parser = new SegmentStreamParser('target');
    const events = [];
    // Feed in tiny 3-char chunks to stress every tag boundary
    for (let i = 0; i < input.length; i += 3) {
      events.push(...parser.push(input.slice(i, i + 3)));
    }
    events.push(...parser.flush());

    const segments: Array<{ lang: string; text: string }> = [];
    let current: { lang: string; text: string } | null = null;
    const corrections = [];

    for (const ev of events) {
      if (ev.type === 'segment_start') {
        current = { lang: ev.lang, text: '' };
      } else if (ev.type === 'token' && current) {
        current.text += ev.text;
      } else if (ev.type === 'segment_end' && current) {
        segments.push(current);
        current = null;
      } else if (ev.type === 'correction') {
        corrections.push(ev);
      }
    }

    expect(segments).toEqual([
      { lang: 'en-US', text: 'Hold on—that does not make sense.' },
      { lang: 'target', text: '[slowly] 私は学生です。' },
      { lang: 'en-US', text: 'Try repeating that!' },
    ]);
    expect(corrections).toEqual([
      {
        type: 'correction',
        heard: 'Watashi wa no desu desu',
        corrected: '私は学生です',
        rule: 'Single desu at the end',
      },
    ]);

    // Ensure zero markup leaks
    const allSpoken = segments.map((s) => s.text).join(' ');
    expect(allSpoken).not.toMatch(/<\/?(en|target|correction)/);
  });

  it('falls back to defaultLang when model emits untagged prose', () => {
    const parser = new SegmentStreamParser('en-US');
    const events = [...parser.push('Hello, welcome to '), ...parser.push('MoshiLine!'), ...parser.flush()];
    const text = events
      .filter((e): e is Extract<typeof e, { type: 'token' }> => e.type === 'token')
      .map((e) => e.text)
      .join('');
    expect(text).toBe('Hello, welcome to MoshiLine!');
    expect(events[0]).toEqual({ type: 'segment_start', lang: 'en-US' });
  });

  it('treats literal < comparison as plain text without losing content', () => {
    const parser = new SegmentStreamParser('en-US');
    const events = [...parser.push('Use 1 < 2 seconds pause.'), ...parser.flush()];
    const text = events
      .filter((e): e is Extract<typeof e, { type: 'token' }> => e.type === 'token')
      .map((e) => e.text)
      .join('');
    expect(text).toBe('Use 1 < 2 seconds pause.');
  });
});
