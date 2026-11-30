import type { TimedCue } from './captionFiles';
import type { PressDirectorPlan } from './pressDirector';
import { pressDirectorWords } from './pressDirector';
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
  punchAt?: number;
  punchScale?: number;
}

export interface MagicFreezeAccent {
  start: number;
  end: number;
  sourceStart: number;
}

export interface MagicEditPlan {
  shots: MagicShot[];
  freezes: MagicFreezeAccent[];
  detectedShotCount: number;
  shotCount: number;
  audioPeakCount: number;
  directed: boolean;
}

const roundTime = (value: number) => Math.round(value * 1000) / 1000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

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

function pacedRecipe(recipe: PressEditRecipe, director?: PressDirectorPlan | null): PressEditRecipe {
  if (!director || director.pace === 'balanced') return recipe;
  const factor = director.pace === 'tight' ? 0.78 : 1.28;
  return {
    ...recipe,
    minShotSeconds: clamp(recipe.minShotSeconds * factor, 0.45, 5),
    maxShotSeconds: clamp(recipe.maxShotSeconds * factor, 0.8, 9),
  };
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
    const radius = Math.min(0.65, (span / count) * 0.34) * clamp(recipe.beatSync, 0.15, 1);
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
  if (index === 0) return 'cut';
  const palette = recipe.transitionPalette.length ? recipe.transitionPalette : [recipe.transition];
  if (palette.length === 1) return palette[0];
  if (recipe.id === 'documentary') return detectedBoundary && index % 3 === 0 ? 'dip' : 'cut';
  if (recipe.id === 'story') return detectedBoundary || index % 3 === 0 ? 'dip' : index % 4 === 0 ? 'zoom' : 'cut';
  if (recipe.id === 'explain') return index % 4 === 0 ? 'zoom' : 'cut';
  if (recipe.id === 'product') return index % 4 === 0 ? 'whip' : index % 3 === 0 ? 'zoom' : 'cut';
  if (recipe.id === 'punch') return index % 4 === 0 ? 'zoom' : 'cut';
  if (detectedBoundary || index % 3 === 0) return palette[index % palette.length];
  return 'cut';
}

function directorTimes(director: PressDirectorPlan | null | undefined, words: ReturnType<typeof pressDirectorWords>): {
  cuts: number[];
  punches: number[];
  freezes: number[];
  transitions: Map<number, PressTransitionId>;
} {
  const at = (index: number | null) => index === null ? null : words[index]?.start ?? null;
  const cuts = director?.cutWords.map((index) => at(index)).filter((value): value is number => value !== null) ?? [];
  const punches = Array.from(new Set([
    ...(director?.punchWords.map((index) => at(index)) ?? []),
    ...(at(director?.payoffWord ?? null) === null ? [] : [at(director?.payoffWord ?? null)!]),
  ])).filter((value): value is number => value !== null);
  const freezes = director?.freezeWords.map((index) => at(index)).filter((value): value is number => value !== null) ?? [];
  const transitions = new Map<number, PressTransitionId>();
  director?.transitions.forEach((transition) => {
    const time = at(transition.wordIndex);
    if (time !== null) transitions.set(roundTime(time), transition.type);
  });
  return { cuts, punches, freezes, transitions };
}

function deterministicFreezes(duration: number, recipe: PressEditRecipe, anchors: number[]): number[] {
  if (recipe.freezeAccents <= 0 || duration < 5) return [];
  const fractions = recipe.id === 'story' ? [0.68] : [0.56, 0.79];
  return fractions.slice(0, recipe.freezeAccents).map((fraction) =>
    nearestWithin(anchors, duration * fraction, 0.65) ?? roundTime(duration * fraction)
  );
}

export function buildMagicEditPlan(input: {
  sourceStart: number;
  duration: number;
  cues: TimedCue[];
  detectedBoundaries: number[];
  recipe: PressEditRecipe;
  audioPeaks?: number[];
  director?: PressDirectorPlan | null;
}): MagicEditPlan {
  const duration = input.duration;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('A Magic edit needs a positive duration.');
  if (!Number.isFinite(input.sourceStart) || input.sourceStart < 0) {
    throw new Error('A Magic edit needs a valid source start.');
  }

  const recipe = pacedRecipe(input.recipe, input.director);
  const words = pressDirectorWords(input.cues);
  const directed = directorTimes(input.director, words);
  const speechCuts = uniqueTimes([
    ...input.cues.flatMap((cue) => [cue.start, cue.end]),
    ...directed.cuts,
    ...directed.transitions.keys(),
    ...(recipe.beatSync >= 0.5 ? (input.audioPeaks || []) : []),
  ], duration);
  const detected = uniqueTimes(input.detectedBoundaries, duration);
  const audioPeaks = uniqueTimes(input.audioPeaks || [], duration);
  const anchors = [0, ...detected, duration];
  const cuts: number[] = [...directed.cuts, ...directed.transitions.keys()];

  for (let index = 0; index < anchors.length - 1; index += 1) {
    const from = anchors[index];
    const to = anchors[index + 1];
    const split = splitInterval(from, to, recipe, speechCuts);
    for (let cutIndex = 0; cutIndex < split.length - 1; cutIndex += 1) {
      const start = split[cutIndex];
      const end = split[cutIndex + 1];
      if (start > 0) cuts.push(start);
      const phraseCut = addPhraseCut(start, end, recipe, speechCuts);
      if (phraseCut !== null) cuts.push(phraseCut);
    }
  }

  const timelineCuts = uniqueTimes(cuts, duration);
  const boundaries = [0, ...timelineCuts, duration];
  const rawShots = boundaries.slice(0, -1).map((start, index): MagicShot => {
    const end = boundaries[index + 1];
    const frame = framingFor(recipe, index);
    const detectedBoundary = index > 0 && detected.some((cut) => Math.abs(cut - start) <= 0.06);
    const exactTransition = directed.transitions.get(roundTime(start));
    const punchAt = directed.punches.find((time) => time >= start + 0.1 && time <= end - 0.1);
    return {
      start: roundTime(start),
      end: roundTime(end),
      duration: roundTime(end - start),
      sourceStart: roundTime(input.sourceStart + start),
      ...frame,
      panAmount: input.recipe.id === 'montage' ? 0.075 : input.recipe.id === 'product' ? 0.05 : 0.035,
      transition: exactTransition ?? transitionFor(input.recipe, index, detectedBoundary),
      detectedBoundary,
      ...(punchAt === undefined ? {} : { punchAt: roundTime(punchAt - start), punchScale: input.recipe.id === 'montage' ? 1.38 : 1.25 }),
    };
  });
  const shots = rawShots.map((shot, index) => {
    const next = rawShots[index + 1];
    if (next?.transition === 'zoom') shot.zoomStart = Math.max(shot.zoomStart, 1.24);
    if (shot.transition === 'zoom') {
      shot.zoomStart = Math.max(shot.zoomStart, 1.22);
      shot.zoomEnd = Math.max(shot.zoomEnd, 1.34);
    }
    if (next?.transition === 'zoom') shot.zoomEnd = Math.max(shot.zoomEnd, 1.4);
    if (shot.transition === 'whip' || next?.transition === 'whip') shot.panAmount = Math.max(shot.panAmount, 0.11);
    return { ...shot, zoomStart: clamp(shot.zoomStart, 1, 1.6), zoomEnd: clamp(shot.zoomEnd, 1, 1.6) };
  });

  const freezeTimes = uniqueTimes([
    ...directed.freezes,
    ...(input.director ? [] : deterministicFreezes(duration, input.recipe, [...speechCuts, ...audioPeaks])),
  ], duration).slice(0, Math.max(input.recipe.freezeAccents, input.director?.freezeWords.length ?? 0));
  const freezes = freezeTimes.map((time): MagicFreezeAccent => {
    const length = input.recipe.id === 'story' ? 0.42 : 0.3;
    const start = clamp(time, 0.12, Math.max(0.12, duration - length - 0.12));
    return {
      start: roundTime(start),
      end: roundTime(Math.min(duration - 0.05, start + length)),
      sourceStart: roundTime(input.sourceStart + start),
    };
  }).filter((freeze) => freeze.end > freeze.start);

  return {
    shots,
    freezes,
    detectedShotCount: detected.length + 1,
    shotCount: shots.length,
    audioPeakCount: audioPeaks.length,
    directed: Boolean(input.director),
  };
}
