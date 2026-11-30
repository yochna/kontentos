/**
 * The Press: one button that comes out with a reel, a carousel deck and caption files.
 *
 * Every piece of it already existed behind its own screen — intake, then the transcript, then the
 * Studio's short, then the cut, then the Card station. This file is the single place that says what
 * a press *is*: the styles a creator can pick, and the shape the server reports back. It lives on
 * this side because the bench renders the cards and the server has to honour the same numbers — a
 * second copy of the table is how a style that promises 40–70s ends up cutting 18s.
 *
 * Nothing here is decoration. Each field is read by server/routes/press.ts: the span bounds decide
 * which moment is cut, `slides` sizes the deck, and `tone` is the register the copy is written in.
 */

import type { VisualLook } from './timeline';
import type { PressDirectorResult } from './pressDirector';

export type PressStyleId = 'hook' | 'montage' | 'explainer' | 'story' | 'documentary' | 'product';
export type PressEditId = 'punch' | 'montage' | 'explain' | 'story' | 'documentary' | 'product';
export type PressCaptionId = 'block' | 'sticker' | 'clean' | 'outline' | 'minimal' | 'keyword' | 'editorial';
export type PressTransitionId = 'cut' | 'dip' | 'flash' | 'whip' | 'glitch' | 'zoom';
export type PressFramingId = 'punch' | 'alternate' | 'cinematic' | 'wide' | 'detail';

export interface PressEditRecipe {
  id: PressEditId;
  minShotSeconds: number;
  maxShotSeconds: number;
  framing: PressFramingId;
  captions: PressCaptionId;
  transition: PressTransitionId;
  intro: 'hook' | 'title' | 'none';
  outro: 'brand' | 'title' | 'fade';
  motion: number;
  transitionPalette: PressTransitionId[];
  beatSync: number;
  graphics: number;
  freezeAccents: number;
}

export interface PressStyle {
  id: PressStyleId;
  /** The name on the card. */
  label: string;
  icon: string;
  /** What this style does to the cut, in the creator's terms. */
  note: string;
  /** The moment the press looks for, in seconds. Bounded well under the server's encode ceiling. */
  minSeconds: number;
  maxSeconds: number;
  /** Slides in the carousel deck cut from the same span. */
  slides: number;
  /** The register handed to the copy engine — the same wording the style presets use. */
  tone: string;
  /** Grade shared with the editor preview and the FFmpeg exporter. */
  look: VisualLook;
  edit: PressEditRecipe;
}

export const PRESS_STYLES: PressStyle[] = [
  {
    id: 'hook',
    label: 'Tight hook',
    icon: 'bolt',
    note: 'A sharp opening, phrase-timed punch cuts, zoom hits and keyword captions.',
    minSeconds: 18,
    maxSeconds: 34,
    slides: 4,
    tone: 'Editorial / direct',
    look: 'bold',
    edit: { id: 'punch', minShotSeconds: 1.4, maxShotSeconds: 2.6, framing: 'punch', captions: 'block', transition: 'cut', intro: 'hook', outro: 'brand', motion: 0.055, transitionPalette: ['cut', 'zoom'], beatSync: 0.8, graphics: 0.8, freezeAccents: 0 },
  },
  {
    id: 'montage',
    label: 'Montage',
    icon: 'movie',
    note: 'Detected-shot montage, onset-led cuts, whip hits, freezes and kinetic keyword type.',
    minSeconds: 14,
    maxSeconds: 26,
    slides: 4,
    tone: 'Energetic / visual',
    look: 'viral',
    edit: { id: 'montage', minShotSeconds: 0.9, maxShotSeconds: 2, framing: 'punch', captions: 'keyword', transition: 'flash', intro: 'hook', outro: 'brand', motion: 0.12, transitionPalette: ['flash', 'whip', 'glitch', 'zoom'], beatSync: 0.95, graphics: 1, freezeAccents: 2 },
  },
  {
    id: 'explainer',
    label: 'Explainer',
    icon: 'list_alt',
    note: 'Phrase-led jump cuts, detail reframes, clean word highlights and a clear close.',
    minSeconds: 30,
    maxSeconds: 52,
    slides: 6,
    tone: 'Helpful & Clear',
    look: 'clean',
    edit: { id: 'explain', minShotSeconds: 2.4, maxShotSeconds: 4.2, framing: 'alternate', captions: 'clean', transition: 'cut', intro: 'none', outro: 'title', motion: 0.035, transitionPalette: ['cut', 'zoom'], beatSync: 0.45, graphics: 0.4, freezeAccents: 0 },
  },
  {
    id: 'story',
    label: 'Story arc',
    icon: 'auto_stories',
    note: 'Longer visual beats, slow pushes, dip transitions, freeze accents and cinematic type.',
    minSeconds: 45,
    maxSeconds: 70,
    slides: 5,
    tone: 'Cinematic & Premium',
    look: 'cinematic',
    edit: { id: 'story', minShotSeconds: 3.8, maxShotSeconds: 6.5, framing: 'cinematic', captions: 'outline', transition: 'dip', intro: 'title', outro: 'brand', motion: 0.075, transitionPalette: ['dip', 'zoom'], beatSync: 0.3, graphics: 0.6, freezeAccents: 1 },
  },
  {
    id: 'documentary',
    label: 'Documentary',
    icon: 'videocam',
    note: 'Observational holds, subtle camera movement, restrained captions and natural sound.',
    minSeconds: 28,
    maxSeconds: 48,
    slides: 5,
    tone: 'Grounded / observational',
    look: 'original',
    edit: { id: 'documentary', minShotSeconds: 4, maxShotSeconds: 8, framing: 'wide', captions: 'minimal', transition: 'cut', intro: 'none', outro: 'title', motion: 0.025, transitionPalette: ['cut', 'dip'], beatSync: 0.15, graphics: 0.2, freezeAccents: 0 },
  },
  {
    id: 'product',
    label: 'Product demo',
    icon: 'touch_app',
    note: 'Detail-led demo cuts, proof-beat freezes, zoom punches and editorial captions.',
    minSeconds: 20,
    maxSeconds: 40,
    slides: 6,
    tone: 'Clear / demonstrative',
    look: 'warm',
    edit: { id: 'product', minShotSeconds: 1.8, maxShotSeconds: 3.6, framing: 'detail', captions: 'editorial', transition: 'cut', intro: 'hook', outro: 'brand', motion: 0.065, transitionPalette: ['cut', 'zoom', 'whip'], beatSync: 0.65, graphics: 0.9, freezeAccents: 2 },
  },
];

/** Only a style the table knows is ever used; anything else arrives as null and gets refused. */
export function pressStyle(id: unknown): PressStyle | null {
  const wanted = typeof id === 'string' ? id : '';
  return PRESS_STYLES.find((style) => style.id === wanted) ?? null;
}

export type PressStepId = 'reel' | 'captions' | 'deck' | 'copy';

export type PressStepState = 'waiting' | 'running' | 'done' | 'failed';

export interface PressStep {
  id: PressStepId;
  label: string;
  state: PressStepState;
  /** What the step is doing, or what it said when it stopped. Never a bare status word. */
  detail: string;
}

export interface PressSlide {
  id: number;
  headline: string;
  supportingText: string;
}

export interface PressDeck {
  slides: PressSlide[];
  socialCaption: string;
  /** The engine that wrote the deck, printed so the panel cannot claim an answer it did not get. */
  modelUsed: string;
  /** True once the creator has changed the words, so the byline stops claiming they are the engine's. */
  edited?: boolean;
}

/** One honest line on where a deck's words came from. */
export function deckByline(deck: PressDeck): string {
  const origin =
    deck.modelUsed === 'transcript'
      ? 'Built from the clip’s own words, because no engine answered'
      : `Written by ${deck.modelUsed}`;
  return deck.edited ? `${origin}, then edited by you.` : `${origin}.`;
}

/** Everything one press produced, in the order a creator reaches for it. */
export interface PressBundle {
  clipVideoId: string;
  fileUrl: string;
  /** The shape the reel was encoded into — always vertical, whatever the take came in as. */
  aspectRatio: string;
  duration: number;
  bytes: number;
  span: { start: number; end: number };
  title: string;
  hook: string;
  caption: string;
  srt: string;
  vtt: string;
  deck: PressDeck | null;
  engineModel: string;
  engineSource: 'engine' | 'local';
}

/**
 * What the press decided to cut, handed to the reel encoder.
 *
 * The tab scans the source and prepares the edit; the server renders it, with a browser fallback.
 * Everything here came off the creator's own record rather than a guessed file size or shape.
 */
export interface PressPlan {
  span: { start: number; end: number };
  /** Seconds to encode: the span, shortened to the film that actually exists. */
  duration: number;
  /** The shape the reel is encoded into. */
  targetAspect: '9:16';
  source: {
    videoId: string;
    fileUrl: string;
    fileSize: number;
    duration: number;
    aspectRatio?: string;
  };
  /** Set when the span had to be shortened because the recording runs out before the style does. */
  shortened: boolean;
  /** Persisted edit direction; older presses predate these optional fields. */
  look?: VisualLook;
  edit?: PressEditId;
  director?: PressDirectorResult;
  /** AI edits applied to the reel, cumulative, as composer tweaks. */
  tweaks?: Record<string, unknown>;
  /** What the creator asked for and what changed, newest last. */
  edits?: PressEdit[];
}

export interface PressEdit {
  instruction: string;
  changes: string[];
  at: string;
}

export interface PressJob {
  id: string;
  userId: string;
  styleId: PressStyleId;
  sourceVideoId: string;
  sourceTitle: string;
  createdAt: string;
  updatedAt: string;
  status: 'running' | 'complete' | 'failed';
  steps: PressStep[];
  plan: PressPlan;
  bundle: PressBundle | null;
  renderVideoId?: string;
  /** The reason the press stopped, when `status` is 'failed'. */
  error: string;
}

export function pressOutputIds(jobs: readonly PressJob[]): Set<string> {
  return new Set(
    jobs.map((job) => job.bundle?.clipVideoId).filter((id): id is string => Boolean(id))
  );
}

export function preferredPressSource<T extends { id: string }>(
  sources: readonly T[],
  generatedOutputs: ReadonlySet<string>,
  preferredId = ''
): T | undefined {
  return sources.find((source) => source.id === preferredId)
    ?? sources.find((source) => !generatedOutputs.has(source.id))
    ?? sources[0];
}

/** The steps every press runs, in the order the station shows them. */
export function pressSteps(): PressStep[] {
  return [
    { id: 'reel', label: 'Reel', state: 'waiting', detail: 'Not started' },
    { id: 'captions', label: 'Caption files', state: 'waiting', detail: 'Not started' },
    { id: 'deck', label: 'Carousel deck', state: 'waiting', detail: 'Not started' },
    { id: 'copy', label: 'Post copy', state: 'waiting', detail: 'Not started' },
  ];
}

/** Timecode as the station prints it: 1:07, not 67. */
export function pressTimecode(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export interface HighlightRun {
  text: string;
  /** True for the words the model wrapped in [square brackets] — the ones a card lights up. */
  hot: boolean;
}

/**
 * The deck prompt asks the engine to wrap one to three words per slide in [square brackets] so the
 * card can light them. A renderer that prints the string as-is shows the brackets themselves on the
 * card and in the exported PNG/PDF, so every surface that draws deck copy goes through here.
 *
 * Unbalanced or empty brackets are left as ordinary text: a stray "[" is the engine's mistake, not
 * an instruction, and dropping it would change what the creator's words say.
 */
export function splitHighlights(text: string): HighlightRun[] {
  const runs: HighlightRun[] = [];
  const marker = /\[([^\[\]]+)\]/g;
  let last = 0;
  for (let hit = marker.exec(text); hit; hit = marker.exec(text)) {
    if (hit.index > last) runs.push({ text: text.slice(last, hit.index), hot: false });
    runs.push({ text: hit[1], hot: true });
    last = hit.index + hit[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), hot: false });
  return runs;
}

/** The same copy with the markers taken out, for plain-text surfaces: files, the fallback view, a clipboard. */
export function plainHighlights(text: string): string {
  return splitHighlights(text)
    .map((run) => run.text)
    .join('');
}
