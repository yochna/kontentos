import type { BrandKit } from './brandKit';
import { exportTimeline, type TimelineExportProgress, type TimelineExportResult } from './browserExport';
import { canBurn, stripCaptionDecoration } from './burnCaptions';
import type { TimedCue } from './captionFiles';
import { analyzeMagicShots, type MagicShotAnalysis } from './magicShotAnalysis';
import { buildMagicEditPlan, type MagicEditPlan } from './magicEditPlan';
import type { PressCaptionId, PressPlan, PressStyle } from './press';
import type {
  CaptionAnimation,
  SFXClip,
  TextClip,
  TimelineProject,
  TransformKeyframe,
  VideoClip,
  WordTimestamp,
} from './timeline';

export const MAGIC_WIDTH = 720;
export const MAGIC_HEIGHT = 1280;
export const MAGIC_FPS = 30;

const roundTime = (value: number) => Math.round(value * 1000) / 1000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

interface CaptionTreatment {
  animation: CaptionAnimation;
  wordsPerCue: number;
  fontSize: number;
  strokeWidth: number;
  activeColor: string;
  banner?: string;
  highlight: boolean;
}

function captionTreatment(id: PressCaptionId, accent: string): CaptionTreatment {
  switch (id) {
    case 'block':
      return {
        animation: 'bannerPill', wordsPerCue: 3, fontSize: 66, strokeWidth: 4,
        activeColor: '#FFE066', banner: 'rgba(8,10,12,0.76)', highlight: true,
      };
    case 'sticker':
      return {
        animation: 'bannerPill', wordsPerCue: 3, fontSize: 72, strokeWidth: 4,
        activeColor: '#111318', banner: 'rgba(255,224,102,0.96)', highlight: true,
      };
    case 'outline':
      return {
        animation: 'fade', wordsPerCue: 5, fontSize: 58, strokeWidth: 5,
        activeColor: '#F4D58D', highlight: true,
      };
    case 'minimal':
      return {
        animation: 'none', wordsPerCue: 8, fontSize: 48, strokeWidth: 3,
        activeColor: '#FFFFFF', highlight: false,
      };
    default:
      return {
        animation: 'karaoke', wordsPerCue: 4, fontSize: 56, strokeWidth: 4,
        activeColor: accent, highlight: true,
      };
  }
}

function brandAccent(brand?: BrandKit): string {
  const color = brand?.palette?.find((entry) => /^#[0-9a-fA-F]{6}$/.test(entry.trim()))?.trim() || '#C7A765';
  const channels = [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16));
  const luminance = (channels[0] * 299 + channels[1] * 587 + channels[2] * 114) / 1000;
  if (luminance >= 145) return color.toUpperCase();
  const lifted = channels.map((channel) => Math.round(channel * 0.38 + 255 * 0.62));
  return `#${lifted.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function cueWords(cue: TimedCue): WordTimestamp[] {
  const words = cue.text.split(/\s+/).filter(Boolean);
  const weights = words.map((word) => Math.max(1, word.replace(/[^\p{L}\p{N}]/gu, '').length));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let cursor = cue.start;
  return words.map((word, index) => {
    const start = cursor;
    cursor += ((cue.end - cue.start) * weights[index]) / totalWeight;
    return {
      word,
      start: roundTime(start - cue.start),
      end: roundTime(cursor - cue.start),
    };
  });
}

function captionClips(
  cues: TimedCue[],
  style: PressStyle,
  accent: string,
  duration: number
): TextClip[] {
  if (!cues.length) return [];
  const treatment = captionTreatment(style.edit.captions, accent);
  const clips: TextClip[] = [];

  cues.forEach((cue, cueIndex) => {
    const words = cueWords(cue).filter((word) => word.end > word.start);
    for (let offset = 0; offset < words.length; offset += treatment.wordsPerCue) {
      const group = words.slice(offset, offset + treatment.wordsPerCue);
      if (!group.length) continue;
      const start = clamp(cue.start + group[0].start, 0, duration);
      const end = clamp(cue.start + group[group.length - 1].end, start + 0.08, duration);
      if (end <= start) continue;
      clips.push({
        id: `magic_caption_${cueIndex}_${offset}`,
        name: group.map((word) => word.word).join(' '),
        type: 'text',
        startOnTimeline: roundTime(start),
        duration: roundTime(end - start),
        sourceStartOffset: 0,
        content: group.map((word) => word.word).join(' '),
        style: {
          fontFamily: 'Caption Sans',
          fontSize: treatment.fontSize,
          colorHex: '#FFFFFF',
          activeWordColorHex: treatment.activeColor,
          strokeColorHex: '#000000',
          strokeWidth: treatment.strokeWidth,
          shadowColorHex: 'rgba(0,0,0,0.88)',
          bannerPillColorHex: treatment.banner,
          position: 'bottom',
          animation: treatment.animation,
          words: group.map((word) => ({
            ...word,
            start: roundTime(Math.max(0, word.start - group[0].start)),
            end: roundTime(Math.max(0, word.end - group[0].start)),
          })),
        },
      });
    }
  });
  return clips;
}

function shortText(value: string, maxWords: number, maxChars: number): string {
  const clean = stripCaptionDecoration(value).replace(/\s+/g, ' ').trim();
  const words = clean.split(' ').filter(Boolean).slice(0, maxWords).join(' ');
  return words.length > maxChars ? `${words.slice(0, maxChars - 1).trimEnd()}…` : words;
}

function bookendClips(input: {
  cues: TimedCue[];
  style: PressStyle;
  title: string;
  brand?: BrandKit;
  duration: number;
}): TextClip[] {
  const { style, duration } = input;
  const clips: TextClip[] = [];
  const add = (
    id: string,
    content: string,
    start: number,
    length: number,
    position: 'top' | 'middle',
    large: boolean,
    colorHex = '#FFFFFF'
  ) => {
    const text = shortText(content, large ? 8 : 5, large ? 54 : 38);
    if (!text || !canBurn([{ start: 0, end: 0.1, text }])) return;
    const safeStart = clamp(start, 0, Math.max(0, duration - 0.1));
    const safeDuration = clamp(length, 0.1, duration - safeStart);
    if (safeDuration <= 0.1) return;
    clips.push({
      id,
      name: text,
      type: 'text',
      startOnTimeline: roundTime(safeStart),
      duration: roundTime(safeDuration),
      sourceStartOffset: 0,
      content: text,
      style: {
        fontFamily: 'Caption Sans',
        fontSize: large ? (style.id === 'montage' ? 88 : 74) : (style.id === 'montage' ? 56 : 48),
        colorHex,
        activeWordColorHex: colorHex,
        strokeColorHex: '#000000',
        strokeWidth: large ? 5 : 3,
        shadowColorHex: 'rgba(0,0,0,0.9)',
        bannerPillColorHex: large ? 'rgba(8,10,12,0.66)' : undefined,
        position,
        animation: 'fade',
      },
    });
  };

  const hook = input.cues[0]?.text || '';
  if (style.edit.intro === 'hook' && hook) {
    add('magic_intro_hook', hook, 0, Math.min(2.1, duration * 0.12), 'top', true, style.id === 'montage' ? '#FFE066' : '#FFFFFF');
    if (style.id === 'montage' && duration > 8) {
      add('magic_intro_repeat', hook, duration * 0.52, 1.4, 'top', false, '#FFE066');
    }
  } else if (style.edit.intro === 'title' && input.title) {
    add('magic_intro_title', input.title, 0, Math.min(2.2, duration * 0.12), 'middle', true);
  }

  const outroLength = Math.min(1.8, duration * 0.1);
  if (style.edit.outro === 'brand') {
    add('magic_outro_brand', input.brand?.catchphrase || 'KONTENTOS', duration - outroLength, outroLength, 'middle', false, style.id === 'montage' ? '#FFE066' : '#FFFFFF');
  } else if (style.edit.outro === 'title' && input.title) {
    add('magic_outro_title', input.title, duration - outroLength, outroLength, 'middle', false);
  }
  return clips;
}

function motionKeyframes(shot: MagicEditPlan['shots'][number]): TransformKeyframe[] {
  const startX = shot.pan === 0 ? 0 : -shot.pan * shot.panAmount;
  const endX = shot.pan === 0 ? 0 : shot.pan * shot.panAmount;
  return [
    {
      timeOffset: 0,
      scale: shot.zoomStart,
      position: { x: startX, y: shot.pan === 0 ? 0 : -shot.panAmount * 0.35 },
      easing: 'easeInOut',
    },
    {
      timeOffset: shot.duration,
      scale: shot.zoomEnd,
      position: { x: endX, y: shot.pan === 0 ? 0 : shot.panAmount * 0.35 },
      easing: 'linear',
    },
  ];
}

function transitionSfx(plan: MagicEditPlan, style: PressStyle): SFXClip[] {
  if (style.id === 'documentary' || style.id === 'story' || style.id === 'explainer') return [];
  const boundaries = plan.shots.slice(1);
  const selected = style.id === 'montage'
    ? boundaries.filter((shot) => shot.detectedBoundary).slice(0, 8)
    : boundaries.filter((_, index) => index % 2 === 0).slice(0, 10);
  if (style.id === 'montage' && selected.length === 0) {
    return boundaries.filter((_, index) => index % 3 === 0).slice(0, 5).map((shot, index) => ({
      id: `magic_sfx_${index}`,
      name: 'Transition whoosh',
      type: 'sfx',
      sfxAssetId: 'whoosh',
      startOnTimeline: shot.start,
      duration: 0.4,
      sourceStartOffset: 0,
      audioModifiers: { pitchShiftCents: 0, volume: 0.1, fadeInSec: 0, fadeOutSec: 0 },
    }));
  }
  return selected.map((shot, index) => ({
    id: `magic_sfx_${index}`,
    name: style.id === 'montage' ? 'Transition whoosh' : 'Cut accent',
    type: 'sfx',
    sfxAssetId: style.id === 'montage' ? 'whoosh' : 'pop',
    startOnTimeline: shot.start,
    duration: style.id === 'montage' ? 0.4 : 0.15,
    sourceStartOffset: 0,
    audioModifiers: {
      pitchShiftCents: 0,
      volume: style.id === 'montage' ? 0.12 : 0.14,
      fadeInSec: 0,
      fadeOutSec: 0,
    },
  }));
}

export interface MagicTimelineBuild {
  project: TimelineProject;
  plan: MagicEditPlan;
}

/** Turn the director's shot list into the same EDL the manual editor and preview already understand. */
export function buildMagicTimelineProject(input: {
  plan: PressPlan;
  style: PressStyle;
  cues: TimedCue[];
  detectedBoundaries: number[];
  burnCaptions: boolean;
  brand?: BrandKit;
  title?: string;
}): MagicTimelineBuild {
  const duration = input.plan.duration;
  const sourceTitle = input.title || input.plan.source.videoId;
  const plan = buildMagicEditPlan({
    sourceStart: input.plan.span.start,
    duration,
    cues: input.cues,
    detectedBoundaries: input.detectedBoundaries,
    recipe: input.style.edit,
  });

  if (input.burnCaptions && input.cues.length && !canBurn(input.cues)) {
    throw new Error('This transcript uses a script the caption font cannot draw yet. The .srt and .vtt still carry the words.');
  }

  const videoClips: VideoClip[] = plan.shots.map((shot, index) => ({
    id: `magic_shot_${index}`,
    name: `Shot ${index + 1} · ${shot.framing}`,
    type: 'video',
    sourceFileId: input.plan.source.videoId,
    sourceUrl: input.plan.source.fileUrl,
    speedMultiplier: 1,
    startOnTimeline: shot.start,
    duration: shot.duration,
    sourceStartOffset: shot.sourceStart,
    keyframes: motionKeyframes(shot),
    audioModifiers: {
      pitchShiftCents: 0,
      volume: 1,
      fadeInSec: index === 0 ? 0.08 : 0,
      fadeOutSec: index === plan.shots.length - 1 ? 0.18 : 0,
    },
    transition: shot.transition === 'cut'
      ? undefined
      : {
          type: shot.transition === 'dip' ? 'fadeblack' : 'flash',
          durationSec: shot.transition === 'dip' ? 0.42 : 0.16,
        },
  }));

  const textClips = input.burnCaptions
    ? [
        ...captionClips(input.cues, input.style, brandAccent(input.brand), duration),
        ...bookendClips({
          cues: input.cues,
          style: input.style,
          title: sourceTitle,
          brand: input.brand,
          duration,
        }),
      ]
    : [];

  const now = new Date().toISOString();
  const project: TimelineProject = {
    schemaVersion: '1.0.0',
    projectMetadata: {
      id: `magic_${input.plan.source.videoId}`,
      title: sourceTitle,
      targetAspectRatio: '9:16',
      width: MAGIC_WIDTH,
      height: MAGIC_HEIGHT,
      frameRate: MAGIC_FPS,
      visualLook: input.style.look,
      totalDuration: duration,
      createdAt: now,
      updatedAt: now,
    },
    globalAudioTracks: { bgmVolume: 0, duckingEnabled: false },
    tracks: [
      { id: 'track-text', name: 'Captions & titles', type: 'text', isMuted: false, isLocked: false, zIndex: 30, clips: textClips },
      { id: 'track-sfx', name: 'Cut accents', type: 'sfx', isMuted: false, isLocked: false, zIndex: 20, clips: transitionSfx(plan, input.style) },
      { id: 'track-video', name: 'Edited shots', type: 'video', isMuted: false, isLocked: false, volume: 1, zIndex: 10, clips: videoClips },
    ],
  };
  return { project, plan };
}

export interface MagicRenderResult extends TimelineExportResult {
  shotCount: number;
  detectedShotCount: number;
  analysisNote?: string;
}

export interface PreparedMagicReel {
  project: TimelineProject;
  plan: MagicEditPlan;
  analysis: MagicShotAnalysis;
  burnCaptions: boolean;
  shotCount: number;
  detectedShotCount: number;
  analysisNote?: string;
}

interface PrepareMagicReelInput {
  plan: PressPlan;
  style: PressStyle;
  cues: TimedCue[];
  burnCaptions: boolean;
  brand?: BrandKit;
  title?: string;
  signal?: AbortSignal;
  onProgress: (progress: TimelineExportProgress) => void;
}

/** Scan real frames once and freeze the EDL, so a server refusal can fall back without scanning again. */
export async function prepareMagicReel(input: PrepareMagicReelInput): Promise<PreparedMagicReel> {
  input.onProgress({ stage: 'preparing', fraction: 0.01, message: 'Scanning the take for real shot changes…' });
  const analysis = await analyzeMagicShots({
    sourceUrl: input.plan.source.fileUrl,
    sourceStart: input.plan.span.start,
    duration: input.plan.duration,
    signal: input.signal,
  });
  input.signal?.throwIfAborted();
  const built = buildMagicTimelineProject({
    plan: input.plan,
    style: input.style,
    cues: input.cues,
    detectedBoundaries: analysis.boundaries,
    burnCaptions: input.burnCaptions,
    brand: input.brand,
    title: input.title,
  });
  input.onProgress({
    stage: 'preparing',
    fraction: 0.04,
    message: `Directed ${built.plan.shotCount} shots from the take${analysis.note ? ' · phrase-timed fallback' : ''}…`,
  });
  return {
    project: built.project,
    plan: built.plan,
    analysis,
    burnCaptions: input.burnCaptions,
    shotCount: built.plan.shotCount,
    detectedShotCount: built.plan.detectedShotCount,
    analysisNote: analysis.note,
  };
}

export async function renderPreparedMagicReel(
  prepared: PreparedMagicReel,
  input: { signal?: AbortSignal; onProgress: (progress: TimelineExportProgress) => void }
): Promise<MagicRenderResult> {
  const rendered = await exportTimeline(
    {
      project: prepared.project,
      width: MAGIC_WIDTH,
      height: MAGIC_HEIGHT,
      fps: MAGIC_FPS,
      crf: 20,
    },
    input.onProgress,
    input.signal
  );
  return {
    ...rendered,
    shotCount: prepared.shotCount,
    detectedShotCount: prepared.detectedShotCount,
    analysisNote: prepared.analysisNote,
  };
}

/** Render a prepared Magic edit through the editor's frame-accurate browser exporter. */
export async function renderMagicReel(input: PrepareMagicReelInput): Promise<MagicRenderResult> {
  return renderPreparedMagicReel(await prepareMagicReel(input), input);
}
