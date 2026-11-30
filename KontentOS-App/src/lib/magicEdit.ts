import type { BrandKit } from './brandKit';
import { exportTimeline, type TimelineExportProgress, type TimelineExportResult } from './browserExport';
import { canBurn, stripCaptionDecoration } from './burnCaptions';
import type { TimedCue } from './captionFiles';
import { analyzeMagicAudio } from './magicAudioAnalysis';
import { analyzeMagicShots, type MagicShotAnalysis } from './magicShotAnalysis';
import { buildMagicEditPlan, type MagicEditPlan } from './magicEditPlan';
import type { PressCaptionId, PressPlan, PressStyle } from './press';
import { pressDirectorWords, type PressDirectorPlan } from './pressDirector';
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
    case 'keyword':
      return {
        animation: 'kineticWave', wordsPerCue: 3, fontSize: 64, strokeWidth: 5,
        activeColor: '#FFE066', banner: 'rgba(8,10,12,0.34)', highlight: true,
      };
    case 'editorial':
      return {
        animation: 'fade', wordsPerCue: 5, fontSize: 50, strokeWidth: 3,
        activeColor: accent, highlight: true,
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
  duration: number,
  director?: PressDirectorPlan | null
): TextClip[] {
  if (!cues.length) return [];
  const treatment = captionTreatment(style.edit.captions, accent);
  const clips: TextClip[] = [];
  const clock = pressDirectorWords(cues);
  const addGroup = (group: WordTimestamp[], id: string) => {
    if (!group.length) return;
    const first = group[0];
    const last = group[group.length - 1];
    const start = clamp(first.start, 0, duration);
    const end = clamp(last.end, start + 0.08, duration);
    if (end <= start) return;
    clips.push({
      id,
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
          word: word.word,
          start: roundTime(Math.max(0, word.start - first.start)),
          end: roundTime(Math.max(0, word.end - first.start)),
        })),
      },
    });
  };

  if (director?.captionGroups.length) {
    director.captionGroups.forEach(([from, to], index) => {
      addGroup(clock.slice(from, to + 1), `magic_caption_directed_${index}`);
    });
    return clips;
  }

  cues.forEach((cue, cueIndex) => {
    const words = cueWords(cue)
      .filter((word) => word.end > word.start)
      .map((word) => ({ ...word, start: cue.start + word.start, end: cue.start + word.end }));
    const groups: WordTimestamp[][] = [];
    for (let offset = 0; offset < words.length; offset += treatment.wordsPerCue) {
      const group = words.slice(offset, offset + treatment.wordsPerCue);
      if (group.length === 1 && groups.length) groups[groups.length - 1].push(...group);
      else groups.push(group);
    }
    groups.forEach((group, index) => addGroup(group, `magic_caption_${cueIndex}_${index}`));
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
  director?: PressDirectorPlan | null;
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

  const clock = pressDirectorWords(input.cues);
  const phraseAt = (index: number | null): string => {
    if (index === null || !clock[index]) return input.cues[0]?.text || '';
    return clock.slice(Math.max(0, index - 1), index + 4).map((word) => word.word).join(' ');
  };
  const hook = input.director ? phraseAt(input.director.hookWord) : input.cues[0]?.text || '';
  const opening = input.director?.opening ?? (style.edit.intro === 'title' ? 'title' : style.edit.intro === 'hook' ? 'cold-open' : 'straight');
  if (opening === 'cold-open' && hook) {
    add('magic_intro_hook', hook, 0, Math.min(2.1, duration * 0.12), 'top', true, style.id === 'montage' ? '#FFE066' : '#FFFFFF');
    if (style.id === 'montage' && duration > 8) {
      add('magic_intro_repeat', hook, duration * 0.52, 1.4, 'top', false, '#FFE066');
    }
  } else if (opening === 'title' && input.title) {
    add('magic_intro_title', input.title, 0, Math.min(2.2, duration * 0.12), 'middle', true);
  }

  const payoffIndex = input.director?.payoffWord ?? null;
  const payoff = payoffIndex === null ? null : clock[payoffIndex];
  if (payoff && style.edit.graphics >= 0.6 && payoff.start > 1 && payoff.start < duration - 1.2) {
    add('magic_payoff', phraseAt(payoffIndex), payoff.start, Math.min(1.35, duration - payoff.start), 'top', false, '#FFE066');
  }

  const outroLength = Math.min(1.8, duration * 0.1);
  const ending = input.director?.ending ?? (style.edit.outro === 'title' ? 'title' : style.edit.outro === 'brand' ? 'brand' : 'hold');
  if (ending === 'brand') {
    add('magic_outro_brand', input.brand?.catchphrase || 'KONTENTOS', duration - outroLength, outroLength, 'middle', false, style.id === 'montage' ? '#FFE066' : '#FFFFFF');
  } else if (ending === 'title' && input.title) {
    add('magic_outro_title', input.title, duration - outroLength, outroLength, 'middle', false);
  }
  return clips;
}

function motionKeyframes(shot: MagicEditPlan['shots'][number]): TransformKeyframe[] {
  const startX = shot.pan === 0 ? 0 : -shot.pan * shot.panAmount;
  const endX = shot.pan === 0 ? 0 : shot.pan * shot.panAmount;
  const at = (timeOffset: number): TransformKeyframe => {
    const progress = shot.duration > 0 ? clamp(timeOffset / shot.duration, 0, 1) : 0;
    return {
      timeOffset: roundTime(timeOffset),
      scale: roundTime(shot.zoomStart + (shot.zoomEnd - shot.zoomStart) * progress),
      position: {
        x: roundTime(startX + (endX - startX) * progress),
        y: roundTime(shot.pan === 0 ? 0 : shot.panAmount * 0.35 * (progress * 2 - 1)),
      },
      easing: 'linear',
    };
  };
  if (shot.punchAt !== undefined && shot.duration >= 0.55) {
    const punchAt = clamp(shot.punchAt, 0.18, shot.duration - 0.24);
    const peak = Math.min(1.6, Math.max(shot.zoomStart, shot.zoomEnd, shot.punchScale ?? 1.25));
    return [
      { ...at(0), easing: 'easeInOut' },
      { ...at(punchAt - 0.1), easing: 'easeOut' },
      { ...at(punchAt), scale: roundTime(peak), easing: 'easeOut' },
      { ...at(punchAt + 0.14), easing: 'easeInOut' },
      { ...at(shot.duration), easing: 'linear' },
    ];
  }
  return [{ ...at(0), easing: 'easeInOut' }, { ...at(shot.duration), easing: 'linear' }];
}

function transitionSfx(plan: MagicEditPlan, style: PressStyle, cues: TimedCue[], director?: PressDirectorPlan | null): SFXClip[] {
  if (director) {
    const words = pressDirectorWords(cues);
    return director.sfx.flatMap((effect, index) => {
      const word = words[effect.wordIndex];
      if (!word) return [];
      return [{
        id: `magic_sfx_directed_${index}`,
        name: 'Directed sound accent',
        type: 'sfx' as const,
        sfxAssetId: effect.asset,
        startOnTimeline: word.start,
        duration: effect.asset === 'whoosh' ? 0.4 : 0.18,
        sourceStartOffset: 0,
        audioModifiers: { pitchShiftCents: 0, volume: effect.asset === 'whoosh' ? 0.1 : 0.12, fadeInSec: 0, fadeOutSec: 0 },
      }];
    });
  }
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

function freezeClips(plan: MagicEditPlan, source: PressPlan['source']): VideoClip[] {
  return plan.freezes.map((freeze, index) => {
    const shot = plan.shots.find((entry) => freeze.start >= entry.start && freeze.start < entry.end);
    const progress = shot ? clamp((freeze.start - shot.start) / shot.duration, 0, 1) : 0;
    const scale = shot ? shot.zoomStart + (shot.zoomEnd - shot.zoomStart) * progress : 1;
    const x = shot?.pan ? -shot.pan * shot.panAmount * (1 - progress * 2) : 0;
    const y = shot?.pan ? shot.pan * shot.panAmount * 0.35 * (progress * 2 - 1) : 0;
    const duration = roundTime(freeze.end - freeze.start);
    const keyframes: TransformKeyframe[] = [
      { timeOffset: 0, scale: roundTime(scale), position: { x: roundTime(x), y: roundTime(y) }, easing: 'linear' },
      { timeOffset: duration, scale: roundTime(scale), position: { x: roundTime(x), y: roundTime(y) }, easing: 'linear' },
    ];
    return {
      id: `magic_freeze_${index}`,
      name: 'Freeze accent',
      type: 'video',
      sourceFileId: source.videoId,
      sourceUrl: source.fileUrl,
      speedMultiplier: 1,
      startOnTimeline: freeze.start,
      duration,
      sourceStartOffset: freeze.sourceStart,
      keyframes,
      audioModifiers: { pitchShiftCents: 0, volume: 0, fadeInSec: 0, fadeOutSec: 0 },
      freezeFrame: true,
    };
  });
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
  audioPeaks?: number[];
  director?: PressDirectorPlan | null;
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
    audioPeaks: input.audioPeaks,
    director: input.director,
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
          type: shot.transition === 'dip' ? 'fadeblack' : shot.transition,
          durationSec: shot.transition === 'dip' ? 0.42 : shot.transition === 'zoom' ? 0.32 : shot.transition === 'whip' ? 0.24 : 0.18,
        },
  }));

  const textClips = input.burnCaptions
    ? [
        ...captionClips(input.cues, input.style, brandAccent(input.brand), duration, input.director),
        ...bookendClips({
          cues: input.cues,
          style: input.style,
          title: sourceTitle,
          brand: input.brand,
          duration,
          director: input.director,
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
      { id: 'track-sfx', name: 'Cut accents', type: 'sfx', isMuted: false, isLocked: false, zIndex: 20, clips: transitionSfx(plan, input.style, input.cues, input.director) },
      { id: 'track-video', name: 'Edited shots', type: 'video', isMuted: false, isLocked: false, volume: 1, zIndex: 10, clips: videoClips },
      { id: 'track-broll', name: 'Freeze accents', type: 'video', isMuted: false, isLocked: false, volume: 0, zIndex: 15, clips: freezeClips(plan, input.plan.source) },
    ],
  };
  return { project, plan };
}

export interface MagicRenderResult extends TimelineExportResult {
  shotCount: number;
  detectedShotCount: number;
  audioPeakCount: number;
  analysisNote?: string;
}

export interface PreparedMagicReel {
  project: TimelineProject;
  plan: MagicEditPlan;
  analysis: MagicShotAnalysis;
  audioPeaks: number[];
  burnCaptions: boolean;
  shotCount: number;
  detectedShotCount: number;
  audioPeakCount: number;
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
  onDirector?: (observations: {
    frames: MagicShotAnalysis['frames'];
    boundaries: number[];
    audioPeaks: number[];
  }) => Promise<PressDirectorPlan | null>;
  onProgress: (progress: TimelineExportProgress) => void;
}

/** Scan real frames once and freeze the EDL, so a server refusal can fall back without scanning again. */
export async function prepareMagicReel(input: PrepareMagicReelInput): Promise<PreparedMagicReel> {
  input.onProgress({ stage: 'preparing', fraction: 0.01, message: 'Scanning the take for real shot changes…' });
  const [analysis, audio] = await Promise.all([
    analyzeMagicShots({
      sourceUrl: input.plan.source.fileUrl,
      sourceStart: input.plan.span.start,
      duration: input.plan.duration,
      signal: input.signal,
    }),
    analyzeMagicAudio({
      sourceUrl: input.plan.source.fileUrl,
      sourceStart: input.plan.span.start,
      duration: input.plan.duration,
      signal: input.signal,
    }),
  ]);
  input.signal?.throwIfAborted();
  let director: PressDirectorPlan | null = null;
  if (input.onDirector) {
    input.onProgress({ stage: 'preparing', fraction: 0.03, message: 'AI is directing the cut from the take’s words, frames and sound…' });
    director = await input.onDirector({ frames: analysis.frames, boundaries: analysis.boundaries, audioPeaks: audio.peaks });
  }
  input.signal?.throwIfAborted();
  const built = buildMagicTimelineProject({
    plan: input.plan,
    style: input.style,
    cues: input.cues,
    detectedBoundaries: analysis.boundaries,
    audioPeaks: audio.peaks,
    director,
    burnCaptions: input.burnCaptions,
    brand: input.brand,
    title: input.title,
  });
  input.onProgress({
    stage: 'preparing',
    fraction: 0.04,
    message: `Directed ${built.plan.shotCount} shots from the take${audio.peaks.length ? ` · ${audio.peaks.length} sound accents` : ''}${analysis.note ? ' · phrase-timed fallback' : ''}…`,
  });
  return {
    project: built.project,
    plan: built.plan,
    analysis,
    audioPeaks: audio.peaks,
    burnCaptions: input.burnCaptions,
    shotCount: built.plan.shotCount,
    detectedShotCount: built.plan.detectedShotCount,
    audioPeakCount: audio.peaks.length,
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
    audioPeakCount: prepared.audioPeakCount,
    analysisNote: prepared.analysisNote,
  };
}

/** Render a prepared Magic edit through the editor's frame-accurate browser exporter. */
export async function renderMagicReel(input: PrepareMagicReelInput): Promise<MagicRenderResult> {
  return renderPreparedMagicReel(await prepareMagicReel(input), input);
}
