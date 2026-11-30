import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { renderMagicTimeline, sanitizeMagicProject } from './magicRender.js';
import type { TimelineProject, VisualLook } from '../src/lib/timeline.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).error === undefined;
const describeWithFfmpeg = hasFfmpeg ? describe : describe.skip;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kontentos-native-magic-'));

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

function keyframes(length: number) {
  return [
    { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'easeInOut' as const },
    { timeOffset: length, scale: 1.08, position: { x: 0.02, y: 0 }, easing: 'linear' as const },
  ];
}

function rawProject(): TimelineProject {
  const audioModifiers = { pitchShiftCents: 0, volume: 1, fadeInSec: 0, fadeOutSec: 0 };
  return {
    schemaVersion: '1.0.0',
    projectMetadata: {
      id: 'client-controlled', title: 'Client title', targetAspectRatio: '16:9',
      width: 3840, height: 2160, frameRate: 60, visualLook: 'viral', totalDuration: 1.2,
    },
    globalAudioTracks: { bgmVolume: 1, duckingEnabled: true },
    tracks: [
      {
        id: 'text', name: 'Text', type: 'text', isMuted: true, isLocked: true, zIndex: 99,
        clips: [{
          id: 'caption', name: 'Caption', type: 'text', startOnTimeline: 0, duration: 1.2,
          sourceStartOffset: 0, content: 'Hello world.',
          style: {
            fontFamily: 'Client Font', fontSize: 60, colorHex: '#FFFFFF', activeWordColorHex: '#FFE066',
            strokeColorHex: '#000000', strokeWidth: 3, position: 'bottom', animation: 'karaoke',
            words: [{ word: 'Hello', start: 0, end: 0.6 }, { word: 'world.', start: 0.6, end: 1.2 }],
          },
        }],
      },
      {
        id: 'sfx', name: 'SFX', type: 'sfx', isMuted: true, isLocked: true, zIndex: 99,
        clips: [{
          id: 'accent', name: 'Accent', type: 'sfx', sfxAssetId: 'whoosh', startOnTimeline: 0.6,
          duration: 0.2, sourceStartOffset: 0, audioModifiers: { ...audioModifiers, volume: 0.1 },
        }],
      },
      {
        id: 'video', name: 'Video', type: 'video', isMuted: true, isLocked: true, zIndex: 99,
        clips: [
          {
            id: 'a', name: 'A', type: 'video', sourceFileId: 'vid_foreign', sourceUrl: '/uploads/vid_foreign.mp4',
            speedMultiplier: 4, startOnTimeline: 0, duration: 0.6, sourceStartOffset: 0,
            keyframes: keyframes(0.6), audioModifiers,
          },
          {
            id: 'b', name: 'B', type: 'video', sourceFileId: 'vid_foreign', sourceUrl: '/uploads/vid_foreign.mp4',
            speedMultiplier: 0.25, startOnTimeline: 0.6, duration: 0.6, sourceStartOffset: 0.6,
            keyframes: keyframes(0.6), audioModifiers,
            transition: { type: 'flash', durationSec: 0.16 },
          },
        ],
      },
    ],
  };
}

const BASE = {
  duration: 1.2,
  sourceVideoId: 'vid_owned',
  sourceUrl: '/uploads/vid_owned.mp4',
  sourceSpan: { start: 0, end: 1.2 },
  look: 'bold' as VisualLook,
};

function sanitize(project: unknown = rawProject()) {
  return sanitizeMagicProject({ ...BASE, project });
}

const videoClips = (project: any): any[] => project.tracks.find((track: any) => track.type === 'video').clips;
const brollClips = (project: any): any[] => project.tracks.find((track: any) => track.id === 'track-broll').clips;
const textClips = (project: any): any[] => project.tracks.find((track: any) => track.type === 'text').clips;
const sfxClips = (project: any): any[] => project.tracks.find((track: any) => track.type === 'sfx').clips;

describe('Magic edit sanitizer', () => {
  it('keeps a contiguous in-span edit and pins every source and output setting to the server', () => {
    const clean = sanitize();
    expect(clean).not.toBeNull();
    expect(clean?.projectMetadata).toMatchObject({
      targetAspectRatio: '9:16', width: 720, height: 1280, frameRate: 30,
      visualLook: 'bold', totalDuration: 1.2,
    });
    expect(clean?.globalAudioTracks).toEqual({ bgmVolume: 0, duckingEnabled: false });
    expect(clean?.tracks.map((track) => track.type)).toEqual(['text', 'sfx', 'video', 'video']);
    expect(clean?.tracks.find((track) => track.id === 'track-broll')?.clips).toEqual([]);
    expect(clean?.tracks.every((track) => !track.isMuted && !track.isLocked)).toBe(true);
    const videos = clean?.tracks.find((track) => track.type === 'video')?.clips ?? [];
    expect(videos).toHaveLength(2);
    for (const clip of videos) {
      expect(clip).toMatchObject({
        sourceFileId: BASE.sourceVideoId, sourceUrl: BASE.sourceUrl, speedMultiplier: 1,
      });
    }
    expect(videos[1]).toMatchObject({ startOnTimeline: 0.6, sourceStartOffset: 0.6 });
  });

  it.each(['whip', 'glitch', 'zoom'] as const)('accepts the bounded %s transition', (type) => {
    const project = rawProject();
    videoClips(project)[1].transition = { type, durationSec: 0.24 };
    const clean = sanitize(project);
    expect(clean).not.toBeNull();
    expect(videoClips(clean)[1].transition).toEqual({ type, durationSec: 0.24 });
  });

  it('accepts only same-source, muted freeze overlays on the separate track', () => {
    const project = rawProject();
    project.tracks.push({
      id: 'track-broll', name: 'Freeze accents', type: 'video', isMuted: false, isLocked: false, zIndex: 15,
      clips: [{
        id: 'freeze', name: 'Freeze accent', type: 'video', sourceFileId: 'vid_foreign', sourceUrl: '/uploads/foreign.mp4',
        speedMultiplier: 4, startOnTimeline: 0.2, duration: 0.3, sourceStartOffset: 0.2,
        keyframes: [
          { timeOffset: 0, scale: 1.2, position: { x: 0, y: 0 }, easing: 'linear' },
          { timeOffset: 0.3, scale: 1.2, position: { x: 0, y: 0 }, easing: 'linear' },
        ],
        audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0, fadeOutSec: 0 },
        freezeFrame: true,
      }],
    });
    const clean = sanitize(project);
    expect(clean).not.toBeNull();
    expect(brollClips(clean)).toHaveLength(1);
    expect(brollClips(clean)[0]).toMatchObject({
      sourceFileId: BASE.sourceVideoId, sourceUrl: BASE.sourceUrl, speedMultiplier: 1,
      freezeFrame: true, startOnTimeline: 0.2, duration: 0.3, sourceStartOffset: 0.2,
      audioModifiers: { volume: 0 },
    });
  });

  it('refuses a B-roll clip that is not explicitly a freeze', () => {
    const project = rawProject();
    project.tracks.push({
      id: 'track-broll', name: 'B-roll', type: 'video', isMuted: false, isLocked: false, zIndex: 15,
      clips: [{
        ...videoClips(project)[0], startOnTimeline: 0.2, duration: 0.3, sourceStartOffset: 0.2,
        keyframes: [
          { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'linear' },
          { timeOffset: 0.3, scale: 1, position: { x: 0, y: 0 }, easing: 'linear' },
        ],
      }],
    });
    expect(sanitize(project)).toBeNull();
  });

  it.each([
    ['a missing project', { project: null }],
    ['a nonpositive duration', { duration: 0 }],
    ['an excessive duration', { duration: 601 }],
    ['a negative source start', { sourceSpan: { start: -1, end: 1.2 } }],
    ['an empty source span', { sourceSpan: { start: 1, end: 1 } }],
    ['a span that disagrees with the press duration', { sourceSpan: { start: 0, end: 2 } }],
    ['an unknown look', { look: 'acid' }],
  ])('refuses %s', (_name, patch) => {
    expect(sanitizeMagicProject({ ...BASE, project: rawProject(), ...patch } as Parameters<typeof sanitizeMagicProject>[0])).toBeNull();
  });

  const invalidEdits: Array<[string, (project: any) => void]> = [
    ['a missing video track', (project) => { project.tracks = project.tracks.filter((track: any) => track.type !== 'video'); }],
    ['an empty video track', (project) => { videoClips(project).length = 0; }],
    ['a timeline gap', (project) => { videoClips(project)[1].startOnTimeline += 0.1; }],
    ['a four-millisecond timeline gap', (project) => {
      const second = videoClips(project)[1];
      second.startOnTimeline += 0.004;
      second.sourceStartOffset += 0.004;
      second.duration -= 0.004;
      second.keyframes[1].timeOffset -= 0.004;
    }],
    ['overlapping shots', (project) => { videoClips(project)[1].startOnTimeline -= 0.1; }],
    ['a four-millisecond overlap', (project) => {
      const second = videoClips(project)[1];
      second.startOnTimeline -= 0.004;
      second.sourceStartOffset -= 0.004;
      second.duration += 0.004;
      second.keyframes[1].timeOffset += 0.004;
    }],
    ['a shot outside the source span', (project) => { videoClips(project)[1].sourceStartOffset += 2; }],
    ['a source offset before the span', (project) => { videoClips(project)[0].sourceStartOffset = -0.1; }],
    ['a four-millisecond source offset drift', (project) => { videoClips(project)[0].sourceStartOffset = 0.004; }],
    ['an incomplete timeline', (project) => { videoClips(project)[1].duration -= 0.1; }],
    ['a four-millisecond incomplete timeline', (project) => {
      const second = videoClips(project)[1];
      second.duration -= 0.004;
      second.keyframes[1].timeOffset -= 0.004;
    }],
    ['a shot below the minimum duration', (project) => { videoClips(project)[0].duration = 0.079; }],
    ['a first keyframe after the shot opens', (project) => { videoClips(project)[0].keyframes[0].timeOffset = 0.1; }],
    ['a first keyframe inset by four milliseconds', (project) => { videoClips(project)[0].keyframes[0].timeOffset = 0.004; }],
    ['a last keyframe before the shot ends', (project) => { videoClips(project)[0].keyframes[1].timeOffset = 0.5; }],
    ['a last keyframe inset by four milliseconds', (project) => { videoClips(project)[0].keyframes[1].timeOffset = 0.596; }],
    ['duplicate keyframes', (project) => { videoClips(project)[0].keyframes.splice(1, 0, { ...videoClips(project)[0].keyframes[0] }); }],
    ['keyframes less than 80ms apart', (project) => { videoClips(project)[0].keyframes.splice(1, 0, { ...videoClips(project)[0].keyframes[0], timeOffset: 0.04 }); }],
    ['unsorted keyframes', (project) => { videoClips(project)[0].keyframes.reverse(); }],
    ['too many keyframes', (project) => { videoClips(project)[0].keyframes = Array.from({ length: 9 }, () => videoClips(project)[0].keyframes[0]); }],
    ['an unsupported transition', (project) => { videoClips(project)[1].transition.type = 'wipeleft'; }],
    ['an unsupported easing', (project) => { videoClips(project)[0].keyframes[0].easing = 'instant'; }],
    ['an unsafe scale', (project) => { videoClips(project)[0].keyframes[0].scale = 4; }],
    ['too many video clips', (project) => { videoClips(project).push(...Array.from({ length: 79 }, () => videoClips(project)[0])); }],
    ['an oversized caption', (project) => { textClips(project)[0].content = 'x'.repeat(241); }],
    ['too many words in one caption', (project) => {
      textClips(project)[0].style.words = Array.from({ length: 13 }, (_, i) => ({ word: 'word', start: i * 0.05, end: i * 0.05 + 0.04 }));
    }],
    ['an oversized word', (project) => { textClips(project)[0].style.words[0].word = 'x'.repeat(81); }],
    ['a substituted caption word', (project) => { textClips(project)[0].style.words[0].word = 'Goodbye'; }],
    ['reordered caption words', (project) => { textClips(project)[0].style.words.reverse(); }],
    ['an incomplete caption word sequence', (project) => { textClips(project)[0].style.words.pop(); }],
    ['a caption word that starts late', (project) => { textClips(project)[0].style.words[0].start = 0.02; }],
    ['a caption word that ends early', (project) => { textClips(project)[0].style.words[0].end = 0.58; }],
    ['a gap between caption words', (project) => { textClips(project)[0].style.words[1].start = 0.62; }],
    ['overlapping caption words', (project) => { textClips(project)[0].style.words[1].start = 0.58; }],
    ['a word with no duration', (project) => { textClips(project)[0].style.words[0].end = 0; }],
    ['too many caption clips', (project) => { textClips(project).push(...Array.from({ length: 240 }, () => textClips(project)[0])); }],
    ['too many timed words', (project) => {
      const caption = textClips(project)[0];
      caption.style.words = Array.from({ length: 12 }, (_, i) => ({ word: 'word', start: i * 0.1, end: i * 0.1 + 0.09 }));
      textClips(project).push(...Array.from({ length: 133 }, () => structuredClone(caption)));
    }],
    ['an unknown sound effect', (project) => { sfxClips(project)[0].sfxAssetId = 'remote-url'; }],
    ['too many sound effects', (project) => { sfxClips(project).push(...Array.from({ length: 24 }, () => sfxClips(project)[0])); }],
  ];

  it.each(invalidEdits)('refuses %s', (_name, mutate) => {
    const project = rawProject();
    mutate(project);
    expect(sanitize(project)).toBeNull();
  });
});

describeWithFfmpeg('native Magic renderer', () => {
  it('renders a sanitized multi-shot edit with captions, a transition and a cut accent', async () => {
    const sourcePath = path.join(scratch, 'source.mp4');
    const outputPath = path.join(scratch, 'reel.mp4');
    const source = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'testsrc2=size=320x240:rate=15', '-t', '1.2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', sourcePath,
    ], { encoding: 'utf8' });
    expect(source.status, source.stderr).toBe(0);

    const project = sanitize();
    expect(project).not.toBeNull();
    if (!project) throw new Error('the valid fixture was refused');
    const progress: number[] = [];
    const rendered = await renderMagicTimeline({
      sourcePath,
      outputPath,
      fontPath: path.resolve(process.cwd(), 'public/fonts/font.ttf'),
      project,
      onProgress: (fraction) => progress.push(fraction),
    });

    expect(rendered.bytes).toBeGreaterThan(1000);
    expect(fs.statSync(outputPath).size).toBe(rendered.bytes);
    expect(progress.at(-1)).toBe(1);
    const inspected = spawnSync('ffmpeg', ['-hide_banner', '-i', outputPath], { encoding: 'utf8' });
    expect(inspected.stderr).toContain('720x1280');
    expect(inspected.stderr).toMatch(/Audio: aac/);
  });

  it.each(['whip', 'glitch', 'zoom'] as const)('renders the native %s transition with captions intact', async (type) => {
    const sourcePath = path.join(scratch, `source-${type}.mp4`);
    const outputPath = path.join(scratch, `reel-${type}.mp4`);
    const source = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'testsrc2=size=320x240:rate=15', '-t', '1.2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', sourcePath,
    ], { encoding: 'utf8' });
    expect(source.status, source.stderr).toBe(0);
    const raw = rawProject();
    videoClips(raw)[1].transition = { type, durationSec: 0.24 };
    const project = sanitize(raw);
    expect(project).not.toBeNull();
    if (!project) throw new Error('the transition fixture was refused');

    const rendered = await renderMagicTimeline({
      sourcePath,
      outputPath,
      fontPath: path.resolve(process.cwd(), 'public/fonts/font.ttf'),
      project,
    });

    expect(rendered.bytes).toBeGreaterThan(1000);
    const inspected = spawnSync('ffmpeg', ['-hide_banner', '-i', outputPath], { encoding: 'utf8' });
    expect(inspected.stderr).toContain('720x1280');
    expect(inspected.stderr).toMatch(/Audio: aac/);
  });

  it('renders a freeze accent as a real held frame on the timeline', async () => {
    const sourcePath = path.join(scratch, 'source-freeze.mp4');
    const outputPath = path.join(scratch, 'reel-freeze.mp4');
    const source = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'testsrc2=size=320x240:rate=15', '-t', '1.2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', sourcePath,
    ], { encoding: 'utf8' });
    expect(source.status, source.stderr).toBe(0);
    const raw = rawProject();
    textClips(raw).length = 0;
    sfxClips(raw).length = 0;
    videoClips(raw).forEach((clip) => {
      clip.keyframes = [
        { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'linear' },
        { timeOffset: clip.duration, scale: 1, position: { x: 0, y: 0 }, easing: 'linear' },
      ];
      clip.transition = undefined;
    });
    raw.tracks.push({
      id: 'track-broll', name: 'Freeze accents', type: 'video', isMuted: false, isLocked: false, zIndex: 15,
      clips: [{
        id: 'freeze', name: 'Freeze accent', type: 'video', sourceFileId: 'vid_foreign', sourceUrl: '/uploads/foreign.mp4',
        speedMultiplier: 1, startOnTimeline: 0.4, duration: 0.4, sourceStartOffset: 0,
        keyframes: [
          { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'linear' },
          { timeOffset: 0.4, scale: 1, position: { x: 0, y: 0 }, easing: 'linear' },
        ],
        audioModifiers: { pitchShiftCents: 0, volume: 0, fadeInSec: 0, fadeOutSec: 0 },
        freezeFrame: true,
      }],
    });
    const project = sanitizeMagicProject({ ...BASE, look: 'original', project: raw });
    expect(project).not.toBeNull();
    if (!project) throw new Error('the freeze fixture was refused');

    await renderMagicTimeline({
      sourcePath,
      outputPath,
      fontPath: path.resolve(process.cwd(), 'public/fonts/font.ttf'),
      project,
    });
    const clock = spawnSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=start_time',
      '-of', 'default=noprint_wrappers=1:nokey=1', outputPath,
    ], { encoding: 'utf8' });
    expect(clock.stdout.trim()).toBe('0.000000');
    const inspected = spawnSync('ffmpeg', [
      '-hide_banner', '-i', outputPath, '-vf', 'freezedetect=n=-60dB:d=0.25', '-an', '-f', 'null', '-',
    ], { encoding: 'utf8' });
    const start = Number(inspected.stderr.match(/freeze_start:\s*([0-9.]+)/)?.[1]);
    const end = Number(inspected.stderr.match(/freeze_end:\s*([0-9.]+)/)?.[1]);
    expect(start, inspected.stderr).toBeCloseTo(0.4, 1);
    expect(end, inspected.stderr).toBeCloseTo(0.8, 1);
  });
});
