/**
 * Reel Composer — the finishing engine behind Magic Click.
 *
 * Takes one span of a creator's take plus its timed words and renders a publish-ready vertical reel
 * in a single native FFmpeg pass:
 *
 *   1. Dead air out: pauses are found with silencedetect and cut, so the take plays as tight jump cuts.
 *   2. Framing: vertical takes fill the frame; landscape takes sit on a blurred fill of themselves.
 *   3. Punch-ins: kept shots alternate between framing levels so every cut reads as a camera change.
 *   4. Captions: big word-by-word captions, measured with the real font so the active word can carry a
 *      pop, a colour or a box behind it, plus keyword emphasis.
 *   5. Hook title for the first seconds, a progress bar, a colour grade, flash cuts where the style
 *      wants energy.
 *   6. Sound: voice cleaned and loudness-normalised, a music bed ducked under it, whooshes on hits.
 *
 * Everything that decides *what* the edit is lives in pure functions (planReel, buildCaptionsAss,
 * buildFilterGraph) so it can be tested without FFmpeg; composeReel only runs the binary.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { captionTextWidth, readCaptionFontMetrics, type CaptionFontMetrics } from '../src/lib/captionFontMetrics.js';
import { generateSyntheticSfxWav } from '../src/utils/sfxBufferGenerator.js';
import { srtTimestamp, vttTimestamp } from '../src/lib/captionFiles.js';
import { planCleanup, wordsOutsideCuts, type CleanupPlan } from './reelCleanup.js';
import { planCallouts, planStickers, type Callout } from './reelStickers.js';

/** Caption and layout space. Captions are authored here and libass scales them to the output size. */
export const REEL_WIDTH = 1080;
export const REEL_HEIGHT = 1920;

export interface ReelSize { width: number; height: number }

/**
 * Output size. 1080x1920 needs ~400 MB of FFmpeg memory; a 512 MB host (Render's free plan) cannot
 * spare that next to Node, so small machines render 720x1280. REEL_HEIGHT overrides (1280 or 1920).
 */
export function reelSize(memoryBytes = hostMemoryBytes()): ReelSize {
  const wanted = Number(process.env.REEL_HEIGHT);
  if (wanted === 1920 || wanted === 1280) return { width: (wanted * 9) / 16, height: wanted };
  return memoryBytes > 1.5 * 1024 ** 3 ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
}

function hostMemoryBytes(): number {
  // A container's limit lives in its cgroup; os.totalmem() reports the whole host.
  for (const file of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const value = Number(fs.readFileSync(file, 'utf8').trim());
      if (Number.isFinite(value) && value > 0 && value < os.totalmem()) return value;
    } catch {
      // Not in a cgroup with a limit.
    }
  }
  return os.totalmem();
}
export const REEL_FPS = 30;
const RENDER_DEADLINE_MS = 12 * 60_000;
const FRAME = 1 / REEL_FPS;
/** Default highlight colour (the app's tangerine) when the Brand kit sets none. */
export const REEL_ACCENT = '#FF7A1A';

// ---------------------------------------------------------------------------------------------
// Finishes: what each Magic Click style does to the footage.
// ---------------------------------------------------------------------------------------------

export type CaptionLook = 'bold' | 'box' | 'clean' | 'editorial' | 'minimal';
export type HookLook = 'box' | 'serif' | 'none';

export interface ReelFinish {
  id: string;
  captions: CaptionLook;
  /** Most words shown at once. */
  maxWords: number;
  /** Framing levels used for punch-ins; index 0 is the base framing. */
  zoom: number[];
  /** A kept shot longer than this is split on a word boundary to give it a punch-in. */
  maxShot: number;
  /** Pauses longer than this are cut out. 0 keeps every pause. */
  minSilence: number;
  flashCuts: boolean;
  hook: HookLook;
  music: string;
  /** Music level under speech (linear gain). */
  musicGain: number;
  grade: string;
  progressBar: boolean;
  /** Optional overrides set by AI edits. */
  captionScale?: number;
  captionPosition?: 'top' | 'middle' | 'bottom';
  uppercase?: boolean;
  captionsOff?: boolean;
  /** Camera-shake accent on emphasised words. */
  shake?: boolean;
  /** Pop sound on emphasised words. */
  emphasisSfx?: boolean;
  /** Caption typeface (also the boxed hook title). */
  captionFont?: CaptionFontId;
  /** How caption words come on screen. */
  captionAnim?: CaptionAnim;
  /** Resting colour of caption words. */
  captionColor?: string;
  /** Film grain over the picture. */
  grain?: boolean;
  /** Darkened corners. */
  vignette?: boolean;
  /** Cinematic black bars. */
  letterbox?: boolean;
  /** RGB-split glitch on cuts. */
  glitchCuts?: boolean;
  /** Blur-through on cuts. */
  blurCuts?: boolean;
  /** Eased zoom-in transition on cuts. */
  zoomCuts?: boolean;
  /** Slow camera drift within shots (default on). */
  motion?: boolean;
  /** Emoji stickers on matching words. */
  stickers?: 'off' | 'normal' | 'lots';
  /** Big cards for numbers ("$10K", "3 steps"). */
  callouts?: boolean;
  /** Closing call to action; '' turns it off. */
  cta?: string;
}

export const DEFAULT_CTA = 'Follow for more';

export const CAPTION_FONTS = {
  montserrat: { file: 'Montserrat_900Black.ttf', family: 'Montserrat Black', label: 'Montserrat Black', scale: 1 },
  inter: { file: 'Inter_800ExtraBold.ttf', family: 'Inter ExtraBold', label: 'Inter', scale: 1 },
  playfair: { file: 'PlayfairDisplay_700Bold_Italic.ttf', family: 'Playfair Display Bold Italic', label: 'Playfair italic', scale: 1 },
  anton: { file: 'Anton-Regular.ttf', family: 'Anton', label: 'Anton', scale: 1.12 },
  bebas: { file: 'BebasNeue-Regular.ttf', family: 'Bebas Neue', label: 'Bebas Neue', scale: 1.3 },
  bangers: { file: 'Bangers-Regular.ttf', family: 'Bangers', label: 'Bangers (comic)', scale: 1.22 },
  marker: { file: 'PermanentMarker-Regular.ttf', family: 'Permanent Marker', label: 'Marker (handwritten)', scale: 0.98 },
  poppins: { file: 'Poppins-ExtraBold.ttf', family: 'Poppins ExtraBold', label: 'Poppins', scale: 0.94 },
  dmserif: { file: 'DMSerifDisplay-Regular.ttf', family: 'DM Serif Display', label: 'DM Serif', scale: 1.08 },
} as const;
export type CaptionFontId = keyof typeof CAPTION_FONTS;
export type CaptionAnim = 'pop' | 'bounce' | 'typewriter' | 'fade' | 'slide' | 'none';

export const GRADES = {
  bold: 'eq=contrast=1.08:saturation=1.2:gamma=0.98,unsharp=5:5:0.55',
  viral: 'eq=contrast=1.1:saturation=1.3:gamma=0.97,unsharp=5:5:0.6',
  clean: 'eq=contrast=1.04:saturation=1.08:brightness=0.015,unsharp=5:5:0.45',
  cinematic: 'eq=contrast=1.07:saturation=0.92:gamma=0.98,colorbalance=rs=-0.04:bs=0.05:rh=0.05:bh=-0.04,vignette=angle=PI/5',
  documentary: 'eq=contrast=1.03:saturation=1.0,vignette=angle=PI/6',
  warm: 'eq=contrast=1.06:saturation=1.12,colorbalance=rs=0.04:gs=0.01:bs=-0.04:rm=0.03:bm=-0.03,unsharp=5:5:0.45',
  bw: 'hue=s=0,eq=contrast=1.15:gamma=0.97,unsharp=5:5:0.5',
  tealorange: 'colorbalance=rs=-0.08:gs=-0.02:bs=0.1:rh=0.09:gh=0.02:bh=-0.08,eq=contrast=1.08:saturation=1.15,unsharp=5:5:0.4',
  moody: 'eq=contrast=1.12:brightness=-0.035:saturation=0.78:gamma=0.96,colorbalance=bs=0.05:bm=0.03:rh=0.02,vignette=angle=PI/4.5',
  vintage: 'curves=preset=vintage,eq=saturation=0.88:contrast=1.02',
  faded: "curves=all='0/0.09 0.5/0.52 1/0.92',eq=saturation=0.78:contrast=0.96",
  golden: 'colorbalance=rs=0.07:gs=0.02:bs=-0.09:rm=0.06:bm=-0.05:rh=0.04,eq=saturation=1.12:brightness=0.02:contrast=1.04',
  cool: 'colorbalance=rs=-0.06:bs=0.08:rm=-0.03:bm=0.06:rh=-0.02:bh=0.03,eq=saturation=1.02:contrast=1.04',
  pastel: "eq=saturation=0.72:brightness=0.05:contrast=0.9,curves=all='0/0.07 1/1'",
  neon: 'eq=contrast=1.16:saturation=1.45,vibrance=intensity=0.35,unsharp=5:5:0.5',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=1.05',
  film: "curves=r='0/0.04 0.5/0.52 1/0.97':g='0/0.03 0.5/0.5 1/0.96':b='0/0.07 0.5/0.48 1/0.9',eq=saturation=0.94,noise=alls=5:allf=t",
  noir: 'hue=s=0,eq=contrast=1.35:brightness=-0.04:gamma=0.92,vignette=angle=PI/4',
  crisp: 'eq=contrast=1.12:saturation=1.22,colorbalance=bs=0.03:bh=-0.03,unsharp=5:5:0.7',
  none: 'null',
} as const;

/** The filters a creator picks from, in display order, with their names. */
export const FILTERS: { id: keyof typeof GRADES; name: string }[] = [
  { id: 'none', name: 'Original' },
  { id: 'clean', name: 'Clean' },
  { id: 'bold', name: 'Bold' },
  { id: 'viral', name: 'Vibrant' },
  { id: 'crisp', name: 'Crisp' },
  { id: 'warm', name: 'Warm' },
  { id: 'golden', name: 'Golden Hour' },
  { id: 'cool', name: 'Cool' },
  { id: 'tealorange', name: 'Teal & Orange' },
  { id: 'cinematic', name: 'Cinematic' },
  { id: 'moody', name: 'Moody' },
  { id: 'film', name: 'Film' },
  { id: 'vintage', name: 'Vintage' },
  { id: 'faded', name: 'Faded' },
  { id: 'pastel', name: 'Pastel' },
  { id: 'neon', name: 'Neon' },
  { id: 'sepia', name: 'Sepia' },
  { id: 'bw', name: 'Black & White' },
  { id: 'noir', name: 'Noir' },
];

export const REEL_FINISHES: Record<string, ReelFinish> = {
  hook: {
    id: 'hook', zoomCuts: true, stickers: 'normal', callouts: true, cta: DEFAULT_CTA, captions: 'bold', maxWords: 3, zoom: [1, 1.16, 1.3], maxShot: 2.6, minSilence: 0.26,
    flashCuts: false, hook: 'box', music: 'viral_pulse.mp3', musicGain: 0.14, grade: GRADES.bold, progressBar: true,
    shake: true, emphasisSfx: true,
  },
  montage: {
    id: 'montage', stickers: 'normal', callouts: true, cta: DEFAULT_CTA, captions: 'box', maxWords: 3, zoom: [1, 1.2, 1.34], maxShot: 2, minSilence: 0.22,
    flashCuts: true, hook: 'box', music: 'upbeat_creator.mp3', musicGain: 0.18, grade: GRADES.viral, progressBar: true,
    shake: true, emphasisSfx: true,
  },
  explainer: {
    id: 'explainer', stickers: 'normal', callouts: true, captions: 'clean', maxWords: 4, zoom: [1, 1.12], maxShot: 4, minSilence: 0.34,
    flashCuts: false, hook: 'box', music: 'lofi_chill.mp3', musicGain: 0.1, grade: GRADES.clean, progressBar: true,
  },
  story: {
    id: 'story', captions: 'editorial', maxWords: 5, zoom: [1, 1.1], maxShot: 6, minSilence: 0.55,
    flashCuts: false, hook: 'serif', music: 'cinematic_ambient.mp3', musicGain: 0.13, grade: GRADES.cinematic, progressBar: false,
  },
  documentary: {
    id: 'documentary', captions: 'minimal', maxWords: 6, zoom: [1, 1.06], maxShot: 8, minSilence: 0.8,
    flashCuts: false, hook: 'serif', music: 'chill_tozen.mp3', musicGain: 0.08, grade: GRADES.documentary, progressBar: false,
  },
  product: {
    id: 'product', zoomCuts: true, stickers: 'normal', callouts: true, cta: DEFAULT_CTA, captions: 'box', maxWords: 3, zoom: [1, 1.15, 1.28], maxShot: 3, minSilence: 0.3,
    flashCuts: true, hook: 'box', music: 'upbeat_creator.mp3', musicGain: 0.14, grade: GRADES.warm, progressBar: true,
    emphasisSfx: true,
  },
};

export function reelFinish(styleId: string): ReelFinish {
  return REEL_FINISHES[styleId] ?? REEL_FINISHES.hook;
}

// ---------------------------------------------------------------------------------------------
// Timing: words, silences, kept segments and the shot list.
// ---------------------------------------------------------------------------------------------

export interface TimedText { start: number; end: number; text: string }
export interface ReelWord { word: string; start: number; end: number }
export interface Range { start: number; end: number }
export interface Shot extends Range { level: number }

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const snap = (value: number) => Math.round(value / FRAME) * FRAME;

/** Spread each cue's duration over its words, weighted by letters, the way speech roughly runs. */
export function wordsFromCues(cues: TimedText[]): ReelWord[] {
  const words: ReelWord[] = [];
  for (const cue of cues) {
    const parts = String(cue.text || '').split(/\s+/).map((w) => w.trim()).filter(Boolean);
    if (!parts.length || !(cue.end > cue.start)) continue;
    const weights = parts.map((word) => Math.max(1.6, word.replace(/[^\p{L}\p{N}]/gu, '').length) + (/[.,!?;:]$/.test(word) ? 1.4 : 0));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let cursor = cue.start;
    parts.forEach((word, index) => {
      const length = ((cue.end - cue.start) * weights[index]) / total;
      words.push({ word, start: round3(cursor), end: round3(cursor + length) });
      cursor += length;
    });
  }
  return words.sort((a, b) => a.start - b.start);
}

/** Parse `silencedetect` stderr into ranges (span-relative seconds). */
export function parseSilences(stderr: string, duration: number): Range[] {
  const ranges: Range[] = [];
  let open: number | null = null;
  for (const line of stderr.split('\n')) {
    const start = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (start) open = Math.max(0, Number(start[1]));
    const end = /silence_end:\s*([\d.]+)/.exec(line);
    if (end && open !== null) {
      ranges.push({ start: open, end: Math.min(duration, Number(end[1])) });
      open = null;
    }
  }
  if (open !== null && open < duration) ranges.push({ start: open, end: duration });
  return ranges.filter((range) => range.end > range.start);
}

/**
 * The parts of the span that stay on screen: everything except long pauses. Cut points are padded so
 * a word is never clipped, snapped to frame boundaries so picture and sound cut on the same sample.
 */
export function keepRanges(duration: number, silences: Range[], minSilence: number, extraCuts: Range[] = []): Range[] {
  const pad = 0.09;
  const cuts = minSilence > 0
    ? silences
        .map((silence) => ({
          start: silence.start <= 0.02 ? 0 : silence.start + pad,
          end: silence.end >= duration - 0.02 ? duration : silence.end - pad,
        }))
        .filter((silence) => silence.end - silence.start >= minSilence - 2 * pad && silence.end > silence.start)
    : [];
  // Retakes, fillers and stutters from the clean-up pass: already padded onto pauses.
  for (const extra of extraCuts) {
    const start = Math.max(0, extra.start);
    const end = Math.min(duration, extra.end);
    if (end > start) cuts.push({ start: start <= 0.05 ? 0 : start, end: end >= duration - 0.05 ? duration : end });
  }
  const keep: Range[] = [];
  let cursor = 0;
  for (const cut of cuts.sort((a, b) => a.start - b.start)) {
    if (cut.start > cursor) keep.push({ start: cursor, end: cut.start });
    cursor = Math.max(cursor, cut.end);
  }
  if (cursor < duration) keep.push({ start: cursor, end: duration });
  const snapped = keep
    .map((range) => ({ start: round3(snap(range.start)), end: round3(Math.min(snap(range.end), snap(duration))) }))
    .filter((range) => range.end - range.start >= 0.2);
  // A take that is mostly silence (or a broken detector) must still produce a reel.
  const kept = snapped.reduce((sum, range) => sum + range.end - range.start, 0);
  if (!snapped.length || kept < Math.min(3, duration * 0.35)) return [{ start: 0, end: round3(snap(duration)) }];
  return snapped;
}

/** Map a span time to the trimmed output timeline, or null when that instant was cut. */
export function mapToOutput(time: number, keep: Range[]): number | null {
  let offset = 0;
  for (const range of keep) {
    if (time < range.start - 1e-6) return null;
    if (time <= range.end + 1e-6) return offset + (time - range.start);
    offset += range.end - range.start;
  }
  return null;
}

export function outputDuration(keep: Range[]): number {
  return round3(keep.reduce((sum, range) => sum + range.end - range.start, 0));
}

/** Re-time words onto the trimmed timeline; words that fell inside a cut pause are clamped to the cut. */
export function retimeWords(words: ReelWord[], keep: Range[]): ReelWord[] {
  const total = outputDuration(keep);
  const out: ReelWord[] = [];
  const nearest = (time: number): number => {
    const direct = mapToOutput(time, keep);
    if (direct !== null) return direct;
    let offset = 0;
    for (const range of keep) {
      if (time < range.start) return offset;
      offset += range.end - range.start;
    }
    return total;
  };
  for (const word of words) {
    const start = nearest(word.start);
    let end = nearest(word.end);
    if (end - start < 0.06) end = Math.min(total, start + 0.12);
    if (start >= total) continue;
    out.push({ word: word.word, start: round3(start), end: round3(end) });
  }
  // Keep the sequence monotone after clamping.
  for (let i = 1; i < out.length; i += 1) {
    if (out[i].start < out[i - 1].start) out[i].start = out[i - 1].start;
    if (out[i].end < out[i].start + 0.05) out[i].end = round3(Math.min(total, out[i].start + 0.05));
  }
  return out;
}

/**
 * The shot list on the output timeline. Every jump cut is a new shot; long shots are split on a word
 * boundary so the frame keeps moving. Levels alternate so neighbouring shots never share a framing.
 */
export function planShots(keep: Range[], words: ReelWord[], finish: ReelFinish): Shot[] {
  const pieces: Range[] = [];
  let offset = 0;
  for (const range of keep) {
    const length = range.end - range.start;
    pieces.push({ start: offset, end: offset + length });
    offset += length;
  }
  const split: Range[] = [];
  for (const piece of pieces) {
    let start = piece.start;
    while (piece.end - start > finish.maxShot * 1.35) {
      const target = start + finish.maxShot;
      const boundary = words
        .map((word) => word.start)
        .filter((time) => time > start + finish.maxShot * 0.55 && time < piece.end - 0.7)
        .sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
      const cut = round3(snap(boundary ?? target));
      if (cut <= start + 0.5 || cut >= piece.end - 0.5) break;
      split.push({ start, end: cut });
      start = cut;
    }
    split.push({ start, end: piece.end });
  }
  const cycle = finish.zoom.length >= 3 ? [0, 1, 0, 2] : finish.zoom.length === 2 ? [0, 1] : [0];
  return split.map((shot, index) => ({
    start: round3(shot.start),
    end: round3(shot.end),
    level: cycle[index % cycle.length],
  }));
}

// ---------------------------------------------------------------------------------------------
// Captions as ASS.
// ---------------------------------------------------------------------------------------------

export interface ReelFace {
  family: string;
  metrics: CaptionFontMetrics | null;
  /**
   * libass sizes a font so its ascent + descent fills \\fs, so one em renders at fs * emScale.
   * Measuring without it overestimates every width.
   */
  emScale: number;
}

export interface ReelFonts {
  /** Display face for bold captions and hook titles. */
  heavy: ReelFace;
  /** Text face for clean / minimal captions. */
  sans: ReelFace;
  /** Italic serif for editorial emphasis. */
  serif: ReelFace;
  /** Every caption face, by id, for a chosen font. */
  byId?: Partial<Record<CaptionFontId, ReelFace>>;
}

/** Width of text as libass will draw it at \\fs size. */
export function assTextWidth(text: string, size: number, face: ReelFace): number {
  return captionTextWidth(text, size * face.emScale, face.metrics);
}

/** unitsPerEm / (winAscent + winDescent), read from the OS/2 table; 0.82 when unreadable. */
export function fontEmScale(bytes: ArrayBuffer): number {
  try {
    const view = new DataView(bytes);
    const tables = view.getUint16(4, false);
    let head = -1;
    let os2 = -1;
    for (let i = 0; i < tables; i += 1) {
      const record = 12 + i * 16;
      const tag = String.fromCharCode(view.getUint8(record), view.getUint8(record + 1), view.getUint8(record + 2), view.getUint8(record + 3));
      const offset = view.getUint32(record + 8, false);
      if (tag === 'head') head = offset;
      if (tag === 'OS/2') os2 = offset;
    }
    if (head < 0 || os2 < 0) return 0.82;
    const upem = view.getUint16(head + 18, false);
    const ascent = view.getUint16(os2 + 74, false);
    const descent = view.getUint16(os2 + 76, false);
    const scale = upem / (ascent + descent);
    return Number.isFinite(scale) && scale > 0.4 && scale <= 1.2 ? scale : 0.82;
  } catch {
    return 0.82;
  }
}

interface CaptionSpec {
  font: 'heavy' | 'sans';
  size: number;
  uppercase: boolean;
  lowercase: boolean;
  outline: number;
  shadow: number;
  centerY: number;
  maxWidth: number;
  base: string;
  active: string | null;
  emphasis: string;
  box: boolean;
  pop: number;
  serifEmphasis: boolean;
  /** A chosen typeface that replaces the look's own. */
  face?: ReelFace;
}

function captionSpec(look: CaptionLook, accent: string): CaptionSpec {
  switch (look) {
    case 'box':
      return { font: 'heavy', size: 124, uppercase: true, lowercase: false, outline: 6, shadow: 3, centerY: 0.64, maxWidth: 900,
        base: '#FFFFFF', active: '#FFFFFF', emphasis: '#FFE14D', box: true, pop: 1.08, serifEmphasis: false };
    case 'clean':
      return { font: 'sans', size: 108, uppercase: false, lowercase: false, outline: 4, shadow: 4, centerY: 0.66, maxWidth: 880,
        base: '#FFFFFF', active: accent, emphasis: accent, box: false, pop: 1.06, serifEmphasis: false };
    case 'editorial':
      return { font: 'sans', size: 100, uppercase: false, lowercase: true, outline: 0, shadow: 5, centerY: 0.66, maxWidth: 900,
        base: '#FFFFFF', active: null, emphasis: '#F6D98B', box: false, pop: 1, serifEmphasis: true };
    case 'minimal':
      return { font: 'sans', size: 80, uppercase: false, lowercase: false, outline: 2, shadow: 4, centerY: 0.74, maxWidth: 900,
        base: '#FFFFFF', active: null, emphasis: '#FFFFFF', box: false, pop: 1, serifEmphasis: false };
    case 'bold':
    default:
      return { font: 'heavy', size: 136, uppercase: true, lowercase: false, outline: 9, shadow: 5, centerY: 0.64, maxWidth: 940,
        base: '#FFFFFF', active: '#FFE14D', emphasis: '#3BE58A', box: false, pop: 1.07, serifEmphasis: false };
  }
}

const STOP = new Set(('a an the and or but so to of in on at for with from by is are was were be been am i you he she it we they ' +
  'my your our their this that these those as if then than just really very not no yes do does did have has had will would can ' +
  'could should about into over out up down me him her them us its it\'s i\'m you\'re don\'t what when where who how why all').split(' '));

/** Words worth colouring: numbers, money, percentages, and long content words. At most one per group. */
export function isEmphasisWord(word: string): boolean {
  const bare = word.toLowerCase().replace(/[^\p{L}\p{N}$%']/gu, '');
  if (!bare || STOP.has(bare)) return false;
  if (/[\d$%]/.test(bare)) return true;
  return bare.replace(/'/g, '').length >= 7;
}

export function groupWords(words: ReelWord[], maxWords: number): ReelWord[][] {
  const groups: ReelWord[][] = [];
  let current: ReelWord[] = [];
  for (const word of words) {
    const gap = current.length ? word.start - current[current.length - 1].end : 0;
    if (current.length && (current.length >= maxWords || gap > 0.3)) {
      groups.push(current);
      current = [];
    }
    current.push(word);
    if (/[.!?]$/.test(word.word) || (/[,;:]$/.test(word.word) && current.length >= 2)) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

const hex6 = (value: string, fallback: string) => (/^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback).toUpperCase();
/** ASS colour: &HBBGGRR& */
export function assColour(value: string, fallback = '#FFFFFF'): string {
  const hex = hex6(value, fallback);
  return `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`;
}
function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}
const assEscape = (text: string) => text.replace(/\\/g, '＼').replace(/[{}]/g, '').replace(/\n/g, ' ');

/** Contrast-safe text colour to sit on a filled box. */
function inkOn(background: string): string {
  const hex = hex6(background, '#000000');
  const [r, g, b] = [1, 3, 5].map((o) => Number.parseInt(hex.slice(o, o + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#0B0B0F' : '#FFFFFF';
}

function roundedRect(width: number, height: number, radius: number): string {
  const w = Math.round(width);
  const h = Math.round(height);
  const r = Math.round(Math.min(radius, w / 2, h / 2));
  return `m ${r} 0 l ${w - r} 0 b ${w} 0 ${w} 0 ${w} ${r} l ${w} ${h - r} b ${w} ${h} ${w} ${h} ${w - r} ${h} ` +
    `l ${r} ${h} b 0 ${h} 0 ${h} 0 ${h - r} l 0 ${r} b 0 0 0 0 ${r} 0`;
}

interface PlacedWord { text: string; x: number; y: number; width: number; serif: boolean; emphasis: boolean; word: ReelWord }

function layoutGroup(group: ReelWord[], spec: CaptionSpec, fonts: ReelFonts, emphasisIndex: number): PlacedWord[] {
  const face = spec.face ?? (spec.font === 'heavy' ? fonts.heavy : fonts.sans);
  const items = group.map((word, index) => {
    let text = word.word.replace(/^[“"'(]+|[”"')]+$/g, '');
    if (spec.uppercase) text = text.toUpperCase();
    if (spec.lowercase) text = text.toLowerCase();
    if (spec.box || spec.font === 'heavy') text = text.replace(/[,.;:]+$/, '');
    const serif = spec.serifEmphasis && index === emphasisIndex;
    const size = serif ? spec.size * 1.18 : spec.size;
    const width = assTextWidth(text, size, serif ? fonts.serif : face) + (spec.box ? 0 : spec.outline);
    return { text, width, serif, emphasis: index === emphasisIndex, word, size };
  });
  const space = assTextWidth(' ', spec.size, face) + spec.size * (spec.box ? 0.2 : spec.pop > 1 ? 0.1 : 0.04);
  const lines: (typeof items)[] = [];
  let line: typeof items = [];
  let lineWidth = 0;
  for (const item of items) {
    const next = line.length ? lineWidth + space + item.width : item.width;
    if (line.length && next > spec.maxWidth) {
      lines.push(line);
      line = [item];
      lineWidth = item.width;
    } else {
      line.push(item);
      lineWidth = next;
    }
  }
  if (line.length) lines.push(line);
  const lineHeight = spec.size * (spec.box ? 1.06 : 0.96);
  const top = REEL_HEIGHT * spec.centerY - (lines.length * lineHeight) / 2 + lineHeight / 2;
  const placed: PlacedWord[] = [];
  lines.forEach((row, rowIndex) => {
    const width = row.reduce((sum, item, i) => sum + item.width + (i ? space : 0), 0);
    let x = REEL_WIDTH / 2 - width / 2;
    for (const item of row) {
      placed.push({ text: item.text, x: Math.round(x + item.width / 2), y: Math.round(top + rowIndex * lineHeight), width: item.width, serif: item.serif, emphasis: item.emphasis, word: item.word });
      x += item.width + space;
    }
  });
  return placed;
}

export interface CaptionsAssInput {
  words: ReelWord[];
  duration: number;
  finish: ReelFinish;
  accent: string;
  fonts: ReelFonts;
  hook?: string;
  /** Number cards. */
  callouts?: Callout[];
  /** Closing call to action text. */
  cta?: string | null;
}

/** When the closing call to action comes on, for a reel of this length. */
export function ctaStart(duration: number): number {
  return Math.max(duration * 0.55, duration - 2.6);
}

function boxHookFace(finish: ReelFinish, fonts: ReelFonts): ReelFace {
  return (finish.captionFont && fonts.byId?.[finish.captionFont]) || fonts.heavy;
}

export function hookLines(hook: string, finish: ReelFinish, fonts: ReelFonts): { lines: string[]; size: number } {
  const clean = hook
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/^["“'\s]+|["”'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return { lines: [], size: 0 };
  const words = clean.split(' ').slice(0, 11);
  const text = words.join(' ');
  const display = finish.hook === 'box' ? text.toUpperCase() : text;
  const fontScale = finish.hook === 'box' && finish.captionFont ? CAPTION_FONTS[finish.captionFont].scale : 1;
  const size = Math.round((finish.hook === 'box' ? (display.length > 40 ? 84 : 96) : 104) * fontScale);
  const hookFace = finish.hook === 'box' ? boxHookFace(finish, fonts) : fonts.serif;
  const maxWidth = 900;
  const lines: string[] = [];
  let line = '';
  for (const word of display.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && assTextWidth(next, size, hookFace) > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return { lines: lines.slice(0, 3), size };
}

/** One emphasised word in roughly every other caption group: numbers first, then long content words. */
export function pickEmphasis(groups: ReelWord[][]): Map<number, number> {
  const picks = new Map<number, number>();
  let budget = 0;
  groups.forEach((group, groupIndex) => {
    const candidates = group.map((word, index) => (isEmphasisWord(word.word) ? index : -1)).filter((i) => i >= 0);
    budget += 0.45;
    if (candidates.length && budget >= 1) {
      picks.set(groupIndex, candidates.sort((a, b) => group[b].word.length - group[a].word.length)[0]);
      budget -= 1;
    }
  });
  return picks;
}

/** Output-time moments of the emphasised words, for shake and pop accents. */
export function emphasisTimes(words: ReelWord[], finish: ReelFinish): number[] {
  if (finish.captionsOff) return [];
  const groups = groupWords(words, finish.maxWords);
  const picks = pickEmphasis(groups);
  return [...picks.entries()].map(([g, w]) => groups[g][w].start).sort((a, b) => a - b);
}

function captionEntrance(anim: CaptionAnim): string {
  switch (anim) {
    case 'pop': return '\\fscx82\\fscy82\\t(0,110,\\fscx100\\fscy100)';
    case 'bounce': return '\\fscx55\\fscy55\\t(0,100,\\fscx120\\fscy120)\\t(100,180,\\fscx92\\fscy92)\\t(180,240,\\fscx100\\fscy100)';
    case 'slide': return '\\alpha&HFF&\\t(0,180,\\alpha&H00&)';
    case 'fade': return '\\alpha&HFF&\\t(0,140,\\alpha&H00&)';
    default: return '';
  }
}

export function buildCaptionsAss(input: CaptionsAssInput): string {
  const { finish, fonts, duration } = input;
  const base = captionSpec(finish.captions, hex6(input.accent, '#FFD43B'));
  const spec: CaptionSpec = {
    ...base,
    size: Math.round(base.size * clamp(finish.captionScale ?? 1, 0.7, 1.4) * (finish.captionFont ? CAPTION_FONTS[finish.captionFont].scale : 1)),
    centerY: finish.captionPosition === 'top' ? 0.35 : finish.captionPosition === 'middle' ? 0.5 : finish.captionPosition === 'bottom' ? 0.72 : base.centerY,
    uppercase: finish.uppercase ?? base.uppercase,
    lowercase: finish.uppercase === undefined ? base.lowercase : false,
    base: finish.captionColor ? hex6(finish.captionColor, base.base) : base.base,
    face: finish.captionFont ? fonts.byId?.[finish.captionFont] : undefined,
  };
  if (spec.face && finish.captionFont !== 'playfair' && finish.captionFont !== 'dmserif') spec.serifEmphasis = false;
  const face = spec.face ?? (spec.font === 'heavy' ? fonts.heavy : fonts.sans);
  const anim: CaptionAnim = finish.captionAnim ?? (spec.pop > 1 ? 'pop' : 'fade');
  const events: string[] = [];
  const push = (layer: number, start: number, end: number, style: string, tags: string, text: string) => {
    const from = clamp(start, 0, duration);
    const to = clamp(end, 0, duration);
    if (to - from < 0.02) return;
    events.push(`Dialogue: ${layer},${assTime(from)},${assTime(to)},${style},,0,0,0,,{${tags}}${text}`);
  };

  // Hook title: the first beat of the reel, above the speaker's head.
  const hookEnd = Math.min(3.4, Math.max(1.6, duration * 0.28));
  if (input.hook && finish.hook !== 'none') {
    const { lines, size } = hookLines(input.hook, finish, fonts);
    const lineHeight = finish.hook === 'box' ? size * 1.08 : size * 0.98;
    const top = REEL_HEIGHT * 0.15;
    lines.forEach((line, index) => {
      const y = Math.round(top + index * lineHeight);
      const delay = index * 70;
      if (finish.hook === 'box') {
        const width = assTextWidth(line, size, boxHookFace(finish, fonts)) + size * 0.7;
        const height = size * 1.12;
        const anim = `\\fscx70\\fscy70\\t(${delay},${delay + 160},\\fscx104\\fscy104)\\t(${delay + 160},${delay + 240},\\fscx100\\fscy100)\\fad(0,160)`;
        push(5, 0.05, hookEnd, 'Hook', `\\an5\\pos(${REEL_WIDTH / 2},${y})\\p1\\bord0\\shad0\\1c&HFFFFFF&${anim}`, roundedRect(width, height, size * 0.28));
        push(6, 0.05, hookEnd, 'Hook', `\\an5\\pos(${REEL_WIDTH / 2},${y})\\fn${boxHookFace(finish, fonts).family}\\fs${size}\\1c&H0F0B0B&\\bord0\\shad0${anim}`, assEscape(line));
      } else {
        const anim = `\\alpha&HFF&\\t(${delay},${delay + 260},\\alpha&H00&)\\fad(0,240)`;
        push(6, 0.1, hookEnd + 0.3, 'HookSerif', `\\an5\\pos(${REEL_WIDTH / 2},${y})\\fs${size}${anim}`, assEscape(line));
      }
    });
  }

  const groups = finish.captionsOff ? [] : groupWords(input.words, finish.maxWords);
  const emphasis = pickEmphasis(groups);
  groups.forEach((group, groupIndex) => {
    const next = groups[groupIndex + 1];
    const start = group[0].start;
    const lastEnd = group[group.length - 1].end;
    const end = Math.min(next ? next[0].start : duration, Math.max(lastEnd + 0.22, start + 0.45), duration);
    if (end - start < 0.05) return;
    const emphasisIndex = emphasis.get(groupIndex) ?? -1;
    const placed = layoutGroup(group, spec, fonts, emphasisIndex);
    const entrance = captionEntrance(anim);

    placed.forEach((item) => {
      const fontTag = item.serif
        ? `\\fn${fonts.serif.family}\\fs${Math.round(spec.size * 1.18)}`
        : `\\fn${face.family}\\fs${spec.size}`;
      const restColour = item.emphasis ? spec.emphasis : spec.base;
      const pos = `\\an5\\pos(${item.x},${item.y})`;
      const wordStart = clamp(item.word.start, start, end);
      const wordEnd = clamp(Math.max(item.word.end, wordStart + 0.12), start, end);
      const hasActive = spec.active !== null && wordEnd > wordStart;
      // Before the word is spoken.
      const firstEnd = hasActive ? wordStart : end;
      // Each group rises (or slides) into place as it appears.
      const rise = anim === 'slide'
        ? `\\an5\\move(${item.x - Math.round(spec.size * 0.6)},${item.y},${item.x},${item.y},0,180)`
        : anim === 'bounce'
          ? `\\an5\\move(${item.x},${item.y + Math.round(spec.size * 0.5)},${item.x},${item.y},0,170)`
          : anim === 'pop'
            ? `\\an5\\move(${item.x},${item.y + Math.round(spec.size * 0.28)},${item.x},${item.y},0,150)`
            : pos;
      if (anim === 'typewriter') {
        // Words appear one at a time, as they are said, and stay.
        if (!hasActive) push(1, wordStart, end, 'Cap', `${pos}${fontTag}\\1c${assColour(restColour)}\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)`, assEscape(item.text));
      } else {
        push(1, start, firstEnd, 'Cap', `${rise}${fontTag}\\1c${assColour(restColour)}${entrance}`, assEscape(item.text));
      }
      if (!hasActive) return;
      // While it is spoken.
      const popTags = spec.pop > 1 && anim !== 'none'
        ? `\\fscx100\\fscy100\\t(0,80,\\fscx${Math.round(spec.pop * 100 + 4)}\\fscy${Math.round(spec.pop * 100 + 4)})\\t(80,160,\\fscx${Math.round(spec.pop * 100)}\\fscy${Math.round(spec.pop * 100)})`
        : '';
      if (spec.box) {
        const boxColour = item.emphasis ? spec.emphasis : hex6(input.accent, REEL_ACCENT);
        const width = item.width + spec.size * 0.34;
        const height = spec.size * 1.0;
        push(2, wordStart, wordEnd, 'Cap', `${pos}\\p1\\bord0\\shad0\\1c${assColour(boxColour)}${popTags}`, roundedRect(width, height, spec.size * 0.2));
        push(3, wordStart, wordEnd, 'Cap', `${pos}${fontTag}\\bord0\\shad0\\1c${assColour(inkOn(boxColour))}${popTags}`, assEscape(item.text));
      } else {
        const activeColour = item.emphasis ? spec.emphasis : spec.active!;
        push(3, wordStart, wordEnd, 'Cap', `${pos}${fontTag}\\1c${assColour(activeColour)}${popTags}`, assEscape(item.text));
      }
      // After it is spoken.
      push(1, wordEnd, end, 'Cap', `${pos}${fontTag}\\1c${assColour(restColour)}`, assEscape(item.text));
    });
  });

  // Number callouts: a card that bursts in above the captions.
  for (const c of input.callouts ?? []) {
    const size = 112;
    const text = c.text;
    const width = assTextWidth(text, size, fonts.heavy) + size * 0.8;
    const height = size * 1.2;
    const y = Math.round(REEL_HEIGHT * (finish.captionPosition === 'top' ? 0.62 : 0.25));
    const bg = hex6(input.accent, REEL_ACCENT);
    const anim = '\\fscx40\\fscy40\\frz-8\\t(0,140,\\fscx112\\fscy112\\frz3)\\t(140,230,\\fscx100\\fscy100\\frz0)\\fad(0,180)';
    push(7, c.t, c.t + 1.4, 'Hook', `\\an5\\pos(${REEL_WIDTH / 2},${y})\\p1\\bord0\\shad0\\1c${assColour(bg)}${anim}`, roundedRect(width, height, size * 0.26));
    push(8, c.t, c.t + 1.4, 'Hook', `\\an5\\pos(${REEL_WIDTH / 2},${y})\\fn${fonts.heavy.family}\\fs${size}\\bord0\\shad0\\1c${assColour(inkOn(bg))}${anim}`, assEscape(text));
  }
  // Closing call to action: a white pill that pops in for the last beat.
  if (input.cta) {
    const text = input.cta.toUpperCase();
    const size = 78;
    const width = assTextWidth(text, size, fonts.heavy) + size * 1.1;
    const height = size * 1.6;
    const y = Math.round(REEL_HEIGHT * 0.84);
    const from = ctaStart(duration);
    const anim = '\\fscx60\\fscy60\\t(0,160,\\fscx106\\fscy106)\\t(160,260,\\fscx100\\fscy100)';
    push(9, from, duration, 'Hook', `\\an5\\pos(${REEL_WIDTH / 2 - 80},${y})\\p1\\bord0\\shad0\\1c&HFFFFFF&${anim}`, roundedRect(width, height, height / 2));
    push(10, from, duration, 'Hook', `\\an5\\pos(${REEL_WIDTH / 2 - 80},${y})\\fn${fonts.heavy.family}\\fs${size}\\bord0\\shad0\\1c&H0F0B0B&${anim}`, assEscape(text));
  }

  const shadowColour = '&H70000000';
  const style = (name: string, font: string, size: number, outline: number, shadow: number, borderColour = '&H00000000') =>
    `Style: ${name},${font},${size},&H00FFFFFF,&H00FFFFFF,${borderColour},${shadowColour},0,0,0,0,100,100,0,0,1,${outline},${shadow},5,0,0,0,1`;
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${REEL_WIDTH}`,
    `PlayResY: ${REEL_HEIGHT}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style('Cap', face.family, spec.size, spec.outline, spec.shadow, '&H00000000'),
    style('Hook', fonts.heavy.family, 66, 0, 0),
    style('HookSerif', fonts.serif.family, 76, 0, 5),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\r\n');
}

// ---------------------------------------------------------------------------------------------
// Filtergraph.
// ---------------------------------------------------------------------------------------------

export interface GraphInput {
  keep: Range[];
  shots: Shot[];
  finish: ReelFinish;
  accent: string;
  duration: number;
  source: { width: number; height: number; hasAudio: boolean };
  /** Input indexes. */
  musicInput: number | null;
  sfxInput: number | null;
  /** Output-time moments that get a whoosh. */
  whooshes: number[];
  /** Output-time flash cuts. */
  flashes: number[];
  /** Output-time RGB-split glitch hits. */
  glitches?: number[];
  /** Output-time blur-through hits. */
  blurs?: number[];
  /** Output-time zoom transitions. */
  zoomHits?: number[];
  /** Sticker overlays: input index, when, where (centre, output pixels) and size. */
  stickers?: { input: number; t: number; x: number; y: number; size: number; hold: number }[];
  /** Output-time camera-shake hits (emphasised words). */
  shakes?: number[];
  /** Output-time pop sounds and the input that carries the pop. */
  pops?: number[];
  popInput?: number | null;
  captionsFile: string | null;
  /** Speaker position across a landscape frame; crops full-screen around it when set. */
  subjectX?: number | null;
  /** Output size; defaults to 1080x1920. */
  size?: ReelSize;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
const t3 = (value: number) => value.toFixed(3);

/**
 * The camera's zoom over the reel, as one FFmpeg expression of the output time `it`.
 * Each shot sits at its level and drifts 3.5% in or out; a change of level eases over 0.16s with a
 * smoothstep instead of snapping; a zoom transition starts 14% in and settles over a quarter second.
 */
export function zoomExpression(shots: Shot[], finish: ReelFinish, zoomHits: number[] = []): string {
  const levels = finish.zoom;
  const drift = finish.motion === false ? 0 : 0.035;
  const ease = 0.16;
  const terms: string[] = [];
  let prevEnd = levels[shots[0]?.level ?? 0] ?? 1;
  shots.forEach((shot, i) => {
    const L = levels[shot.level] ?? 1;
    const len = Math.max(0.2, shot.end - shot.start);
    const inward = i % 2 === 0;
    const a = inward ? L : L * (1 + drift);
    const b = inward ? L * (1 + drift) : L;
    const p = `(it-${t3(shot.start)})`;
    const base = `(${a.toFixed(4)}+${(b - a).toFixed(4)}*${p}/${t3(len)})`;
    const gap = prevEnd - a;
    let z = base;
    if (i > 0 && Math.abs(gap) > 0.004) {
      const u = `clip(${p}/${ease},0,1)`;
      z = `(${base}+${gap.toFixed(4)}*(1-${u}*${u}*(3-2*${u})))`;
    }
    if (zoomHits.some((t) => Math.abs(t - shot.start) < FRAME)) {
      z = `${z}*(1+0.14*pow(max(0,1-${p}/0.26),2))`;
    }
    terms.push(`gte(it,${t3(shot.start)})*lt(it,${t3(i === shots.length - 1 ? shot.end + 10 : shot.end)})*${z}`);
    prevEnd = b;
  });
  return terms.length ? `max(1,${terms.join('+')})` : '1';
}

export interface ReelGraph {
  /** Picture only: reads [0:v]. */
  videoGraph: string;
  /** Sound only: reads [0:a], plus the music and SFX inputs. */
  audioGraph: string;
  /** Both, for a single-pass render. */
  graph: string;
  videoLabel: string;
  audioLabel: string;
}

/**
 * The picture and the sound are separate graphs so they can render in separate passes: in one pass the
 * audio chain's look-ahead (loudnorm, the sidechain) made FFmpeg queue hundreds of decoded frames, which
 * took a 512 MB server down mid-render.
 */
export function buildFilterGraph(input: GraphInput): ReelGraph {
  const { finish, keep, shots, duration } = input;
  const W = input.size?.width ?? REEL_WIDTH;
  const H = input.size?.height ?? REEL_HEIGHT;
  const barH = Math.max(6, Math.round(H / 192));
  const parts: string[] = [];
  const keepExpr = keep.map((r) => `between(t,${t3(r.start)},${t3(r.end - FRAME / 2)})`).join('+');
  const landscape = input.source.width / Math.max(1, input.source.height) > 1.15;

  parts.push(`[0:v]fps=${REEL_FPS},select='${keepExpr}',setpts=N/${REEL_FPS}/TB,setsar=1[kept]`);

  // One continuous camera: every shot eases into its framing and keeps drifting, and zoom
  // transitions settle in from a punch. Rendered by zoompan on a 2x frame so slow moves stay smooth.
  const zExpr = finish.zoom.length > 1 || finish.motion ? zoomExpression(shots, finish, input.zoomHits ?? []) : null;
  const zoomStage = (inLabel: string, width: number, height: number, outLabel: string) => {
    if (!zExpr) {
      parts.push(`[${inLabel}]null[${outLabel}]`);
      return;
    }
    parts.push(
      `[${inLabel}]scale=${even(width * 2)}:${even(height * 2)}:flags=bicubic,` +
      `zoompan=z='${zExpr}':x='iw/2-iw/zoom/2':y='(ih-ih/zoom)*0.42':d=1:s=${width}x${height}:fps=${REEL_FPS},setsar=1[${outLabel}]`
    );
  };

  if (landscape && typeof input.subjectX === 'number') {
    // Full-bleed vertical crop that follows the speaker, the way an editor reframes a wide talking shot.
    const scaledW = even((H * input.source.width) / input.source.height);
    const x = Math.round(clamp(input.subjectX * scaledW - W / 2, 0, scaledW - W));
    parts.push(`[kept]scale=${scaledW}:${H}:flags=lanczos,crop=${W}:${H}:${x}:0,setsar=1[base]`);
    zoomStage('base', W, H, 'framed');
  } else if (landscape) {
    const fgH = even((W * input.source.height) / input.source.width);
    parts.push(`[kept]split=2[bgs][fgs]`);
    parts.push(`[bgs]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=12:2,scale=${W}:${H},eq=brightness=-0.14:saturation=0.85,setsar=1[bg]`);
    parts.push(`[fgs]scale=${W}:${fgH}:flags=lanczos,setsar=1[fg0]`);
    zoomStage('fg0', W, fgH, 'fg');
    parts.push(`[bg][fg]overlay=0:${Math.round((H - fgH) / 2 - H * 0.06)}[framed]`);
  } else {
    parts.push(`[kept]scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}:(iw-ow)/2:(ih-oh)*0.42,setsar=1[base]`);
    zoomStage('base', W, H, 'framed');
  }

  const finishing: string[] = [];
  if (input.shakes?.length) {
    const on = input.shakes.map((t) => `between(t,${t3(t)},${t3(t + 0.22)})`).join('+');
    const m = Math.max(8, Math.round(W / 60));
    finishing.push(
      `crop=${W - 2 * m}:${H - 2 * m}:x='${m}+${m - 2}*sin(t*95)*(${on})':y='${m}+${m - 3}*cos(t*71)*(${on})'`,
      `scale=${W}:${H}`,
      'setsar=1'
    );
  }
  finishing.push(finish.grade);
  if (finish.vignette) finishing.push('vignette=angle=PI/4.6');
  if (finish.grain) finishing.push('noise=alls=10:allf=t');
  if (input.glitches?.length) {
    const on = input.glitches.map((t) => `between(t,${t3(t)},${t3(t + 4 * FRAME)})`).join('+');
    const shift = Math.max(6, Math.round(W / 70));
    finishing.push(`rgbashift=rh=-${shift}:bh=${shift}:gv=${Math.round(shift / 2)}:enable='${on}'`);
  }
  if (finish.letterbox) {
    const bar = even(H * 0.085);
    finishing.push(`drawbox=x=0:y=0:w=iw:h=${bar}:color=black:t=fill`, `drawbox=x=0:y=ih-${bar}:w=iw:h=${bar}:color=black:t=fill`);
  }
  if (input.blurs?.length) {
    finishing.push(`gblur=sigma=${Math.round(W / 60)}:enable='${input.blurs.map((t) => `between(t,${t3(t - 2 * FRAME)},${t3(t + 3 * FRAME)})`).join('+')}'`);
  }
  // Stickers sit on the graded picture, under the captions.
  if (input.stickers?.length) {
    parts.push(`[framed]${finishing.join(',')}[fx0]`);
    finishing.length = 0;
    finishing.push('null');
    input.stickers.forEach((st, i) => {
      const T = t3(st.t);
      const p = `(t-${T})`;
      // Pop in to 115%, settle to 100%, shrink away at the end.
      const k = `if(lt(${p},0.14),0.2+${p}/0.14*0.95,if(lt(${p},0.26),1.15-(${p}-0.14)/0.12*0.15,if(gt(${p},${t3(st.hold - 0.16)}),max(0.05,1-(${p}-${t3(st.hold - 0.16)})/0.16),1)))`;
      parts.push(`[${st.input}:v]format=rgba,scale=w='max(4,${st.size}*${k})':h='max(4,${st.size}*${k})':eval=frame[st${i}]`);
      parts.push(`[fx${i}][st${i}]overlay=x='${st.x}-w/2':y='${st.y}-h/2+${Math.round(st.size * 0.04)}*sin(${p}*7)':eof_action=pass:format=auto[fx${i + 1}]`);
    });
    parts.push(`[fx${input.stickers.length}]null[framed2]`);
  }
  if (input.flashes.length) {
    finishing.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.55:t=fill:enable='${input.flashes.map((t) => `between(t,${t3(t)},${t3(t + 2 * FRAME)})`).join('+')}'`);
  }
  if (input.captionsFile) finishing.push(`subtitles=filename=${input.captionsFile}:fontsdir=fonts`);
  parts.push(`[${input.stickers?.length ? 'framed2' : 'framed'}]${finishing.join(',')}[graded]`);
  if (finish.progressBar) {
    parts.push(`color=c=${hex6(input.accent, '#FFD43B').replace('#', '0x')}:s=${W}x${barH}:r=${REEL_FPS}:d=${t3(duration + 1)}[bar]`);
    parts.push(`[graded][bar]overlay=x='-W+W*t/${t3(duration)}':y=H-${barH}:shortest=1,format=yuv420p[vout]`);
  } else {
    parts.push(`[graded]format=yuv420p[vout]`);
  }

  const videoParts = parts.splice(0, parts.length);

  // Audio.
  const fmt = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
  const mixInputs: string[] = [];
  if (input.source.hasAudio) {
    // Each kept piece fades in and out over a few milliseconds, so a cut never clicks or pops.
    if (keep.length > 1) {
      parts.push(`[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=mono,asplit=${keep.length}${keep.map((_, i) => `[as${i}]`).join('')}`);
      keep.forEach((r, i) => {
        const len = r.end - r.start;
        const f = Math.min(0.012, len / 4);
        parts.push(`[as${i}]atrim=start=${t3(r.start)}:end=${t3(r.end)},asetpts=PTS-STARTPTS,afade=t=in:d=${f.toFixed(4)},afade=t=out:st=${(len - f).toFixed(4)}:d=${f.toFixed(4)}[ac${i}]`);
      });
      parts.push(`${keep.map((_, i) => `[ac${i}]`).join('')}concat=n=${keep.length}:v=0:a=1[acut]`);
    } else {
      parts.push(`[0:a]atrim=start=${t3(keep[0]?.start ?? 0)}:end=${t3(keep[0]?.end ?? duration)},asetpts=PTS-STARTPTS[acut]`);
    }
    parts.push(`[acut]${fmt},afftdn=nr=12:nf=-32:tn=1,highpass=f=75,lowpass=f=15000,acompressor=threshold=0.08:ratio=3:attack=8:release=160:makeup=1.6,loudnorm=I=-14:TP=-1.5:LRA=9,aresample=48000,${fmt}[voicefull]`);
    if (input.musicInput !== null) parts.push(`[voicefull]asplit=2[voice][sc]`);
    else parts.push(`[voicefull]anull[voice]`);
    mixInputs.push('[voice]');
  }
  if (input.musicInput !== null) {
    const fadeOut = Math.max(0, duration - 1.6);
    const gain = input.source.hasAudio ? Math.max(0.05, finish.musicGain * 2.2) : 0.55;
    parts.push(`[${input.musicInput}:a]atrim=0:${t3(duration + 0.5)},asetpts=PTS-STARTPTS,${fmt},volume=${gain.toFixed(3)},afade=t=in:d=0.5,afade=t=out:st=${t3(fadeOut)}:d=1.6[musraw]`);
    if (input.source.hasAudio) {
      parts.push(`[musraw][sc]sidechaincompress=threshold=0.03:ratio=9:attack=20:release=420:makeup=1[mus]`);
    } else {
      parts.push(`[musraw]anull[mus]`);
    }
    mixInputs.push('[mus]');
  }
  if (input.popInput != null && input.pops?.length) {
    const pops = input.pops;
    parts.push(`[${input.popInput}:a]${fmt},volume=0.22,asplit=${pops.length}${pops.map((_, i) => `[p${i}]`).join('')}`);
    pops.forEach((time, i) => {
      const delay = Math.max(0, Math.round(time * 1000));
      parts.push(`[p${i}]adelay=${delay}|${delay}[pd${i}]`);
      mixInputs.push(`[pd${i}]`);
    });
  }
  if (input.sfxInput !== null && input.whooshes.length) {
    parts.push(`[${input.sfxInput}:a]${fmt},volume=0.32,asplit=${input.whooshes.length}${input.whooshes.map((_, i) => `[w${i}]`).join('')}`);
    input.whooshes.forEach((time, i) => {
      const delay = Math.max(0, Math.round((time - 0.12) * 1000));
      parts.push(`[w${i}]adelay=${delay}|${delay}[wd${i}]`);
      mixInputs.push(`[wd${i}]`);
    });
  }
  if (!mixInputs.length) {
    parts.push(`anullsrc=r=48000:cl=stereo,atrim=0:${t3(duration)}[aout]`);
  } else if (mixInputs.length === 1) {
    parts.push(`${mixInputs[0]}atrim=0:${t3(duration)},alimiter=limit=0.95[aout]`);
  } else {
    parts.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:normalize=0:duration=longest,atrim=0:${t3(duration)},alimiter=limit=0.95[aout]`);
  }

  const videoGraph = videoParts.join(';\n');
  const audioGraph = parts.join(';\n');
  return { videoGraph, audioGraph, graph: `${videoGraph};\n${audioGraph}`, videoLabel: '[vout]', audioLabel: '[aout]' };
}

// ---------------------------------------------------------------------------------------------
// Captions files for the finished reel (re-timed to the trimmed cut).
// ---------------------------------------------------------------------------------------------

export function cuesForOutput(cues: TimedText[], keep: Range[], removed: Range[] = []): TimedText[] {
  const total = outputDuration(keep);
  const out: TimedText[] = [];
  for (const cue of cues) {
    const spoken = wordsOutsideCuts(wordsFromCues([cue]), removed);
    const words = retimeWords(spoken, keep);
    if (!words.length) continue;
    const start = words[0].start;
    const end = Math.min(total, Math.max(words[words.length - 1].end, start + 0.3));
    const text = spoken.length === wordsFromCues([cue]).length ? cue.text : spoken.map((w) => w.word).join(' ');
    out.push({ start: round3(start), end: round3(end), text });
  }
  return out;
}

export function srtFrom(cues: TimedText[]): string {
  return cues.map((cue, i) => `${i + 1}\n${srtTimestamp(cue.start)} --> ${srtTimestamp(cue.end)}\n${cue.text}\n`).join('\n');
}

export function vttFrom(cues: TimedText[]): string {
  if (!cues.length) return '';
  return `WEBVTT\n\n${cues.map((cue, i) => `${i + 1}\n${vttTimestamp(cue.start)} --> ${vttTimestamp(cue.end)}\n${cue.text}`).join('\n\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// Running FFmpeg.
// ---------------------------------------------------------------------------------------------

function run(args: string[], options: { cwd?: string; timeoutMs: number; onStdout?: (text: string) => void }): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(args[0], args.slice(1), { cwd: options.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs);
    timer.unref();
    child.stdout?.on('data', (buf: Buffer) => options.onStdout?.(buf.toString('utf8')));
    child.stderr?.on('data', (buf: Buffer) => {
      stderr = (stderr + buf.toString('utf8')).slice(-200_000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

export interface ProbedSource { width: number; height: number; hasAudio: boolean; duration: number }

export async function probeSource(sourcePath: string): Promise<ProbedSource> {
  const { stderr } = await run(['ffmpeg', '-hide_banner', '-i', sourcePath], { timeoutMs: 20_000 });
  const video = /Stream .*Video:.*?(\d{2,5})x(\d{2,5})/.exec(stderr);
  let width = video ? Number(video[1]) : 1080;
  let height = video ? Number(video[2]) : 1920;
  // Phones store portrait video as landscape pixels plus a rotation tag.
  if (/rotate\s*:\s*-?(90|270)|rotation of -?(90|270)/i.test(stderr)) [width, height] = [height, width];
  const duration = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(stderr);
  return {
    width,
    height,
    hasAudio: /Stream .*: Audio:/i.test(stderr),
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0,
  };
}

export async function detectSilences(sourcePath: string, start: number, duration: number): Promise<Range[]> {
  const span = ['-ss', t3(start), '-t', t3(duration), '-i', sourcePath, '-vn'];
  const loud = await run(['ffmpeg', '-hide_banner', '-nostdin', ...span, '-af', 'volumedetect', '-f', 'null', '-'], { timeoutMs: 120_000 });
  const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(loud.stderr);
  const threshold = clamp(mean ? Number(mean[1]) - 13 : -38, -50, -24);
  const result = await run(
    ['ffmpeg', '-hide_banner', '-nostdin', ...span, '-af', `silencedetect=noise=${threshold.toFixed(1)}dB:d=0.18`, '-f', 'null', '-'],
    { timeoutMs: 120_000 }
  );
  return parseSilences(result.stderr, duration);
}

const FONT_DIR = path.join(process.cwd(), 'public', 'fonts', 'reel');
const MUSIC_DIR = path.join(process.cwd(), 'public', 'audio', 'bgm');
const STICKER_DIR = path.join(process.cwd(), 'public', 'stickers');
const FONT_FILES = {
  heavy: 'Montserrat_900Black.ttf',
  sans: 'Inter_800ExtraBold.ttf',
  serif: 'PlayfairDisplay_700Bold_Italic.ttf',
} as const;

async function loadFonts(): Promise<ReelFonts> {
  const read = async (file: string, family: string) => {
    try {
      const bytes = await fs.promises.readFile(path.join(FONT_DIR, file));
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return { family, metrics: readCaptionFontMetrics(buffer), emScale: fontEmScale(buffer) };
    } catch {
      return { family, metrics: null, emScale: 0.82 };
    }
  };
  const byId: Partial<Record<CaptionFontId, ReelFace>> = {};
  for (const [id, font] of Object.entries(CAPTION_FONTS) as [CaptionFontId, (typeof CAPTION_FONTS)[CaptionFontId]][]) {
    byId[id] = await read(font.file, font.family);
  }
  return {
    heavy: byId.montserrat!,
    sans: byId.inter!,
    serif: byId.playfair!,
    byId,
  };
}

export interface ComposeReelInput {
  sourcePath: string;
  outputPath: string;
  span: Range;
  /** Span-relative cues. */
  cues: TimedText[];
  styleId: string;
  accent?: string;
  hook?: string;
  music?: boolean;
  /** AI edits layered on the style. */
  tweaks?: import('./reelTweaks.js').ReelTweaks;
  /** Cut retakes, filler words and stutters (default on). */
  cleanup?: boolean;
  /**
   * Where the speaker sits across a landscape frame (0 left, 1 right). When set, the reel crops
   * full-screen around them instead of placing the wide shot on a blurred backdrop.
   */
  subjectX?: number | null;
  onProgress?: (fraction: number) => void;
}

export interface EditReport {
  pauses: number;
  fillers: number;
  stutters: number;
  retakes: number;
  reframed: boolean;
  stickers?: number;
  callouts?: number;
  cta?: string | null;
}

export interface ComposeReelResult {
  bytes: number;
  width: number;
  height: number;
  duration: number;
  shots: number;
  removedSeconds: number;
  srt: string;
  vtt: string;
  cues: TimedText[];
  report: EditReport;
}

export async function composeReel(input: ComposeReelInput): Promise<ComposeReelResult> {
  const { applyTweaks } = await import('./reelTweaks.js');
  const tweaks = input.tweaks ?? {};
  const finish = applyTweaks(reelFinish(input.styleId), tweaks);
  const accent = hex6(tweaks.accent || input.accent || '', finish.captions === 'clean' ? '#FFD43B' : REEL_ACCENT);
  const hook = tweaks.hook !== undefined ? tweaks.hook : input.hook;
  const wantMusic = tweaks.music !== undefined ? tweaks.music : input.music !== false;
  const spanDuration = round3(input.span.end - input.span.start);
  const source = await probeSource(input.sourcePath);
  const silences = source.hasAudio && finish.minSilence > 0
    ? await detectSilences(input.sourcePath, input.span.start, spanDuration).catch(() => [])
    : [];
  const spanWords = wordsFromCues(input.cues);
  const wantCleanup = tweaks.cleanup !== undefined ? tweaks.cleanup : input.cleanup !== false;
  const cleanup: CleanupPlan = wantCleanup && spanWords.length
    ? planCleanup(spanWords, silences, spanDuration)
    : { cuts: [], fillers: 0, stutters: 0, retakes: 0 };
  const keep = keepRanges(spanDuration, silences, finish.minSilence, cleanup.cuts);
  const duration = outputDuration(keep);
  const words = retimeWords(wordsOutsideCuts(spanWords, cleanup.cuts), keep);
  const pauses = finish.minSilence > 0 ? silences.filter((r) => r.end - r.start >= finish.minSilence).length : 0;
  const subjectX = typeof input.subjectX === 'number' && Number.isFinite(input.subjectX) ? clamp(input.subjectX, 0, 1) : null;
  const shots = planShots(keep, words, finish);
  const cuts = shots.slice(1).map((shot) => shot.start);
  const flashes = finish.flashCuts ? cuts.filter((_, i) => i % 3 === 1) : [];
  const glitches = finish.glitchCuts ? cuts.filter((_, i) => i % 3 === 0) : [];
  const blurs = finish.blurCuts ? cuts.filter((_, i) => i % 3 === 2) : [];
  const zoomHits = finish.zoomCuts ? cuts.filter((_, i) => i % 2 === 0 && !flashes.includes(cuts[i]) && !glitches.includes(cuts[i])) : [];
  const whooshes = [...(finish.hook === 'box' && hook ? [0.12] : []), ...flashes, ...glitches, ...blurs, ...zoomHits].sort((x, y) => x - y);
  // The finishing layer: stickers on the words that earn them, number cards, and a closing CTA.
  const cta = finish.cta && !finish.captionsOff && duration >= 6 ? finish.cta : null;
  const ctaAt = cta ? ctaStart(duration) : duration;
  const afterHook = hook && finish.hook !== 'none' ? Math.min(3.4, Math.max(1.6, duration * 0.28)) : 0.8;
  const callouts = finish.callouts ? planCallouts(words, duration, { from: afterHook, until: ctaAt - 0.6 }) : [];
  const stickerPlan = finish.stickers && finish.stickers !== 'off'
    ? planStickers(words, duration, { density: finish.stickers, from: afterHook, until: ctaAt })
        .filter((st) => !callouts.some((c) => Math.abs(c.t - st.t) < 1.6))
    : [];
  const accents = emphasisTimes(words, finish).filter((t) => t > 0.4 && t < duration - 0.3).slice(0, 10);
  const shakes = finish.shake ? accents : [];
  const pops = [...(finish.emphasisSfx ? accents : []), ...stickerPlan.map((st) => st.t), ...callouts.map((c) => c.t), ...(cta ? [ctaAt] : [])]
    .sort((a, b) => a - b)
    .filter((t, i, all) => i === 0 || t - all[i - 1] > 0.3);
  const fonts = await loadFonts();
  const outputCues = cuesForOutput(input.cues, keep, cleanup.cuts);

  const size = reelSize();
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kontentos-reel-'));
  let started = false;
  try {
    await fs.promises.mkdir(path.join(tempDir, 'fonts'));
    for (const file of new Set([...Object.values(FONT_FILES), ...Object.values(CAPTION_FONTS).map((f) => f.file)])) {
      await fs.promises.copyFile(path.join(FONT_DIR, file), path.join(tempDir, 'fonts', file)).catch(() => undefined);
    }
    const ass = buildCaptionsAss({ words, duration, finish, accent, fonts, hook, callouts, cta });
    await fs.promises.writeFile(path.join(tempDir, 'captions.ass'), ass, 'utf8');

    const span = ['-ss', t3(input.span.start), '-t', t3(spanDuration)];
    const audioArgs = ['ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', ...span, '-vn', '-i', input.sourcePath];
    let nextInput = 1;
    let musicInput: number | null = null;
    const musicPath = path.join(MUSIC_DIR, finish.music);
    if (wantMusic && fs.existsSync(musicPath)) {
      audioArgs.push('-stream_loop', '-1', '-i', musicPath);
      musicInput = nextInput++;
    }
    let sfxInput: number | null = null;
    if (whooshes.length) {
      await fs.promises.writeFile(path.join(tempDir, 'whoosh.wav'), generateSyntheticSfxWav('whoosh'));
      audioArgs.push('-i', 'whoosh.wav');
      sfxInput = nextInput++;
    }
    let popInput: number | null = null;
    if (pops.length) {
      await fs.promises.writeFile(path.join(tempDir, 'pop.wav'), generateSyntheticSfxWav('pop'));
      audioArgs.push('-i', 'pop.wav');
      popInput = nextInput++;
    }
    // Sticker images ride in as extra inputs of the picture pass, each only for its own moment.
    const W = size.width;
    const H = size.height;
    const stickerArgs: string[] = [];
    const stickerInputs: NonNullable<GraphInput['stickers']> = [];
    const stickerSize = Math.round(W * 0.3);
    const stickerY = Math.round(H * (finish.captionPosition === 'top' ? 0.58 : 0.4));
    const placed = stickerPlan.map((st) => ({ name: st.name, t: st.t, x: Math.round(W * (st.side === 'right' ? 0.74 : 0.26)), y: stickerY, size: stickerSize, hold: 1.5 }));
    if (cta) {
      const pillRight = (REEL_WIDTH / 2 - 80 + (assTextWidth(cta.toUpperCase(), 78, fonts.heavy) + 86) / 2) / REEL_WIDTH;
      const ctaSize = Math.round(W * 0.2);
      placed.push({ name: 'pointdown', t: ctaAt + 0.12, x: Math.min(Math.round(W * 0.92), Math.round(pillRight * W + ctaSize * 0.55)), y: Math.round(H * 0.84), size: ctaSize, hold: Math.max(0.6, duration - ctaAt - 0.12) });
    }
    for (const st of placed) {
      const file = path.join(STICKER_DIR, `${st.name}.png`);
      if (!fs.existsSync(file)) continue;
      stickerArgs.push('-itsoffset', t3(st.t), '-loop', '1', '-framerate', String(REEL_FPS), '-t', t3(st.hold), '-i', file);
      stickerInputs.push({ input: 2 + stickerInputs.length, t: st.t, x: st.x, y: st.y, size: st.size, hold: st.hold });
    }
    const graph = buildFilterGraph({
      keep, shots, finish, accent, duration, source, musicInput, sfxInput, whooshes, flashes, glitches,
      shakes, pops, popInput, subjectX, blurs, zoomHits, stickers: stickerInputs,
      captionsFile: 'captions.ass', size,
    });
    await fs.promises.writeFile(path.join(tempDir, 'audio.txt'), graph.audioGraph, 'utf8');
    await fs.promises.writeFile(path.join(tempDir, 'video.txt'), graph.videoGraph, 'utf8');
    await fs.promises.mkdir(path.dirname(input.outputPath), { recursive: true });

    // Pass 1: the soundtrack, small and fast.
    audioArgs.push('-filter_complex_script', 'audio.txt', '-map', graph.audioLabel, '-t', t3(duration), '-c:a', 'pcm_s16le', '-y', 'mix.wav');
    const audio = await run(audioArgs, { cwd: tempDir, timeoutMs: RENDER_DEADLINE_MS / 3 });
    if (audio.code !== 0) {
      const detail = audio.stderr.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
      throw new Error(`The soundtrack could not be mixed${detail ? `: ${detail}` : '.'}`);
    }

    // Pass 2: the picture, muxed with the finished soundtrack. Threads and look-ahead are capped so a
    // small server's memory holds; REEL_THREADS / REEL_PRESET tune it for bigger machines.
    const threads = String(Math.max(1, Math.min(8, Number(process.env.REEL_THREADS) || 2)));
    const args = ['ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1',
      ...span, '-an', '-i', input.sourcePath, '-i', 'mix.wav', ...stickerArgs,
      '-filter_complex_script', 'video.txt',
      '-map', graph.videoLabel, '-map', '1:a',
      '-t', t3(duration),
      '-c:v', 'libx264', '-preset', process.env.REEL_PRESET || 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-profile:v', 'high', '-r', String(REEL_FPS), '-threads', threads, '-x264-params', 'rc-lookahead=10',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
      '-movflags', '+faststart', '-y', input.outputPath,
    ];
    started = true;
    let progressText = '';
    const result = await run(args, {
      cwd: tempDir,
      timeoutMs: RENDER_DEADLINE_MS,
      onStdout: (text) => {
        progressText = (progressText + text).slice(-2000);
        const matches = [...progressText.matchAll(/out_time_us=(\d+)/g)];
        const micro = matches.length ? Number(matches[matches.length - 1][1]) : NaN;
        if (Number.isFinite(micro)) input.onProgress?.(clamp(micro / 1e6 / duration, 0, 0.99));
      },
    });
    if (result.code !== 0) {
      const detail = result.stderr.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
      throw new Error(`The reel render stopped${result.code === null ? ' at its time limit' : ` (code ${result.code})`}${detail ? `: ${detail}` : '.'}`);
    }
    const stat = await fs.promises.stat(input.outputPath);
    if (!stat.size) throw new Error('FFmpeg finished without writing a reel.');
    input.onProgress?.(1);
    return {
      bytes: stat.size,
      width: size.width,
      height: size.height,
      duration,
      shots: shots.length,
      removedSeconds: round3(spanDuration - duration),
      srt: srtFrom(outputCues),
      vtt: vttFrom(outputCues),
      cues: outputCues,
      report: {
        pauses,
        fillers: cleanup.fillers,
        stutters: cleanup.stutters,
        retakes: cleanup.retakes,
        reframed: subjectX !== null && source.width / Math.max(1, source.height) > 1.15,
        stickers: stickerInputs.filter((st) => st.t < ctaAt).length,
        callouts: callouts.length,
        cta,
      },
    };
  } catch (error) {
    if (started) await fs.promises.rm(input.outputPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    if (!process.env.REEL_KEEP_TEMP) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
