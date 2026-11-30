import { describe, expect, it } from 'vitest';
import { detectShotBoundaries, magicShotSampleTimes, type FrameDifferenceSample } from './magicShotAnalysis';

function samplesWithCuts(cuts: number[]): FrameDifferenceSample[] {
  return Array.from({ length: 49 }, (_, index) => {
    const time = index * 0.25;
    return { time, difference: cuts.includes(time) ? 0.3 : 0.02 };
  });
}

describe('magicShotSampleTimes', () => {
  it('covers the span at quarter-second intervals without seeking to the exact end', () => {
    expect(magicShotSampleTimes(4)).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75]);
  });

  it('bounds long scans and rejects invalid durations', () => {
    const times = magicShotSampleTimes(120);
    expect(times).toHaveLength(180);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBeCloseTo(119.333, 3);
    expect(magicShotSampleTimes(0)).toEqual([]);
    expect(magicShotSampleTimes(Number.NaN)).toEqual([]);
  });
});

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
