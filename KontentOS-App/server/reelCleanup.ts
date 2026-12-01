/**
 * The clean-up pass an editor makes on a raw take before anything else: drop the "um"s, the
 * stutters and the sentences the creator started, abandoned and said again. Everything here works
 * on the estimated word timeline and returns span-relative ranges to cut; boundaries are pulled onto
 * nearby pauses so a cut lands between words, not through one.
 */

export interface CleanWord { word: string; start: number; end: number }
export interface CleanRange { start: number; end: number }

export interface CleanupPlan {
  cuts: CleanRange[];
  fillers: number;
  stutters: number;
  retakes: number;
}

const FILLERS = new Set(['um', 'umm', 'uhm', 'uh', 'uhh', 'erm', 'er', 'ah', 'ahh', 'hmm', 'mm', 'mhm']);
/** Doubled on purpose by people who mean it. */
const EMPHATIC = new Set(['very', 'really', 'so', 'no', 'yes', 'yeah', 'ha', 'go', 'more', 'much', 'bye', 'hey', 'okay', 'ok', 'wait']);

export const normWord = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '').replace(/^'+|'+$/g, '');

export function isFiller(word: string): boolean {
  return FILLERS.has(normWord(word));
}

/** Merge overlapping or touching ranges. */
export function mergeRanges(ranges: CleanRange[], gap = 0.05): CleanRange[] {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out: CleanRange[] = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end + gap) last.end = Math.max(last.end, range.end);
    else out.push({ ...range });
  }
  return out;
}

/** Pull a cut edge onto the middle of a pause that sits close to it. */
export function snapToPause(time: number, pauses: CleanRange[], reach = 0.4): number {
  let best = time;
  let bestDistance = reach;
  for (const pause of pauses) {
    const target = (pause.start + pause.end) / 2;
    const distance = time < pause.start ? pause.start - time : time > pause.end ? time - pause.end : 0;
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = target;
    }
  }
  return best;
}

/**
 * Find the restarts in a take. A phrase of three or more words that is said again a moment later
 * means the first attempt was abandoned: everything from the first attempt up to the restart goes.
 */
export function findRetakes(words: CleanWord[]): CleanRange[] {
  const tokens = words.map((w) => normWord(w.word));
  const cuts: CleanRange[] = [];
  let i = 0;
  while (i < tokens.length) {
    let found: { j: number } | null = null;
    for (let length = 6; length >= 3 && !found; length -= 1) {
      if (i + length > tokens.length) continue;
      const phrase = tokens.slice(i, i + length);
      if (phrase.some((t) => !t) || phrase.every((t) => FILLERS.has(t))) continue;
      // Short phrases only count as a restart when they come back almost at once.
      const reach = length >= 4 ? 14 : 8;
      for (let j = i + length; j <= Math.min(tokens.length - length, i + reach); j += 1) {
        if (words[j].start - words[i].start > 12) break;
        let same = true;
        for (let k = 0; k < length; k += 1) if (tokens[i + k] !== tokens[j + k]) { same = false; break; }
        if (same) { found = { j }; break; }
      }
    }
    if (found) {
      cuts.push({ start: words[i].start, end: words[found.j].start });
      i = found.j;
    } else {
      i += 1;
    }
  }
  return cuts;
}

/** "I I think", "the the": the first of a doubled word goes, unless the doubling is the point. */
export function findStutters(words: CleanWord[]): CleanRange[] {
  const cuts: CleanRange[] = [];
  for (let i = 0; i + 1 < words.length; i += 1) {
    const a = normWord(words[i].word);
    if (!a || EMPHATIC.has(a) || FILLERS.has(a)) continue;
    if (a === normWord(words[i + 1].word) && words[i + 1].start - words[i].end < 0.6) {
      cuts.push({ start: words[i].start, end: words[i + 1].start });
    }
  }
  return cuts;
}

export function findFillers(words: CleanWord[]): CleanRange[] {
  return words.filter((w) => isFiller(w.word)).map((w) => ({ start: w.start, end: w.end }));
}

/**
 * The whole clean-up, as span-relative cuts. Edges snap to detected pauses; anything that would
 * leave a sliver under a fifth of a second between two cuts is swallowed into one cut.
 */
export function planCleanup(words: CleanWord[], pauses: CleanRange[], duration: number): CleanupPlan {
  const retakes = findRetakes(words);
  const inRetake = (w: CleanWord) => retakes.some((r) => w.start >= r.start - 1e-6 && w.start < r.end - 1e-6);
  const rest = words.filter((w) => !inRetake(w));
  const stutters = findStutters(rest);
  const fillers = findFillers(rest);
  const snapped = [...retakes, ...stutters, ...fillers].map((range) => {
    const start = Math.max(0, snapToPause(range.start, pauses));
    const end = Math.min(duration, snapToPause(range.end, pauses));
    return end - start >= 0.08 ? { start, end } : null;
  }).filter((r): r is CleanRange => r !== null);
  const cuts = mergeRanges(snapped, 0.2).map((r) => ({ start: Math.round(r.start * 1000) / 1000, end: Math.round(r.end * 1000) / 1000 }));
  // A clean-up that would throw away most of the take has misread it; keep the take instead.
  const removed = cuts.reduce((sum, r) => sum + r.end - r.start, 0);
  if (duration > 0 && removed > duration * 0.45) return { cuts: [], fillers: 0, stutters: 0, retakes: 0 };
  return { cuts, fillers: fillers.length, stutters: stutters.length, retakes: retakes.length };
}

/** Drop the words that sit inside a cut, so captions never show what the viewer no longer hears. */
export function wordsOutsideCuts<T extends CleanWord>(words: T[], cuts: CleanRange[]): T[] {
  if (!cuts.length) return words;
  return words.filter((w) => {
    const mid = (w.start + w.end) / 2;
    return !cuts.some((c) => mid >= c.start && mid < c.end);
  });
}
