import { describe, expect, it } from 'vitest';
import {
  normalizePressDirectorPlan,
  pressDirectorByline,
  pressDirectorWords,
} from './pressDirector';

describe('pressDirectorWords', () => {
  it('keeps stable indices and weights word timing by readable length', () => {
    expect(pressDirectorWords([{ start: 1, end: 3, text: 'A bb c' }])).toEqual([
      { index: 0, word: 'A', start: 1, end: 1.5 },
      { index: 1, word: 'bb', start: 1.5, end: 2.5 },
      { index: 2, word: 'c', start: 2.5, end: 3 },
    ]);
  });
});

describe('normalizePressDirectorPlan', () => {
  it('keeps bounded editorial choices and drops unsafe indices', () => {
    const plan = normalizePressDirectorPlan({
      rationale: '  Open on the proof.  Then land the payoff. ',
      pace: 'tight',
      hookWord: 0,
      payoffWord: 3,
      cutWords: [2, 0, 2, 99],
      punchWords: [-1, 1, 1],
      freezeWords: [3],
      transitions: [
        { wordIndex: 2, type: 'whip' },
        { wordIndex: 2, type: 'glitch' },
        { wordIndex: 99, type: 'zoom' },
        { wordIndex: 1, type: 'explode' },
      ],
      captionGroups: [[0, 1], [2, 3]],
      sfx: [
        { wordIndex: 2, asset: 'whoosh' },
        { wordIndex: 2, asset: 'pop' },
        { wordIndex: 99, asset: 'chime' },
      ],
      opening: 'cold-open',
      ending: 'brand',
    }, 4);

    expect(plan).toEqual({
      version: 1,
      rationale: 'Open on the proof. Then land the payoff.',
      pace: 'tight',
      hookWord: 0,
      payoffWord: 3,
      cutWords: [0, 2],
      punchWords: [1],
      freezeWords: [3],
      transitions: [{ wordIndex: 2, type: 'whip' }],
      captionGroups: [[0, 1], [2, 3]],
      sfx: [{ wordIndex: 2, asset: 'whoosh' }],
      opening: 'cold-open',
      ending: 'brand',
    });
  });

  it.each([
    [[[0, 1], [3, 3]]],
    [[[1, 2], [3, 3]]],
    [[[0, 2], [1, 3]]],
    [[[0, 0], [1, 3]]],
    [[[0, 3], [4, 5]]],
  ])('rejects caption groups that do not cover every word exactly once: %j', (captionGroups) => {
    const plan = normalizePressDirectorPlan({ captionGroups }, 4);
    expect(plan?.captionGroups).toEqual([]);
  });

  it('refuses a plan with no usable word clock', () => {
    expect(normalizePressDirectorPlan({ captionGroups: [[0, 1]] }, 0)).toBeNull();
    expect(normalizePressDirectorPlan(null, 4)).toBeNull();
  });
});

describe('pressDirectorByline', () => {
  it('distinguishes local, fallback and real engine direction', () => {
    expect(pressDirectorByline()).toBe('Local edit direction');
    expect(pressDirectorByline({
      status: 'fallback', modelUsed: 'local', rationale: '', plan: null, createdAt: 'now',
    })).toBe('AI director unavailable · local edit direction used');
    expect(pressDirectorByline({
      status: 'engine', modelUsed: 'test-model', rationale: '', plan: {} as never, createdAt: 'now',
    })).toBe('AI-directed · test-model');
  });
});
