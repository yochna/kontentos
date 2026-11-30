import type { TimedCue } from './captionFiles';

export type PressDirectorPace = 'tight' | 'balanced' | 'breathing';
export type PressDirectorTransition = 'cut' | 'flash' | 'dip' | 'whip' | 'glitch' | 'zoom';
export type PressDirectorSfx = 'pop' | 'whoosh' | 'chime' | 'glitch';
export type PressDirectorOpening = 'cold-open' | 'title' | 'straight';
export type PressDirectorEnding = 'brand' | 'title' | 'hold';

export interface PressDirectorPlan {
  version: 1;
  rationale: string;
  pace: PressDirectorPace;
  hookWord: number | null;
  payoffWord: number | null;
  cutWords: number[];
  punchWords: number[];
  freezeWords: number[];
  transitions: Array<{ wordIndex: number; type: PressDirectorTransition }>;
  captionGroups: Array<[number, number]>;
  sfx: Array<{ wordIndex: number; asset: PressDirectorSfx }>;
  opening: PressDirectorOpening;
  ending: PressDirectorEnding;
}

export interface PressDirectorObservation {
  timeSec: number;
  dataUrl: string;
  changeScore?: number;
  brightness?: number;
}

export interface PressDirectorResult {
  status: 'engine' | 'fallback';
  modelUsed: string;
  rationale: string;
  plan: PressDirectorPlan | null;
  reason?: string;
  createdAt: string;
}

export interface PressDirectorWord {
  index: number;
  word: string;
  start: number;
  end: number;
}

const roundTime = (value: number) => Math.round(value * 1000) / 1000;
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const wordIndex = (value: unknown, count: number): number | null => {
  const index = Number(value);
  return Number.isInteger(index) && index >= 0 && index < count ? index : null;
};

/** The same word clock the caption renderer uses, flattened into stable director indices. */
export function pressDirectorWords(cues: TimedCue[]): PressDirectorWord[] {
  const words: PressDirectorWord[] = [];
  cues.forEach((cue) => {
    const tokens = cue.text.split(/\s+/).filter(Boolean);
    const weights = tokens.map((token) => Math.max(1, token.replace(/[^\p{L}\p{N}]/gu, '').length));
    const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    let cursor = cue.start;
    tokens.forEach((token, index) => {
      const start = cursor;
      cursor += ((cue.end - cue.start) * weights[index]) / total;
      words.push({
        index: words.length,
        word: token,
        start: roundTime(start),
        end: roundTime(Math.max(start + 0.01, cursor)),
      });
    });
  });
  return words;
}

function indices(value: unknown, count: number, limit: number): number[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value
    .map((item) => wordIndex(item, count))
    .filter((item): item is number => item !== null)))
    .sort((a, b) => a - b)
    .slice(0, limit);
}

function captionGroups(value: unknown, count: number): Array<[number, number]> {
  if (!Array.isArray(value)) return [];
  const groups: Array<[number, number]> = [];
  for (const item of value) {
    if (!Array.isArray(item) || item.length < 2) return [];
    const start = wordIndex(item[0], count);
    const end = wordIndex(item[1], count);
    if (start === null || end === null || end < start || end - start + 1 < 2 || end - start + 1 > 6) return [];
    if (groups.length && start !== groups[groups.length - 1][1] + 1) return [];
    groups.push([start, end]);
  }
  return groups.length && groups[0][0] === 0 && groups[groups.length - 1][1] === count - 1
    ? groups
    : [];
}

/** Drop unsafe model choices; never let a model invent a timestamp, source or render setting. */
export function normalizePressDirectorPlan(value: unknown, wordCount: number): PressDirectorPlan | null {
  const raw = object(value);
  if (!raw || wordCount < 1) return null;
  const transitions: PressDirectorPlan['transitions'] = [];
  const seenTransitions = new Set<number>();
  const allowedTransitions = new Set(['cut', 'flash', 'dip', 'whip', 'glitch', 'zoom']);
  if (Array.isArray(raw.transitions)) {
    for (const item of raw.transitions.slice(0, 16)) {
      const transition = object(item);
      const index = wordIndex(transition?.wordIndex, wordCount);
      const type = String(transition?.type || '');
      if (index === null || seenTransitions.has(index) || !allowedTransitions.has(type)) continue;
      seenTransitions.add(index);
      transitions.push({ wordIndex: index, type: type as PressDirectorTransition });
    }
  }
  const sfx: PressDirectorPlan['sfx'] = [];
  const seenSfx = new Set<number>();
  const allowedSfx = new Set(['pop', 'whoosh', 'chime', 'glitch']);
  if (Array.isArray(raw.sfx)) {
    for (const item of raw.sfx.slice(0, 8)) {
      const effect = object(item);
      const index = wordIndex(effect?.wordIndex, wordCount);
      const asset = String(effect?.asset || '');
      if (index === null || seenSfx.has(index) || !allowedSfx.has(asset)) continue;
      seenSfx.add(index);
      sfx.push({ wordIndex: index, asset: asset as PressDirectorSfx });
    }
  }
  return {
    version: 1,
    rationale: String(raw.rationale || '').replace(/\s+/g, ' ').trim().slice(0, 240),
    pace: raw.pace === 'tight' || raw.pace === 'breathing' ? raw.pace : 'balanced',
    hookWord: wordIndex(raw.hookWord, wordCount),
    payoffWord: wordIndex(raw.payoffWord, wordCount),
    cutWords: indices(raw.cutWords, wordCount, 32),
    punchWords: indices(raw.punchWords, wordCount, 8),
    freezeWords: indices(raw.freezeWords, wordCount, 4),
    transitions,
    captionGroups: captionGroups(raw.captionGroups, wordCount),
    sfx: sfx.slice(0, 4),
    opening: raw.opening === 'cold-open' || raw.opening === 'title' ? raw.opening : 'straight',
    ending: raw.ending === 'brand' || raw.ending === 'title' ? raw.ending : 'hold',
  };
}

export function pressDirectorByline(result?: PressDirectorResult): string {
  if (!result) return 'Local edit direction';
  if (result.status === 'fallback') return 'AI director unavailable · local edit direction used';
  return `AI-directed · ${result.modelUsed}`;
}
