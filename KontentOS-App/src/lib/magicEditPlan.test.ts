import { describe, expect, it } from 'vitest';
import type { TimedCue } from './captionFiles';
import { buildMagicEditPlan } from './magicEditPlan';
import { PRESS_STYLES } from './press';

const cues: TimedCue[] = Array.from({ length: 12 }, (_, index) => ({
  start: index * 2,
  end: (index + 1) * 2,
  text: `Phrase ${index + 1}`,
}));

describe('buildMagicEditPlan', () => {
  it('covers the selected source once, contiguously and at the exact declared duration', () => {
    for (const style of PRESS_STYLES) {
      const plan = buildMagicEditPlan({
        sourceStart: 2,
        duration: 24,
        cues,
        detectedBoundaries: [8, 16],
        recipe: style.edit,
      });
      expect(plan.shots[0].start).toBe(0);
      expect(plan.shots.at(-1)?.end).toBe(24);
      expect(plan.shots[0].sourceStart).toBe(2);
      expect(plan.shots.at(-1)!.sourceStart + plan.shots.at(-1)!.duration).toBe(26);
      expect(plan.shots.reduce((sum, shot) => sum + shot.duration, 0)).toBeCloseTo(24, 2);
      expect(plan.shots.every((shot) => shot.duration > 0)).toBe(true);
      plan.shots.slice(1).forEach((shot, index) => {
        expect(shot.start).toBe(plan.shots[index].end);
        expect(shot.sourceStart).toBeCloseTo(
          plan.shots[index].sourceStart + plan.shots[index].duration,
          2
        );
      });
    }
  });

  it('honours real detected cuts as shot boundaries', () => {
    const plan = buildMagicEditPlan({
      sourceStart: 0,
      duration: 24,
      cues,
      detectedBoundaries: [8, 16],
      recipe: PRESS_STYLES[1].edit,
    });
    expect(plan.shots.some((shot) => shot.start === 8 && shot.detectedBoundary)).toBe(true);
    expect(plan.shots.some((shot) => shot.start === 16 && shot.detectedBoundary)).toBe(true);
    expect(plan.detectedShotCount).toBe(3);
  });

  it('gives fast and observational styles visibly different pacing and framing', () => {
    const plans = PRESS_STYLES.map((style) => buildMagicEditPlan({
      sourceStart: 0,
      duration: 24,
      cues,
      detectedBoundaries: [8, 16],
      recipe: style.edit,
    }));
    expect(plans[1].shotCount).toBeGreaterThan(plans[4].shotCount);
    expect(new Set(plans.map((plan) => plan.shots[0].framing)).size).toBeGreaterThanOrEqual(5);
    expect(plans[1].shots.some((shot) => shot.transition === 'flash')).toBe(true);
    expect(plans[1].shots[1].zoomStart).toBeGreaterThan(plans[0].shots[1].zoomStart);
    expect(plans[1].shots[1].panAmount).toBeGreaterThan(plans[0].shots[1].panAmount);
    expect(plans[3].shots.some((shot) => shot.transition === 'dip')).toBe(true);
    expect(plans[0].shots.some((shot) => shot.transition === 'zoom')).toBe(true);
    expect(plans[0].shots[0].transition).toBe('cut');
  });

  it('creates honest reframe cuts when the source is one static shot', () => {
    const plan = buildMagicEditPlan({
      sourceStart: 3,
      duration: 12,
      cues: [],
      detectedBoundaries: [],
      recipe: PRESS_STYLES[1].edit,
    });
    expect(plan.detectedShotCount).toBe(1);
    expect(plan.shotCount).toBeGreaterThan(1);
    expect(plan.shots.every((shot) => shot.sourceStart >= 3)).toBe(true);
    expect(plan.shots.every((shot) => shot.zoomEnd > shot.zoomStart)).toBe(true);
    expect(plan.shots.some((shot) => shot.pan === 1)).toBe(true);
    expect(plan.shots.some((shot) => shot.pan === -1)).toBe(true);
  });

  it('uses measured audio peaks as cut candidates when the recipe is beat-led', () => {
    const plan = buildMagicEditPlan({
      sourceStart: 0,
      duration: 24,
      cues: [],
      detectedBoundaries: [],
      audioPeaks: [8],
      recipe: { ...PRESS_STYLES[0].edit, minShotSeconds: 0.5, maxShotSeconds: 10, beatSync: 1 },
    });
    expect(plan.audioPeakCount).toBe(1);
    expect(plan.shots.some((shot) => shot.start === 8)).toBe(true);
  });

  it('maps director choices onto exact word times without moving the source clock', () => {
    const director = {
      version: 1 as const,
      rationale: 'Proof, rhythm, payoff.',
      pace: 'balanced' as const,
      hookWord: 0,
      payoffWord: 11,
      cutWords: [4, 8],
      punchWords: [7],
      freezeWords: [10],
      transitions: [
        { wordIndex: 4, type: 'whip' as const },
        { wordIndex: 8, type: 'zoom' as const },
      ],
      captionGroups: [[0, 1], [2, 3], [4, 5], [6, 7], [8, 9], [10, 11]] as Array<[number, number]>,
      sfx: [{ wordIndex: 4, asset: 'whoosh' as const }],
      opening: 'straight' as const,
      ending: 'hold' as const,
    };
    const plan = buildMagicEditPlan({
      sourceStart: 2,
      duration: 24,
      cues,
      detectedBoundaries: [8, 16],
      recipe: PRESS_STYLES[0].edit,
      director,
    });
    expect(plan.directed).toBe(true);
    expect(plan.shots.find((shot) => shot.start === 4)).toMatchObject({ sourceStart: 6, transition: 'whip' });
    expect(plan.shots.find((shot) => shot.start === 8)).toMatchObject({ sourceStart: 10, transition: 'zoom' });
    expect(plan.shots.find((shot) => shot.start <= 7 && shot.end > 7)).toMatchObject({
      punchAt: expect.closeTo(1.714, 3), punchScale: 1.25,
    });
    expect(plan.freezes).toEqual([{ start: 10, end: 10.3, sourceStart: 12 }]);
    plan.shots.slice(1).forEach((shot, index) => {
      expect(shot.sourceStart).toBeCloseTo(plan.shots[index].sourceStart + plan.shots[index].duration, 2);
    });
  });

  it('lets director pace change shot density while preserving the declared duration', () => {
    const base = {
      sourceStart: 0,
      duration: 24,
      cues,
      detectedBoundaries: [],
      recipe: PRESS_STYLES[3].edit,
    };
    const director = {
      version: 1 as const,
      rationale: '',
      pace: 'tight' as const,
      hookWord: null,
      payoffWord: null,
      cutWords: [],
      punchWords: [],
      freezeWords: [],
      transitions: [],
      captionGroups: [],
      sfx: [],
      opening: 'straight' as const,
      ending: 'hold' as const,
    };
    const tight = buildMagicEditPlan({ ...base, director });
    const breathing = buildMagicEditPlan({ ...base, director: { ...director, pace: 'breathing' } });
    expect(tight.shotCount).toBeGreaterThan(breathing.shotCount);
    expect(tight.shots.at(-1)?.end).toBe(24);
    expect(breathing.shots.at(-1)?.end).toBe(24);
  });

  it('refuses invalid edit bounds instead of inventing a timeline', () => {
    expect(() => buildMagicEditPlan({
      sourceStart: 0, duration: 0, cues: [], detectedBoundaries: [], recipe: PRESS_STYLES[0].edit,
    })).toThrow(/positive duration/);
    expect(() => buildMagicEditPlan({
      sourceStart: -1, duration: 10, cues: [], detectedBoundaries: [], recipe: PRESS_STYLES[0].edit,
    })).toThrow(/valid source start/);
  });
});
