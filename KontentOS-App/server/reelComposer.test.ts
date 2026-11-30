import { describe, expect, it } from 'vitest';
import {
  REEL_FINISHES,
  assColour,
  buildCaptionsAss,
  buildFilterGraph,
  cuesForOutput,
  groupWords,
  isEmphasisWord,
  keepRanges,
  mapToOutput,
  outputDuration,
  parseSilences,
  planShots,
  reelSize,
  retimeWords,
  wordsFromCues,
  type ReelFonts,
} from './reelComposer';

const fonts: ReelFonts = {
  heavy: { family: 'Montserrat Black', metrics: null, emScale: 0.8 },
  sans: { family: 'Inter ExtraBold', metrics: null, emScale: 0.82 },
  serif: { family: 'Playfair Display Bold Italic', metrics: null, emScale: 0.86 },
};

describe('reel timing', () => {
  it('parses silencedetect output, including an open trailing silence', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 1.25',
      '[silencedetect @ 0x1] silence_end: 2.1 | silence_duration: 0.85',
      '[silencedetect @ 0x1] silence_start: 9.5',
    ].join('\n');
    expect(parseSilences(stderr, 10)).toEqual([{ start: 1.25, end: 2.1 }, { start: 9.5, end: 10 }]);
  });

  it('cuts long pauses with padding and keeps short ones', () => {
    const keep = keepRanges(10, [{ start: 2, end: 3 }, { start: 5, end: 5.2 }], 0.3);
    expect(keep.length).toBe(2);
    expect(keep[0].start).toBe(0);
    expect(keep[0].end).toBeGreaterThan(2);
    expect(keep[1].start).toBeLessThan(3);
    expect(keep[1].end).toBe(10);
    expect(outputDuration(keep)).toBeLessThan(10);
  });

  it('never trims a take down to nothing', () => {
    expect(keepRanges(8, [{ start: 0, end: 8 }], 0.3)).toEqual([{ start: 0, end: 8 }]);
  });

  it('maps span time onto the trimmed timeline', () => {
    const keep = [{ start: 0, end: 2 }, { start: 3, end: 5 }];
    expect(mapToOutput(1, keep)).toBe(1);
    expect(mapToOutput(2.5, keep)).toBeNull();
    expect(mapToOutput(4, keep)).toBe(3);
  });

  it('spreads cue time over words and re-times them across cuts', () => {
    const words = wordsFromCues([{ start: 0, end: 2, text: 'one two' }, { start: 3, end: 5, text: 'three four' }]);
    expect(words.map((w) => w.word)).toEqual(['one', 'two', 'three', 'four']);
    const retimed = retimeWords(words, [{ start: 0, end: 2 }, { start: 3, end: 5 }]);
    expect(retimed[2].start).toBeCloseTo(2, 2);
    for (let i = 1; i < retimed.length; i += 1) expect(retimed[i].start).toBeGreaterThanOrEqual(retimed[i - 1].start);
  });

  it('splits long shots and alternates framing levels', () => {
    const finish = REEL_FINISHES.hook;
    const keep = [{ start: 0, end: 9 }];
    const words = wordsFromCues([{ start: 0, end: 9, text: 'a b c d e f g h i j k l m n o p q r' }]);
    const shots = planShots(keep, words, finish);
    expect(shots.length).toBeGreaterThan(2);
    expect(shots[0].start).toBe(0);
    expect(shots[shots.length - 1].end).toBe(9);
    for (let i = 1; i < shots.length; i += 1) {
      expect(shots[i].start).toBeCloseTo(shots[i - 1].end, 3);
      expect(shots[i].level).not.toBe(shots[i - 1].level);
    }
  });

  it('re-times caption files to the cut', () => {
    const cues = cuesForOutput([{ start: 0, end: 1, text: 'hi there' }, { start: 4, end: 5, text: 'bye now' }], [{ start: 0, end: 1 }, { start: 4, end: 5 }]);
    expect(cues[1].start).toBeCloseTo(1, 2);
    expect(cues[1].end).toBeLessThanOrEqual(2);
  });
});

describe('reel captions', () => {
  it('groups words at punctuation and size limits', () => {
    const words = wordsFromCues([{ start: 0, end: 3, text: 'This is it. Then one more thing here' }]);
    const groups = groupWords(words, 3);
    expect(groups[0].map((w) => w.word)).toEqual(['This', 'is', 'it.']);
    expect(groups.every((g) => g.length <= 3)).toBe(true);
  });

  it('flags numbers and long content words for emphasis, not filler', () => {
    expect(isEmphasisWord('$500')).toBe(true);
    expect(isEmphasisWord('creators')).toBe(true);
    expect(isEmphasisWord('the')).toBe(false);
    expect(isEmphasisWord('really')).toBe(false);
  });

  it('writes ASS colours as BGR', () => {
    expect(assColour('#FF8800')).toBe('&H0088FF&');
  });

  it('builds a hook title and word-timed caption events', () => {
    const words = wordsFromCues([{ start: 0, end: 4, text: 'Most creators lose three hours editing' }]);
    const ass = buildCaptionsAss({ words, duration: 4, finish: REEL_FINISHES.montage, accent: '#FF7A1A', fonts, hook: 'Stop wasting hours' });
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('STOP WASTING HOURS');
    expect(ass).toContain('\\p1');
    expect((ass.match(/^Dialogue:/gm) || []).length).toBeGreaterThan(10);
    expect(ass).not.toMatch(/\{[^}]*\{/);
  });
});

describe('reel filtergraph', () => {
  const base = {
    keep: [{ start: 0, end: 4 }, { start: 5, end: 8 }],
    shots: [{ start: 0, end: 2, level: 0 }, { start: 2, end: 4, level: 1 }, { start: 4, end: 7, level: 0 }],
    finish: REEL_FINISHES.hook,
    accent: '#FF7A1A',
    duration: 7,
    musicInput: 1,
    sfxInput: 2,
    whooshes: [0.12],
    flashes: [],
    captionsFile: 'captions.ass',
  };

  it('crops vertical sources to fill and ducks music under the voice', () => {
    const { graph } = buildFilterGraph({ ...base, source: { width: 1080, height: 1920, hasAudio: true } });
    expect(graph).toContain('force_original_aspect_ratio=increase');
    expect(graph).not.toContain('boxblur');
    expect(graph).toContain('sidechaincompress');
    expect(graph).toContain("select='between(t,0.000");
    expect(graph).toContain('subtitles=filename=captions.ass');
    expect(graph).toContain('[vout]');
    expect(graph).toContain('[aout]');
  });

  it('puts landscape sources on a blurred fill instead of squashing them', () => {
    const { graph } = buildFilterGraph({ ...base, source: { width: 1920, height: 1080, hasAudio: false } });
    expect(graph).toContain('boxblur');
    expect(graph).toContain('scale=1080:608');
    expect(graph).not.toContain('sidechaincompress');
  });
});

describe('reel size', () => {
  it('renders 720p on a small host and 1080p on a big one', () => {
    expect(reelSize(512 * 1024 ** 2)).toEqual({ width: 720, height: 1280 });
    expect(reelSize(4 * 1024 ** 3)).toEqual({ width: 1080, height: 1920 });
  });

  it('scales the frame and bar to the output size', () => {
    const { videoGraph, audioGraph } = buildFilterGraph({
      keep: [{ start: 0, end: 4 }], shots: [{ start: 0, end: 4, level: 0 }], finish: REEL_FINISHES.hook,
      accent: '#FF7A1A', duration: 4, musicInput: null, sfxInput: null, whooshes: [], flashes: [],
      captionsFile: null, size: { width: 720, height: 1280 }, source: { width: 1080, height: 1920, hasAudio: true },
    });
    expect(videoGraph).toContain('crop=720:1280');
    expect(videoGraph).not.toContain('[0:a]');
    expect(audioGraph).toContain('[0:a]');
    expect(audioGraph).not.toContain('[0:v]');
  });
});

describe('AI edits', () => {
  it('reads common requests without a model', async () => {
    const { parseInstruction, describeTweaks } = await import('./reelTweaks');
    const t = parseInstruction('make the captions bigger and at the top, more zooms, faster, no music, black and white');
    expect(t).toMatchObject({ captionScale: 1.22, captionPosition: 'top', zoom: 'strong', pace: 'fast', music: false, grade: 'bw' });
    expect(describeTweaks(t).length).toBeGreaterThanOrEqual(6);
    expect(parseInstruction('change the hook to "Stop editing for hours"').hook).toBe('Stop editing for hours');
    expect(parseInstruction('green highlight').accent).toBe('#3BE58A');
    expect(parseInstruction('green highlight').captions).toBeUndefined();
  });

  it('drops anything a model invents', async () => {
    const { cleanTweaks } = await import('./reelTweaks');
    expect(cleanTweaks({ zoom: 'extreme', captionScale: 9, accent: 'red', music: 'yes', grade: 'bw' })).toEqual({ captionScale: 1.4, grade: 'bw' });
  });

  it('applies tweaks on top of a style', async () => {
    const { applyTweaks } = await import('./reelTweaks');
    const f = applyTweaks(REEL_FINISHES.hook, { zoom: 'none', captions: 'off', hook: '', shake: false });
    expect(f.zoom).toEqual([1]);
    expect(f.captionsOff).toBe(true);
    expect(f.hook).toBe('none');
    expect(f.shake).toBe(false);
  });
});
