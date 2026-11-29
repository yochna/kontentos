import { describe, expect, it } from 'vitest';
import { detectShotBoundaries, type FrameDifferenceSample } from './magicShotAnalysis';

function samplesWithCuts(cuts: number[]): FrameDifferenceSample[] {
  return Array.from({ length: 49 }, (_, index) => {
    const time = index * 0.25;
    return { time, difference: cuts.includes(time) ? 0.3 : 0.02 };
  });
}

describe('detectShotBoundaries', () => {
  it('finds isolated hard cuts and ignores ordinary frame-to-frame motion', () => {
    expect(detectShotBoundaries(samplesWithCuts([4, 8]), 12)).toEqual([4, 8]);
    expect(detectShotBoundaries(samplesWithCuts([]), 12)).toEqual([]);
  });

  it('does not mistake the crest of gradual motion for a cut', () => {
    const samples = Array.from({ length: 49 }, (_, index) => ({
      time: index * 0.25,
      difference: index >= 16 && index <= 20 ? 0.09 : 0.02,
    }));
    expect(detectShotBoundaries(samples, 12)).toEqual([]);
  });

  it('suppresses cuts too close to the span edges or to one another', () => {
    expect(detectShotBoundaries(samplesWithCuts([0.25, 2, 2.5, 11.75]), 12)).toEqual([2]);
  });

  it('ignores unusable samples and invalid spans', () => {
    expect(detectShotBoundaries([], 12)).toEqual([]);
    expect(detectShotBoundaries(samplesWithCuts([4]), 0)).toEqual([]);
    expect(detectShotBoundaries([
      { time: 1, difference: 0.3 },
      { time: Number.NaN, difference: 0.3 },
      { time: 3, difference: Number.NaN },
    ], 12)).toEqual([]);
  });
});
