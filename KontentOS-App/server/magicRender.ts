import { FFMPEG_LOOK_FILTERS } from '../src/lib/visualLooks.js';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { compileTimelineToFiltergraph } from '../src/utils/ffmpegFilterCompiler.js';
import { readCaptionFontMetrics, type CaptionFontMetrics } from '../src/lib/captionFontMetrics.js';
import { generateSyntheticBgmWav, generateSyntheticSfxWav } from '../src/utils/sfxBufferGenerator.js';
import type {
  CaptionAnimation,
  SFXClip,
  TextClip,
  TimelineProject,
  TimelineTrack,
  TransformKeyframe,
  VideoClip,
  VisualLook,
  WordTimestamp,
} from '../src/lib/timeline.js';

const WIDTH = 720;
const HEIGHT = 1280;
const FPS = 30;
const RENDER_DEADLINE_MS = 10 * 60_000;
const MAX_VIDEO_CLIPS = 80;
const MAX_TEXT_CLIPS = 240;
const MAX_SFX_CLIPS = 24;
const MAX_FREEZE_CLIPS = 4;
const MAX_WORDS_PER_CAPTION = 12;
const MAX_CAPTION_WORDS = 1_600;
const SFX_IDS = new Set(['pop', 'whoosh', 'chime', 'glitch', 'vine_boom', 'cash_register']);
const ANIMATIONS = new Set<CaptionAnimation>([
  'popIn', 'fade', 'kineticWave', 'karaoke', 'bouncePop', 'typewriter', 'neonPulse', 'bannerPill', 'none',
]);
const EASINGS = new Set(['linear', 'easeIn', 'easeOut', 'easeInOut']);
const TRANSITIONS = new Set(['none', 'flash', 'fade', 'fadeblack', 'whip', 'glitch', 'zoom']);
const LOOKS = new Set<VisualLook>(Object.keys(FFMPEG_LOOK_FILTERS) as VisualLook[]);
const TIME_EPSILON = 0.003;

type JsonObject = Record<string, unknown>;

const object = (value: unknown): JsonObject | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null;
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const bounded = (value: unknown, min: number, max: number): number | null => {
  const parsed = number(value);
  return parsed === null ? null : Math.min(max, Math.max(min, parsed));
};
const shortString = (value: unknown, max: number): string =>
  String(value ?? '').trim().slice(0, max);

function timing(value: JsonObject, duration: number): { start: number; length: number } | null {
  const start = number(value.startOnTimeline);
  const length = number(value.duration);
  if (start === null || length === null || start < 0 || length < 0.08 || start + length > duration + TIME_EPSILON) return null;
  return { start, length };
}

function cleanWords(value: unknown, content: string, duration: number): WordTimestamp[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_WORDS_PER_CAPTION) return null;
  const words: WordTimestamp[] = [];
  for (const item of value) {
    const raw = object(item);
    const word = raw ? String(raw.word ?? '').trim() : '';
    const start = raw ? bounded(raw.start, 0, duration) : null;
    const end = raw ? bounded(raw.end, 0, duration) : null;
    if (!word || word.length > 80 || start === null || end === null || end <= start) return null;
    words.push({ word, start, end });
  }
  if (words.length === 0) return words;
  const contentWords = content.split(/\s+/).filter(Boolean);
  if (words.length !== contentWords.length || words.some((word, index) => word.word !== contentWords[index])) return null;
  let cursor = 0;
  for (const word of words) {
    if (Math.abs(word.start - cursor) > 0.01) return null;
    cursor = word.end;
  }
  return Math.abs(cursor - duration) <= 0.01 ? words : null;
}

function cleanTextClip(value: unknown, duration: number, index: number): TextClip | null {
  const raw = object(value);
  if (!raw) return null;
  const at = timing(raw, duration);
  const content = String(raw.content ?? '').trim();
  const style = object(raw.style);
  if (!at || !content || content.length > 240 || !style) return null;
  const fontSize = bounded(style.fontSize, 20, 140);
  const strokeWidth = bounded(style.strokeWidth, 0, 20);
  const animation = String(style.animation || 'fade') as CaptionAnimation;
  const position = String(style.position || 'bottom');
  const words = cleanWords(style.words, content, at.length);
  if (fontSize === null || strokeWidth === null || !ANIMATIONS.has(animation) || words === null) return null;
  if (!['top', 'middle', 'bottom', 'custom'].includes(position)) return null;
  return {
    id: `magic_caption_${index}`,
    name: content.slice(0, 80),
    type: 'text',
    startOnTimeline: at.start,
    duration: at.length,
    sourceStartOffset: 0,
    content,
    style: {
      fontFamily: 'Caption Sans',
      fontSize,
      colorHex: shortString(style.colorHex, 40) || '#FFFFFF',
      activeWordColorHex: shortString(style.activeWordColorHex, 40) || '#FFE066',
      strokeColorHex: shortString(style.strokeColorHex, 40) || '#000000',
      strokeWidth,
      shadowColorHex: shortString(style.shadowColorHex, 80),
      bannerPillColorHex: shortString(style.bannerPillColorHex, 80),
      position: position as TextClip['style']['position'],
      animation,
      words,
    },
  };
}

function cleanVideoClip(
  value: unknown,
  duration: number,
  index: number,
  sourceVideoId: string,
  sourceUrl: string,
  sourceSpan: { start: number; end: number }
): VideoClip | null {
  const raw = object(value);
  if (!raw) return null;
  const at = timing(raw, duration);
  const sourceStart = number(raw.sourceStartOffset);
  if (
    !at || sourceStart === null || sourceStart < sourceSpan.start - TIME_EPSILON ||
    sourceStart + at.length > sourceSpan.end + TIME_EPSILON ||
    !Array.isArray(raw.keyframes) || raw.keyframes.length === 0 || raw.keyframes.length > 8
  ) return null;
  const keyframes: TransformKeyframe[] = [];
  let previousTime = -1;
  for (const item of raw.keyframes) {
    const frame = object(item);
    const position = frame ? object(frame.position) : null;
    const timeOffset = frame ? number(frame.timeOffset) : null;
    const scale = frame ? number(frame.scale) : null;
    const x = position ? number(position.x) : null;
    const y = position ? number(position.y) : null;
    const easing = String(frame?.easing || 'linear');
    if (
      timeOffset === null || scale === null || x === null || y === null || !EASINGS.has(easing) ||
      timeOffset < 0 || timeOffset > at.length || scale < 1 || scale > 1.6 ||
      x < -0.5 || x > 0.5 || y < -0.5 || y > 0.5 || timeOffset <= previousTime ||
      (previousTime >= 0 && timeOffset - previousTime < 0.08)
    ) return null;
    previousTime = timeOffset;
    keyframes.push({ timeOffset, scale, position: { x, y }, easing: easing as TransformKeyframe['easing'] });
  }
  if (keyframes[0].timeOffset > TIME_EPSILON || Math.abs(keyframes[keyframes.length - 1].timeOffset - at.length) > TIME_EPSILON) return null;
  const audio = object(raw.audioModifiers);
  const transition = object(raw.transition);
  let cleanTransition: VideoClip['transition'];
  if (raw.transition !== undefined) {
    if (!transition) return null;
    const transitionType = String(transition.type || 'none');
    if (transitionType !== 'none') {
      const transitionDuration = number(transition.durationSec);
      if (
        !TRANSITIONS.has(transitionType) || transitionDuration === null ||
        transitionDuration < 0.08 || transitionDuration > 0.45
      ) return null;
      cleanTransition = {
        type: transitionType as NonNullable<VideoClip['transition']>['type'],
        durationSec: transitionDuration,
      };
    }
  }
  return {
    id: `magic_shot_${index}`,
    name: `Shot ${index + 1}`,
    type: 'video',
    sourceFileId: sourceVideoId,
    sourceUrl,
    speedMultiplier: 1,
    startOnTimeline: at.start,
    duration: at.length,
    sourceStartOffset: sourceStart,
    keyframes,
    audioModifiers: {
      pitchShiftCents: 0,
      volume: 1,
      fadeInSec: bounded(audio?.fadeInSec, 0, 0.5) ?? 0,
      fadeOutSec: bounded(audio?.fadeOutSec, 0, 0.5) ?? 0,
    },
    ...(cleanTransition ? { transition: cleanTransition } : {}),
  };
}

function cleanSfxClip(value: unknown, duration: number, index: number): SFXClip | null {
  const raw = object(value);
  if (!raw) return null;
  const at = timing(raw, duration);
  const asset = String(raw.sfxAssetId || '');
  const audio = object(raw.audioModifiers);
  if (!at || !SFX_IDS.has(asset)) return null;
  return {
    id: `magic_sfx_${index}`,
    name: 'Cut accent',
    type: 'sfx',
    sfxAssetId: asset,
    startOnTimeline: at.start,
    duration: at.length,
    sourceStartOffset: 0,
    audioModifiers: {
      pitchShiftCents: 0,
      volume: bounded(audio?.volume, 0, 0.5) ?? 0.12,
      fadeInSec: bounded(audio?.fadeInSec, 0, 0.3) ?? 0,
      fadeOutSec: bounded(audio?.fadeOutSec, 0, 0.3) ?? 0,
    },
  };
}

/** Accept only the bounded Magic EDL shape; every source is pinned to the press's own clip. */
export function sanitizeMagicProject(input: {
  project: unknown;
  duration: number;
  sourceVideoId: string;
  sourceUrl: string;
  sourceSpan: { start: number; end: number };
  look: VisualLook;
}): TimelineProject | null {
  const project = object(input.project);
  if (
    !project || !Array.isArray(project.tracks) || !(input.duration > 0) || input.duration > 600 ||
    !Number.isFinite(input.sourceSpan.start) || input.sourceSpan.start < 0 ||
    !(input.sourceSpan.end > input.sourceSpan.start) ||
    Math.abs(input.sourceSpan.end - input.sourceSpan.start - input.duration) > TIME_EPSILON ||
    !LOOKS.has(input.look)
  ) return null;
  const tracks = project.tracks.map(object).filter((track): track is JsonObject => !!track);
  const videoTrack = tracks.find((track) => track.type === 'video' && track.id !== 'track-broll');
  const brollTrack = tracks.find((track) => track.id === 'track-broll' && track.type === 'video');
  const textTrack = tracks.find((track) => track.type === 'text');
  const sfxTrack = tracks.find((track) => track.type === 'sfx');
  if (!videoTrack || !Array.isArray(videoTrack.clips) || videoTrack.clips.length === 0 || videoTrack.clips.length > MAX_VIDEO_CLIPS) return null;

  const videoClips: VideoClip[] = [];
  let timelineCursor = 0;
  for (const [index, value] of videoTrack.clips.entries()) {
    const clip = cleanVideoClip(value, input.duration, index, input.sourceVideoId, input.sourceUrl, input.sourceSpan);
    if (
      !clip || Math.abs(clip.startOnTimeline - timelineCursor) > TIME_EPSILON ||
      Math.abs(clip.sourceStartOffset - input.sourceSpan.start - clip.startOnTimeline) > TIME_EPSILON
    ) return null;
    timelineCursor += clip.duration;
    videoClips.push(clip);
  }
  if (Math.abs(timelineCursor - input.duration) > TIME_EPSILON) return null;

  const textValues = textTrack && Array.isArray(textTrack.clips) ? textTrack.clips : [];
  const sfxValues = sfxTrack && Array.isArray(sfxTrack.clips) ? sfxTrack.clips : [];
  if (textValues.length > MAX_TEXT_CLIPS || sfxValues.length > MAX_SFX_CLIPS) return null;
  const textClips: TextClip[] = [];
  let captionWords = 0;
  for (const [index, value] of textValues.entries()) {
    const clip = cleanTextClip(value, input.duration, index);
    if (!clip) return null;
    captionWords += clip.style.words?.length ?? 0;
    if (captionWords > MAX_CAPTION_WORDS) return null;
    textClips.push(clip);
  }
  const sfxClips: SFXClip[] = [];
  for (const [index, value] of sfxValues.entries()) {
    const clip = cleanSfxClip(value, input.duration, index);
    if (!clip) return null;
    sfxClips.push(clip);
  }

  const freezeValues = brollTrack && Array.isArray(brollTrack.clips) ? brollTrack.clips : [];
  if (freezeValues.length > MAX_FREEZE_CLIPS) return null;
  const freezeClips: VideoClip[] = [];
  for (const [index, value] of freezeValues.entries()) {
    const raw = object(value);
    const clip = cleanVideoClip(value, input.duration, index, input.sourceVideoId, input.sourceUrl, input.sourceSpan);
    if (!clip || raw?.freezeFrame !== true) return null;
    freezeClips.push({
      ...clip,
      id: `magic_freeze_${index}`,
      name: 'Freeze accent',
      freezeFrame: true,
      audioModifiers: { pitchShiftCents: 0, volume: 0, fadeInSec: 0, fadeOutSec: 0 },
    });
  }

  const now = new Date().toISOString();
  const cleanTrack = (id: string, type: TimelineTrack['type'], clips: TimelineTrack['clips'], zIndex: number): TimelineTrack => ({
    id,
    name: id,
    type,
    isMuted: false,
    isLocked: false,
    zIndex,
    clips,
  });
  return {
    schemaVersion: '1.0.0',
    projectMetadata: {
      id: `magic_${input.sourceVideoId}`,
      title: 'Magic Press',
      targetAspectRatio: '9:16',
      width: WIDTH,
      height: HEIGHT,
      frameRate: FPS,
      visualLook: input.look,
      totalDuration: input.duration,
      createdAt: now,
      updatedAt: now,
    },
    globalAudioTracks: { bgmVolume: 0, duckingEnabled: false },
    tracks: [
      cleanTrack('track-text', 'text', textClips, 30),
      cleanTrack('track-sfx', 'sfx', sfxClips, 20),
      cleanTrack('track-video', 'video', videoClips, 10),
      cleanTrack('track-broll', 'video', freezeClips, 15),
    ],
  };
}

function probeAudio(sourcePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    let stderr = '';
    try {
      child = spawn('ffmpeg', ['-hide_banner', '-i', sourcePath], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch {
      resolve(false);
      return;
    }
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(false);
    }, 15_000);
    timeout.unref();
    child.stderr?.on('data', (buf: Buffer) => {
      stderr = (stderr + buf.toString('utf8')).slice(-12_000);
    });
    child.on('error', () => {
      clearTimeout(timeout);
      resolve(false);
    });
    child.on('close', () => {
      clearTimeout(timeout);
      resolve(/Stream .*: Audio:/i.test(stderr));
    });
  });
}

export interface NativeMagicRenderInput {
  sourcePath: string;
  outputPath: string;
  fontPath: string;
  project: TimelineProject;
  onProgress?: (fraction: number) => void;
}

/** Render the already-directed EDL with native FFmpeg, keeping all caption and SFX assets in a temp directory. */
export async function renderMagicTimeline(input: NativeMagicRenderInput): Promise<{ bytes: number }> {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kontentos-press-'));
  let outputWritten = false;
  try {
    await fs.promises.mkdir(path.dirname(input.outputPath), { recursive: true });
    const hasCaptions = input.project.tracks.some((track) =>
      track.type === 'text' && track.clips.some((clip) => clip.type === 'text' && clip.content.trim())
    );
    let fontMetrics: CaptionFontMetrics | null = null;
    if (hasCaptions) {
      const font = await fs.promises.readFile(input.fontPath);
      const bytes = font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength) as ArrayBuffer;
      fontMetrics = readCaptionFontMetrics(bytes);
      await fs.promises.writeFile(path.join(tempDir, 'font.ttf'), font);
    }
    const audio = await probeAudio(input.sourcePath);
    const sourceUrl = input.project.tracks.find((track) => track.type === 'video')?.clips[0];
    const compiled = compileTimelineToFiltergraph(input.project, {
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      sourceHasAudio: {
        [input.sourcePath]: audio,
        'input.mp4': audio,
        ...(sourceUrl && 'sourceUrl' in sourceUrl && sourceUrl.sourceUrl ? { [sourceUrl.sourceUrl]: audio } : {}),
      },
      captionFontMetrics: fontMetrics,
      captionFormat: 'ass',
    });
    if (compiled.requiredVideoFiles.length !== 1) throw new Error('This Magic edit references more than one source.');

    for (const file of compiled.captionFiles) {
      if (path.basename(file.name) !== file.name) throw new Error('A caption asset has an invalid name.');
      await fs.promises.writeFile(path.join(tempDir, file.name), file.text, 'utf8');
    }
    for (const fileName of compiled.requiredSfxFiles) {
      if (path.basename(fileName) !== fileName) throw new Error('An audio asset has an invalid name.');
      const bytes = fileName.startsWith('bgm_')
        ? generateSyntheticBgmWav(fileName.replace(/^bgm_/, '').replace(/\.wav$/, ''), Math.ceil(compiled.totalDuration) + 1)
        : generateSyntheticSfxWav(fileName.replace(/^sfx_/, '').replace(/\.wav$/, ''));
      await fs.promises.writeFile(path.join(tempDir, fileName), bytes);
    }
    const inputArgs = [...compiled.inputArgs];
    const sourceInput = inputArgs.indexOf('-i');
    if (sourceInput < 0) throw new Error('The render graph has no source input.');
    inputArgs[sourceInput + 1] = input.sourcePath;
    const args = [
      '-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1',
      ...inputArgs,
      '-filter_complex', compiled.filterComplex,
      '-map', compiled.outputVideoLabel,
      '-map', compiled.outputAudioLabel,
      '-t', compiled.totalDuration.toFixed(3),
      '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '1', '-pix_fmt', 'yuv420p', '-crf', '20',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-avoid_negative_ts', 'disabled',
      '-y', input.outputPath,
    ];

    await new Promise<void>((resolve, reject) => {
      let child: ReturnType<typeof spawn>;
      let stdout = '';
      let stderr = '';
      try {
        child = spawn('ffmpeg', args, { cwd: tempDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        const detail = error instanceof Error ? error.message : '';
        reject(new Error(`FFmpeg could not be started${detail ? `: ${detail}` : '.'}`));
        return;
      }
      outputWritten = true;
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('The server render passed its ten-minute limit. Try a shorter take.'));
      }, RENDER_DEADLINE_MS);
      timeout.unref();
      child.stdout?.on('data', (buf: Buffer) => {
        stdout = (stdout + buf.toString('utf8')).slice(-4000);
        const matches = [...stdout.matchAll(/out_time_us=(\d+)/g)];
        const micro = matches.length ? Number(matches[matches.length - 1][1]) : NaN;
        if (Number.isFinite(micro)) input.onProgress?.(Math.min(0.99, micro / 1_000_000 / compiled.totalDuration));
      });
      child.stderr?.on('data', (buf: Buffer) => {
        stderr = (stderr + buf.toString('utf8')).slice(-4000);
      });
      child.on('error', (error) => {
        clearTimeout(timeout);
        reject(new Error(`FFmpeg could not be started${error.message ? `: ${error.message}` : '.'}`));
      });
      child.on('close', (code) => {
        clearTimeout(timeout);
        if (code === 0) {
          resolve();
          return;
        }
        const detail = stderr.trim().split('\n').filter(Boolean).pop() || '';
        reject(new Error(`The server render stopped${code === null ? ' at its time limit' : ` with code ${code}`}${detail ? `: ${detail.slice(0, 220)}` : '.'}`));
      });
    });
    const stat = await fs.promises.stat(input.outputPath);
    if (!stat.size) throw new Error('FFmpeg finished without writing a reel.');
    input.onProgress?.(1);
    return { bytes: stat.size };
  } catch (error) {
    if (outputWritten) await fs.promises.rm(input.outputPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function newMagicRenderId(): string {
  return `vid_${crypto.randomUUID()}`;
}
