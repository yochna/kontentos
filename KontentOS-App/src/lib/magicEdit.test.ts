import { describe, expect, it } from 'vitest';
import type { TimedCue } from './captionFiles';
import { buildMagicTimelineProject, MAGIC_FPS, MAGIC_HEIGHT, MAGIC_WIDTH } from './magicEdit';
import { PRESS_STYLES, type PressPlan } from './press';
import type { PressDirectorPlan } from './pressDirector';
import type { SFXClip, TextClip, VideoClip } from './timeline';

const plan: PressPlan = {
  span: { start: 2, end: 26 },
  duration: 24,
  targetAspect: '9:16',
  source: {
    videoId: 'source_1',
    fileUrl: '/uploads/source.mp4',
    fileSize: 2_000_000,
    duration: 30,
    aspectRatio: '16:9',
  },
  shortened: false,
};

const cues: TimedCue[] = Array.from({ length: 8 }, (_, index) => ({
  start: index * 3,
  end: (index + 1) * 3,
  text: `Phrase ${index + 1} keeps the real words`,
}));

function build(styleIndex: number, burnCaptions = true, overrides: Partial<typeof plan> = {}) {
  return buildMagicTimelineProject({
    plan: { ...plan, ...overrides },
    style: PRESS_STYLES[styleIndex],
    cues,
    detectedBoundaries: [8, 16],
    burnCaptions,
    title: 'The real source title',
    brand: { palette: ['#112233'], catchphrase: 'Keep creating' },
  });
}

function trackClips<T extends VideoClip | TextClip | SFXClip>(project: ReturnType<typeof build>['project'], type: T['type']): T[] {
  return (project.tracks.find((track) => track.type === type)?.clips || []) as T[];
}

describe('buildMagicTimelineProject', () => {
  it('maps every directed shot to contiguous, frame-accurate source trims', () => {
    for (let index = 0; index < PRESS_STYLES.length; index += 1) {
      const { project, plan: edit } = build(index);
      const clips = trackClips<VideoClip>(project, 'video');
      expect(project.projectMetadata.totalDuration).toBe(24);
      expect(project.projectMetadata.width).toBe(MAGIC_WIDTH);
      expect(project.projectMetadata.height).toBe(MAGIC_HEIGHT);
      expect(project.projectMetadata.frameRate).toBe(MAGIC_FPS);
      expect(clips).toHaveLength(edit.shotCount);
      expect(clips[0].startOnTimeline).toBe(0);
      expect(clips.at(-1)!.startOnTimeline + clips.at(-1)!.duration).toBe(24);
      expect(clips.every((clip) => clip.sourceUrl === plan.source.fileUrl)).toBe(true);
      clips.slice(1).forEach((clip, clipIndex) => {
        expect(clip.startOnTimeline).toBeCloseTo(
          clips[clipIndex].startOnTimeline + clips[clipIndex].duration,
          2
        );
        expect(clip.sourceStartOffset).toBeCloseTo(
          clips[clipIndex].sourceStartOffset + clips[clipIndex].duration,
          2
        );
      });
    }
  });

  it('preserves every spoken word and its cue timing while changing caption treatment by style', () => {
    for (let index = 0; index < PRESS_STYLES.length; index += 1) {
      const { project } = build(index);
      const captions = trackClips<TextClip>(project, 'text').filter((clip) => clip.id.startsWith('magic_caption_'));
      const rebuilt = captions.map((clip) => ({
        start: clip.startOnTimeline,
        end: clip.startOnTimeline + clip.duration,
        text: clip.content,
      }));
      expect(rebuilt.map((cue) => cue.text).join(' ')).toBe(cues.map((cue) => cue.text).join(' '));
      expect(rebuilt[0].start).toBe(cues[0].start);
      expect(rebuilt.at(-1)!.end).toBeCloseTo(cues.at(-1)!.end, 2);
      expect(captions.every((clip) => (clip.style.words?.length ?? 0) > 0)).toBe(true);
    }

    const animations = PRESS_STYLES.map((_, index) =>
      trackClips<TextClip>(build(index).project, 'text').find((clip) => clip.id.startsWith('magic_caption_'))!.style.animation
    );
    expect(new Set(animations)).toEqual(new Set(['bannerPill', 'kineticWave', 'karaoke', 'fade', 'none']));
  });

  it('uses different grades, transitions and restrained sound design without inventing footage', () => {
    const montage = build(1);
    const story = build(3);
    const documentary = build(4);
    expect(montage.project.projectMetadata.visualLook).toBe('viral');
    expect(story.project.projectMetadata.visualLook).toBe('cinematic');
    expect(trackClips<VideoClip>(montage.project, 'video').some((clip) => clip.transition?.type === 'flash')).toBe(true);
    expect(trackClips<VideoClip>(story.project, 'video').some((clip) => clip.transition?.type === 'fadeblack')).toBe(true);
    expect(trackClips<SFXClip>(montage.project, 'sfx').every((clip) => clip.sfxAssetId === 'whoosh' && clip.audioModifiers.volume <= 0.12)).toBe(true);
    expect(trackClips<SFXClip>(documentary.project, 'sfx')).toEqual([]);
    const montageCaption = trackClips<TextClip>(montage.project, 'text').find((clip) => clip.id.startsWith('magic_caption_'))!;
    const hookCaption = trackClips<TextClip>(build(0).project, 'text').find((clip) => clip.id.startsWith('magic_caption_'))!;
    expect(montageCaption.style.bannerPillColorHex).toBe('rgba(8,10,12,0.34)');
    expect(montageCaption.style.activeWordColorHex).toBe('#FFE066');
    expect(hookCaption.style.bannerPillColorHex).not.toBe(montageCaption.style.bannerPillColorHex);
    expect(trackClips<VideoClip>(montage.project, 'video')[1].keyframes[0].scale).toBeGreaterThan(
      trackClips<VideoClip>(build(0).project, 'video')[1].keyframes[0].scale
    );
    expect(new Set(trackClips<VideoClip>(montage.project, 'video').map((clip) => clip.sourceUrl))).toEqual(
      new Set([plan.source.fileUrl])
    );
  });

  it('lifts dark brand accents and keeps caption outlines readable on light footage', () => {
    for (const styleIndex of [2, 5]) {
      const caption = trackClips<TextClip>(build(styleIndex).project, 'text').find((clip) => clip.id.startsWith('magic_caption_'))!;
      const accent = caption.style.activeWordColorHex!;
      const channels = [1, 3, 5].map((offset) => Number.parseInt(accent.slice(offset, offset + 2), 16));
      const luminance = (channels[0] * 299 + channels[1] * 587 + channels[2] * 114) / 1000;
      expect(accent).not.toBe('#112233');
      expect(luminance).toBeGreaterThanOrEqual(145);
      expect(caption.style.strokeWidth).toBeGreaterThanOrEqual(3);
    }
    const minimal = trackClips<TextClip>(build(4).project, 'text').find((clip) => clip.id.startsWith('magic_caption_'))!;
    expect(minimal.style.strokeWidth).toBeGreaterThanOrEqual(3);
  });

  it('adds timed hook and brand bookends without extending the reel', () => {
    const { project } = build(1);
    const text = trackClips<TextClip>(project, 'text');
    expect(text.find((clip) => clip.id === 'magic_intro_hook')?.content).toBe(cues[0].text);
    expect(text.find((clip) => clip.id === 'magic_intro_repeat')?.content).toBe('Phrase 1 keeps the real');
    expect(text.find((clip) => clip.id === 'magic_outro_brand')?.content).toBe('Keep creating');
    expect(text.every((clip) => clip.startOnTimeline >= 0 && clip.startOnTimeline + clip.duration <= 24.001)).toBe(true);
  });

  it('keeps sidecar-only captions possible and refuses undrawable burn-in honestly', () => {
    expect(trackClips<TextClip>(build(0, false).project, 'text')).toEqual([]);
    expect(() => buildMagicTimelineProject({
      plan,
      style: PRESS_STYLES[0],
      cues: [{ start: 0, end: 1, text: 'नमस्ते दोस्तों' }],
      detectedBoundaries: [],
      burnCaptions: true,
    })).toThrow(/script the caption font cannot draw/);
  });

  it('turns a director plan into exact caption, punch, freeze and sound decisions', () => {
    const director: PressDirectorPlan = {
      version: 1,
      rationale: 'Hold the proof, then hit the payoff.',
      pace: 'balanced',
      hookWord: 0,
      payoffWord: 3,
      cutWords: [2],
      punchWords: [3],
      freezeWords: [2],
      transitions: [{ wordIndex: 2, type: 'glitch' }],
      captionGroups: [[0, 1], [2, 3]],
      sfx: [{ wordIndex: 1, asset: 'pop' }],
      opening: 'straight',
      ending: 'hold',
    };
    const { project, plan: edit } = buildMagicTimelineProject({
      plan,
      style: PRESS_STYLES[1],
      cues: [{ start: 0, end: 4, text: 'One two three four' }],
      detectedBoundaries: [],
      burnCaptions: true,
      director,
    });
    const captions = trackClips<TextClip>(project, 'text').filter((clip) => clip.id.startsWith('magic_caption_directed_'));
    expect(captions.map((clip) => clip.content)).toEqual(['One two', 'three four']);
    expect(captions.map((clip) => clip.startOnTimeline)).toEqual([0, 1.6]);
    expect(captions[1].style.words).toEqual([
      { word: 'three', start: 0, end: 1.333 },
      { word: 'four', start: 1.333, end: 2.4 },
    ]);
    const videos = trackClips<VideoClip>(project, 'video');
    expect(videos.find((clip) => clip.startOnTimeline === 1.6)?.transition?.type).toBe('glitch');
    const punched = videos.find((clip) => clip.startOnTimeline <= 2.933 && clip.startOnTimeline + clip.duration > 2.933)!;
    expect(punched.keyframes).toHaveLength(5);
    expect(Math.max(...punched.keyframes.map((frame) => frame.scale))).toBeGreaterThanOrEqual(1.25);
    const freezes = project.tracks.find((track) => track.id === 'track-broll')?.clips as VideoClip[];
    expect(freezes).toHaveLength(1);
    expect(freezes[0]).toMatchObject({
      freezeFrame: true, startOnTimeline: 1.6, duration: 0.3, sourceStartOffset: 3.6,
    });
    expect(freezes[0].audioModifiers.volume).toBe(0);
    expect(edit.freezes).toHaveLength(1);
    expect(trackClips<SFXClip>(project, 'sfx')).toEqual([
      expect.objectContaining({ sfxAssetId: 'pop', startOnTimeline: 0.8, duration: 0.18 }),
    ]);
    const text = trackClips<TextClip>(project, 'text');
    expect(text.find((clip) => clip.id === 'magic_payoff')?.content).toBe('three four');
    expect(text.some((clip) => clip.id === 'magic_intro_hook' || clip.id === 'magic_outro_brand')).toBe(false);
  });

  it('does not mutate the press plan, style or transcript', () => {
    const before = JSON.stringify({ plan, cues, styles: PRESS_STYLES });
    PRESS_STYLES.forEach((_, index) => build(index));
    expect(JSON.stringify({ plan, cues, styles: PRESS_STYLES })).toBe(before);
  });
});
