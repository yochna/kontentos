import type { TimedCue } from './captionFiles';
import type { PressEditRecipe, PressFramingId, PressTransitionId } from './press';

export interface MagicShot {
  start: number;
  end: number;
  duration: number;
  sourceStart: number;
  framing: PressFramingId;
  zoomStart: number;
  zoomEnd: number;
  pan: -1 | 0 | 1;
  panAmount: number;
  transition: PressTransitionId;
  detectedBoundary: boolean;
}

export interface MagicEditPlan {
  shots: MagicShot[];
  detectedShotCount: number;
  shotCount: number;
}

const roundTime = (value: number) => Math.round(value * 1000) / 1000;

function uniqueTimes(values: number[], duration: number): number[] {
  const sorted = values
    .filter((value) => Number.isFinite(value) && value > 0.04 && value < duration - 0.04)
    .map((value) => Math.min(duration - 0.05, Math.max(0.05, value)))
    .sort((a, b) => a - b);
  const unique: number[] = [];
  for (const value of sorted) {
    if (!unique.length || value - unique[unique.length - 1] >= 0.08) unique.push(roundTime(value));
  }
  return unique;
}

function nearestWithin(values: number[], target: number, radius: number): number | null {
  let nearest: number | null = null;
  let distance = radius;
  for (const value of values) {
    const next = Math.abs(value - target);
    if (next <= distance) {
      nearest = value;
      distance = next;
    }
  }
  return nearest;
}

function splitInterval(
  from: number,
  to: number,
  recipe: PressEditRecipe,
  speechCuts: number[]
): number[] {
  const span = to - from;
  if (span <= recipe.maxShotSeconds) return [from, to];
  const count = Math.ceil(span / recipe.maxShotSeconds);
  const cuts = [from];
  for (let index = 1; index < count; index += 1) {
    const ideal = from + (span * index) / count;
    const radius = Math.min(0.65, (span / count) * 0.34);
    const candidate = nearestWithin(speechCuts, ideal, radius) ?? ideal;
    if (candidate - cuts[cuts.length - 1] >= recipe.minShotSeconds && to - candidate >= recipe.minShotSeconds) {
      cuts.push(roundTime(candidate));
    }
  }
  cuts.push(to);
  return cuts;
}

function addPhraseCut(from: number, to: number, recipe: PressEditRecipe, speechCuts: number[]): number | null {
  const span = to - from;
  if (span < recipe.minShotSeconds * 2) return null;
  const candidate = nearestWithin(speechCuts, (from + to) / 2, span * 0.24);
  if (candidate === null) return null;
  if (candidate - from < recipe.minShotSeconds || to - candidate < recipe.minShotSeconds) return null;
  return roundTime(candidate);
}

function framingFor(recipe: PressEditRecipe, index: number): {
  framing: PressFramingId;
  zoomStart: number;
  zoomEnd: number;
  pan: -1 | 0 | 1;
} {
  const motion = Math.max(0.01, recipe.motion);
  const pan = index % 2 === 0 ? -1 : 1;
  switch (recipe.framing) {
    case 'punch':
      if (recipe.id === 'montage') {
        const zoomStart = index % 3 === 0 ? 1 : index % 3 === 1 ? 1.22 : 1.34;
        return { framing: 'punch', zoomStart, zoomEnd: zoomStart + motion, pan };
      }
      return { framing: 'punch', zoomStart: index % 2 === 0 ? 1.04 : 1.16, zoomEnd: (index % 2 === 0 ? 1.04 : 1.16) + motion, pan };
    case 'alternate':
      return { framing: 'alternate', zoomStart: index % 2 === 0 ? 1 : 1.12, zoomEnd: (index % 2 === 0 ? 1 : 1.12) + motion * 0.6, pan: 0 };
    case 'cinematic':
      return { framing: 'cinematic', zoomStart: 1, zoomEnd: 1 + motion, pan: index % 2 === 0 ? -1 : 1 };
    case 'wide':
      return { framing: 'wide', zoomStart: 1, zoomEnd: 1 + motion * 0.55, pan: 0 };
    case 'detail':
      return { framing: 'detail', zoomStart: index % 2 === 0 ? 1.12 : 1.18, zoomEnd: (index % 2 === 0 ? 1.12 : 1.18) + motion * 0.7, pan };
  }
}

function transitionFor(
  recipe: PressEditRecipe,
  index: number,
  detectedBoundary: boolean
): PressTransitionId {
  if (index === 0 || recipe.transition === 'cut') return 'cut';
  if (recipe.transition === 'dip') return detectedBoundary || index % 3 === 0 ? 'dip' : 'cut';
  return detectedBoundary || index % 4 === 0 ? 'flash' : 'cut';
}

export function buildMagicEditPlan(input: {
  sourceStart: number;
  duration: number;
  cues: TimedCue[];
  detectedBoundaries: number[];
  recipe: PressEditRecipe;
}): MagicEditPlan {
  const duration = input.duration;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('A Magic edit needs a positive duration.');
  if (!Number.isFinite(input.sourceStart) || input.sourceStart < 0) {
    throw new Error('A Magic edit needs a valid source start.');
  }

  const speechCuts = uniqueTimes(input.cues.flatMap((cue) => [cue.start, cue.end]), duration);
  const detected = uniqueTimes(input.detectedBoundaries, duration);
  const anchors = [0, ...detected, duration];
  const cuts: number[] = [];

  for (let index = 0; index < anchors.length - 1; index += 1) {
    const from = anchors[index];
    const to = anchors[index + 1];
    const split = splitInterval(from, to, input.recipe, speechCuts);
    for (let cutIndex = 0; cutIndex < split.length - 1; cutIndex += 1) {
      const start = split[cutIndex];
      const end = split[cutIndex + 1];
      if (start > 0) cuts.push(start);
      const phraseCut = addPhraseCut(start, end, input.recipe, speechCuts);
      if (phraseCut !== null) cuts.push(phraseCut);
    }
  }

  const timelineCuts = uniqueTimes(cuts, duration);
  const boundaries = [0, ...timelineCuts, duration];
  const shots = boundaries.slice(0, -1).map((start, index): MagicShot => {
    const end = boundaries[index + 1];
    const frame = framingFor(input.recipe, index);
    const detectedBoundary = index > 0 && detected.some((cut) => Math.abs(cut - start) <= 0.06);
    return {
      start: roundTime(start),
      end: roundTime(end),
      duration: roundTime(end - start),
      sourceStart: roundTime(input.sourceStart + start),
      ...frame,
      panAmount: input.recipe.id === 'montage' ? 0.075 : input.recipe.id === 'product' ? 0.05 : 0.035,
      transition: transitionFor(input.recipe, index, detectedBoundary),
      detectedBoundary,
    };
  });

  return {
    shots,
    detectedShotCount: detected.length + 1,
    shotCount: shots.length,
  };
}
