import { useSyncExternalStore } from 'react';
import type { ScreenId } from './nav';
import type { PublishingRecord, ScheduledPost, Video, WorkspaceBench } from './types';
import type { TimelineProject } from './timeline';
import { fmtTime } from './timeline';
import { readBench, writeSlot } from './workspace';

/**
 * The bench replaces "pick a room, find the tool". A creator works on one cut at a time and
 * walks it through four phases, so the stations are grouped by what is happening to that cut
 * rather than by which feature was built first. Station ids stay the existing ScreenIds — the
 * engines move in unchanged, and every legacy `navigate('smart-editor')` call still lands.
 */
export type StationId = ScreenId;

export type PhaseId = 'make' | 'edit' | 'publish' | 'grow';

export interface StationMeta {
  id: StationId;
  /** Plain label shown in the sidebar. */
  label: string;
  icon: string;
  /** One line the inspector can show so a station explains itself before it is opened. */
  hint: string;
}

export interface Phase {
  id: PhaseId;
  label: string;
  /** What the creator is doing in this group, said plainly. */
  note: string;
  stations: StationMeta[];
}

/** Magic Click sits above the groups: it is the product's front door. */
export const MAGIC_STATION: StationMeta = {
  id: 'create',
  label: 'Magic Click',
  icon: 'auto_awesome',
  hint: 'Upload a clip, pick a look — get a finished reel, carousel and caption.',
};

export const PHASES: Phase[] = [
  {
    id: 'make',
    label: 'Create',
    note: 'Find the idea and bring in footage.',
    stations: [
      { id: 'home', label: 'Home', icon: 'space_dashboard', hint: 'Your week at a glance.' },
      { id: 'ideas', label: 'Ideas', icon: 'lightbulb', hint: 'Topics worth shooting.' },
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    note: 'Fine-tune the reel or build a carousel.',
    stations: [
      { id: 'smart-editor', label: 'Video editor', icon: 'movie_edit', hint: 'Timeline, captions, effects.' },
      { id: 'static-generator', label: 'Carousel studio', icon: 'view_carousel', hint: 'Design slide posts.' },
    ],
  },
  {
    id: 'publish',
    label: 'Publish',
    note: 'Write the caption, set the date, post it.',
    stations: [
      { id: 'publish-schedule', label: 'Publish', icon: 'send', hint: 'Caption, platform, schedule.' },
      { id: 'calendar', label: 'Calendar', icon: 'calendar_month', hint: 'What goes out when.' },
      { id: 'content-library', label: 'Library', icon: 'grid_view', hint: 'Everything you have made.' },
    ],
  },
  {
    id: 'grow',
    label: 'Grow',
    note: 'What your content has done.',
    stations: [{ id: 'analytics', label: 'Analytics', icon: 'insights', hint: 'Your numbers.' }],
  },
];

/** Utility stations live outside the groups. */
export const UTILITY_STATIONS: StationMeta[] = [
  { id: 'brand-kit', label: 'Brand kit', icon: 'palette', hint: 'Colours, fonts, voice.' },
  { id: 'settings', label: 'Settings', icon: 'settings', hint: 'Account and workspace.' },
];

/** Retired from the sidebar (folded into Library and Magic Click) but still addressable by old links. */
export const RETIRED_STATIONS: StationMeta[] = [
  { id: 'raw-reel', label: 'Library', icon: 'grid_view', hint: 'Uploads now live in the Library.' },
  { id: 'press', label: 'Magic Click', icon: 'auto_awesome', hint: 'Batch export is now Magic Click.' },
];

export const STATION_BY_ID: Record<string, StationMeta> = Object.fromEntries(
  [MAGIC_STATION, ...PHASES.flatMap((p) => p.stations), ...UTILITY_STATIONS, ...RETIRED_STATIONS].map(
    (s) => [s.id, s]
  )
);

/** Where a workflow step (ActiveDraft.step) opens on the bench. */
export const DRAFT_STEP_STATION: Record<'idea' | 'raw-reel' | 'smart-editor' | 'publish', StationId> = {
  idea: 'ideas',
  'raw-reel': 'create',
  'smart-editor': 'smart-editor',
  publish: 'publish-schedule',
};

// ---------------------------------------------------------------------------
// The selected cut
// ---------------------------------------------------------------------------

// The lit cut and the last-open station are one slot in the account's workspace row, so a browser
// that loses its storage — or a second machine — opens on the same clip and the same engine.
let selectedId: string | null = null;
const listeners = new Set<() => void>();

function writeBench(patch: Partial<WorkspaceBench>) {
  writeSlot('bench', { ...readBench(), ...patch });
}

export function getSelectedCutId(): string | null {
  return selectedId;
}

/**
 * Sign-out empties the cache, but this module already read it into `selectedId`, so a second account
 * signing in in the same tab would open on the first one's clip until the page reloads. Nothing is
 * written: the first creator's row is theirs, and logging out of a browser does not delete a desk.
 */
export function resetSelectedCut(): void {
  if (selectedId === null) return;
  selectedId = null;
  for (const notify of listeners) notify();
}

/**
 * The workspace row is read after this module is imported, so hydration hands the lit cut over here
 * rather than the other way round. An explicit selection made before the row lands is kept.
 */
export function applyStoredCut(cutId: string | null): void {
  if (selectedId || !cutId) return;
  selectedId = cutId;
  for (const notify of listeners) notify();
}

/**
 * Selecting a cut is the one piece of state the whole bench reacts to: the rail marks it, the
 * inspector reads its dossier, and stations that take a clip open on it.
 */
export function selectCut(id: string | null): void {
  if (selectedId === id) return;
  selectedId = id;
  writeBench({ cutId: id ?? '' });
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function useSelectedCutId(): string | null {
  return useSyncExternalStore(subscribe, getSelectedCutId, () => null);
}

// ---------------------------------------------------------------------------
// Cut ledger — which phase this cut has genuinely reached
// ---------------------------------------------------------------------------

export type LedgerState = 'done' | 'now' | 'next';

/** The stage names, in order — the rail filters and the ledger share this so they can't drift. */
export const LEDGER_STAGES = ['Upload', 'Cut', 'Queued', 'Shipped'] as const;

export type LedgerStage = (typeof LEDGER_STAGES)[number];

export interface LedgerStep {
  phase: PhaseId;
  label: LedgerStage;
  state: LedgerState;
  detail: string;
  station: StationId;
}

/**
 * Bytes the way a creator reads them. A phone take is often under a megabyte, and `0.0 MB` is
 * both wrong and the sort of rounding that makes a person distrust the rest of the panel.
 */
export function fmtBytes(n?: number): string {
  if (!n || n <= 0) return 'not set yet';
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/**
 * Nothing here is inferred from a status field the creator never set. A step is done only when
 * a row exists that proves it: the clip is on disk, a timeline holds its source, a queue row
 * carries its id, a history row says it shipped.
 */
export function buildLedger(
  video: Video,
  ctx: { scheduled: ScheduledPost[]; history: PublishingRecord[]; project: TimelineProject | null }
): LedgerStep[] {
  const queued = ctx.scheduled.filter((p) => p.video_id === video.id);
  const shipped = ctx.history.filter((h) => h.video_id === video.id && h.status === 'published');
  const onBench = !!ctx.project?.tracks.some(
    (t) => t.type === 'video' && t.clips.some((c) => c.type === 'video' && c.sourceFileId === video.id)
  );

  const raw: LedgerStep[] = [
    {
      phase: 'make',
      label: 'Upload',
      state: 'done',
      detail: video.file_size ? `${fmtBytes(video.file_size)} on disk` : 'On the bench',
      station: 'content-library',
    },
    {
      phase: 'edit',
      label: 'Cut',
      state: onBench ? 'done' : 'next',
      detail: onBench ? 'Timeline open' : 'No timeline yet',
      station: 'smart-editor',
    },
    {
      phase: 'publish',
      label: 'Queued',
      state: queued.length ? 'done' : 'next',
      detail: queued.length
        ? `${queued.length} in the queue · ${new Date(queued[0].scheduled_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
        : 'Not scheduled',
      station: 'publish-schedule',
    },
    {
      phase: 'publish',
      label: 'Shipped',
      state: shipped.length ? 'done' : 'next',
      detail: shipped.length
        ? `${shipped.length} marked published`
        : queued.length
          ? 'Waiting on its date'
          : 'Nothing to ship',
      station: 'publish-schedule',
    },
  ];

  const firstOpen = raw.findIndex((s) => s.state === 'next');
  return raw.map((s, i) => (s.state === 'next' && i === firstOpen ? { ...s, state: 'now' } : s));
}

/** How far along the cut is, for the rail's hairline fill. */
export function ledgerProgress(steps: LedgerStep[]): number {
  const done = steps.filter((s) => s.state === 'done').length;
  return steps.length ? done / steps.length : 0;
}

/** Where a cut currently sits: its first step that isn't provably done. */
export function ledgerStage(steps: LedgerStep[]): LedgerStage | null {
  const open = steps.find((s) => s.state !== 'done');
  return (open ?? steps[steps.length - 1])?.label ?? null;
}

export function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '--:--.-';
  return fmtTime(sec);
}

// ---------------------------------------------------------------------------
// Last station
// ---------------------------------------------------------------------------

/**
 * A creator who closes the laptop mid-cut expects the bench to be on the same station when they come
 * back. It sits in the account's own workspace row, so it no longer needs keying by hand to keep one
 * creator's desk off another's, and it is validated against the registry so a retired station id
 * cannot blank the stage.
 */
export function lastStation(known: readonly StationId[]): StationId | null {
  const saved = readBench().station;
  return known.find((id) => id === saved) ?? null;
}

export function rememberStation(id: StationId): void {
  writeBench({ station: id });
}
