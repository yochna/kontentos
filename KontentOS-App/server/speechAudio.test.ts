import { describe, expect, it } from 'vitest';
import { alignToSpeech, speechFromSilences, srtTime, timingsLookReal } from './speechAudio.js';

const sec = (t: string) => { const [h, m, rest] = t.split(':'); const [s, ms] = rest.split(','); return +h * 3600 + +m * 60 + +s + +ms / 1000; };

describe('speech audio', () => {
  it('finds the talking parts between pauses', () => {
    expect(speechFromSilences([{ start: 2, end: 3 }, { start: 5, end: 5.1 }], 8)).toEqual([
      { start: 0, end: 2 }, { start: 3, end: 5 }, { start: 5.1, end: 8 },
    ]);
  });

  it('places untimed words on the speech, never in a pause, never straddling one', () => {
    const speech = [{ start: 1, end: 4 }, { start: 6, end: 9 }];
    const cues = alignToSpeech('one two three four five six seven eight nine ten eleven twelve', speech);
    for (const c of cues) {
      const s = sec(c.start);
      const e = sec(c.end);
      const inside = speech.some((r) => s >= r.start - 1e-3 && e <= r.end + 1e-3);
      expect(inside, `${c.text} ${c.start}-${c.end}`).toBe(true);
    }
    expect(sec(cues[0].start)).toBeCloseTo(1);
    expect(sec(cues[cues.length - 1].end)).toBeCloseTo(9, 1);
  });

  it('accepts real-looking timings and rejects invented ones', () => {
    const good = [{ start: srtTime(0.2), end: srtTime(2) }, { start: srtTime(2.1), end: srtTime(9.5) }];
    expect(timingsLookReal(good, 10)).toBe(true);
    expect(timingsLookReal([{ start: srtTime(0), end: srtTime(1) }, { start: srtTime(1), end: srtTime(2) }], 30)).toBe(false);
    expect(timingsLookReal([{ start: srtTime(0), end: srtTime(40) }], 10)).toBe(false);
    expect(timingsLookReal([{ start: srtTime(5), end: srtTime(6) }, { start: srtTime(1), end: srtTime(9) }], 10)).toBe(false);
  });
});
