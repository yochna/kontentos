import { describe, expect, it } from 'vitest';
import { findFillers, findRetakes, findStutters, planCleanup, snapToPause, wordsOutsideCuts, type CleanWord } from './reelCleanup.js';
import { keepRanges } from './reelComposer.js';
import { describeEdit, wholeTakeSpan } from './routes/press.js';
import { parseInstruction } from './reelTweaks.js';

/** One word every 0.4s. */
const take = (text: string, from = 0): CleanWord[] =>
  text.split(/\s+/).map((word, i) => ({ word, start: from + i * 0.4, end: from + i * 0.4 + 0.32 }));

describe('reel clean-up', () => {
  it('cuts an abandoned sentence that is said again', () => {
    const words = take('So today I want to so today I want to show you my setup');
    const cuts = findRetakes(words);
    expect(cuts).toEqual([{ start: 0, end: words[5].start }]);
  });

  it('keeps a phrase that legitimately comes back much later', () => {
    const words = take('I do not know why but honestly after a long week of shooting and editing and posting every single day I do not know');
    expect(findRetakes(words)).toEqual([]);
  });

  it('finds fillers and stutters but leaves deliberate doubling', () => {
    const words = take('um I I think this is really really good uh yes');
    expect(findFillers(words).length).toBe(2);
    expect(findStutters(words)).toEqual([{ start: words[1].start, end: words[2].start }]);
  });

  it('snaps cut edges onto a nearby pause', () => {
    expect(snapToPause(1.0, [{ start: 1.2, end: 1.5 }])).toBeCloseTo(1.35);
    expect(snapToPause(1.0, [{ start: 2, end: 2.5 }])).toBe(1.0);
  });

  it('plans one merged set of cuts and counts what it removed', () => {
    const words = take('so today I want to so today I want to show you um my my setup');
    const plan = planCleanup(words, [], 20);
    expect(plan.retakes).toBe(1);
    expect(plan.fillers).toBe(1);
    expect(plan.stutters).toBe(1);
    const kept = wordsOutsideCuts(words, plan.cuts).map((w) => w.word).join(' ');
    expect(kept).toBe('so today I want to show you my setup');
  });

  it('refuses a clean-up that would remove most of the take', () => {
    const words = take('um uh um uh um uh hello');
    expect(planCleanup(words, [], 3).cuts).toEqual([]);
  });

  it('removes clean-up cuts from the kept timeline', () => {
    const keep = keepRanges(10, [], 0, [{ start: 2, end: 3 }]);
    expect(keep).toEqual([{ start: 0, end: 2 }, { start: 3, end: 10 }]);
  });
});

describe('whole-take span', () => {
  const cues = [{ start: '00:00:01,000', end: '00:00:04,000' }, { start: '00:00:04,000', end: '00:00:40,000' }];
  it('covers everything said by default', () => {
    expect(wholeTakeSpan(cues, 45, undefined)).toEqual({ start: 0.85, end: 40.4 });
  });
  it('steps aside for the best moment when asked or when the take is long', () => {
    expect(wholeTakeSpan(cues, 45, 'best')).toBeNull();
    expect(wholeTakeSpan([{ start: 0, end: 400 }], 400, 'full')).toBeNull();
  });
  it('reports the edit in plain words', () => {
    expect(describeEdit({ pauses: 4, fillers: 1, stutters: 0, retakes: 2, reframed: true })).toEqual([
      '2 retakes cut', '1 filler word cut', '4 pauses cut', 'Reframed on speaker',
    ]);
  });
});

describe('clean-up in AI edits', () => {
  it('understands keeping or cutting the ums', () => {
    expect(parseInstruction('keep the ums').cleanup).toBe(false);
    expect(parseInstruction('remove the retakes').cleanup).toBe(true);
  });
});
