import { describe, expect, it } from 'vitest';
import { compileTimelineToFiltergraph } from './ffmpegFilterCompiler';
import type { TimelineProject, TextClip, VideoClip, SFXClip } from '@/lib/timeline';

function videoClip(overrides: Partial<VideoClip> = {}): VideoClip {
  return {
    id: 'video_0',
    name: 'Clip',
    type: 'video',
    startOnTimeline: 0,
    duration: 2,
    sourceStartOffset: 1,
    sourceFileId: 'file_1',
    sourceUrl: '/uploads/a.mp4',
    speedMultiplier: 1,
    keyframes: [{ timeOffset: 0.5, scale: 1.35, position: { x: 0, y: 0 }, easing: 'easeInOut' }],
    audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0, fadeOutSec: 0 },
    ...overrides,
  };
}

function caption(overrides: Partial<TextClip> = {}): TextClip {
  return {
    id: 'caption_0',
    name: 'Caption',
    type: 'text',
    startOnTimeline: 0.2,
    duration: 1.5,
    sourceStartOffset: 0,
    content: 'Make one thing well.',
    style: {
      fontFamily: 'system-ui',
      fontSize: 60,
      colorHex: '#FFFFFF',
      activeWordColorHex: '#FFE066',
      strokeColorHex: '#000000',
      strokeWidth: 6,
      position: 'bottom',
      animation: 'karaoke',
      words: [
        { word: 'Make', start: 0, end: 0.3 },
        { word: 'one', start: 0.3, end: 0.6 },
        { word: 'thing', start: 0.6, end: 1.0 },
        { word: 'well.', start: 1.0, end: 1.4 },
      ],
    },
    ...overrides,
  };
}

function sfxClip(overrides: Partial<SFXClip> = {}): SFXClip {
  return {
    id: 'sfx_0',
    name: 'Pop',
    type: 'sfx',
    sfxAssetId: 'pop',
    startOnTimeline: 0.5,
    duration: 0.4,
    sourceStartOffset: 0,
    audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0, fadeOutSec: 0 },
    ...overrides,
  };
}

function project(overrides: { clips?: VideoClip[]; captions?: TextClip[]; sfx?: SFXClip[]; bgm?: string } = {}): TimelineProject {
  return {
    schemaVersion: '1.0.0',
    projectMetadata: {
      id: 'project_1',
      title: 'Compiler test',
      targetAspectRatio: '9:16',
      width: 1080,
      height: 1920,
      frameRate: 30,
      totalDuration: 2,
    },
    globalAudioTracks: {
      backgroundMusicAssetId: overrides.bgm,
      bgmVolume: 0.25,
      duckingEnabled: true,
    },
    tracks: [
      {
        id: 'track-video', name: 'Primary Video', type: 'video',
        isMuted: false, isLocked: false, zIndex: 10,
        clips: overrides.clips ?? [videoClip()],
      },
      {
        id: 'track-text', name: 'Kinetic Captions', type: 'text',
        isMuted: false, isLocked: false, zIndex: 30,
        clips: overrides.captions ?? [caption()],
      },
      {
        id: 'track-sfx', name: 'SFX Overlays', type: 'sfx',
        isMuted: false, isLocked: false, zIndex: 20,
        clips: overrides.sfx ?? [],
      },
    ],
  };
}

describe('compileTimelineToFiltergraph', () => {
  it('uses crop-fill, caption files and word highlights instead of a letterboxed inline text graph', () => {
    const compiled = compileTimelineToFiltergraph(project(), {
      sourceHasAudio: { '/uploads/a.mp4': false },
    });

    expect(compiled.filterComplex).toContain('force_original_aspect_ratio=increase');
    expect(compiled.filterComplex).toContain('crop=1080:1920');
    expect(compiled.filterComplex).not.toContain('pad=');
    expect(compiled.hasCaptions).toBe(true);
    expect(compiled.requiredCaptionFiles.length).toBeGreaterThan(1);
    expect(compiled.filterComplex).toContain('fontfile=font.ttf');
    expect(compiled.filterComplex).toContain('textfile=cap_000_0.txt');
    expect(compiled.filterComplex).toContain('textfile=word_000_000.txt');
    expect(compiled.filterComplex).toContain('fontcolor=0xFFE066');
    expect(compiled.captionFiles.some((file) => file.text === 'thing')).toBe(true);
    // Clean captions are outlined text, not a black bar; and the anchor matches the preview's
    // bottom-anchored overlay rather than the old fixed-height guess.
    expect(compiled.filterComplex).not.toContain('box=1');
    expect(compiled.filterComplex).toContain('y=1566');
  });

  it('bakes the restrained shared look grade before drawing clean captions', () => {
    const graded = project();
    graded.projectMetadata.visualLook = 'bold';
    const compiled = compileTimelineToFiltergraph(graded, {
      sourceHasAudio: { '/uploads/a.mp4': false },
    });

    expect(compiled.filterComplex).toContain('eq=contrast=1.24:brightness=0.006:saturation=1.32');
    expect(compiled.filterComplex).toContain('vignette=PI/4.5');
    expect(compiled.filterComplex).toContain('[v_graded]');
    expect(compiled.filterComplex.indexOf('[v_graded]')).toBeLessThan(
      compiled.filterComplex.indexOf('[v_captioned]')
    );
  });

  it('exports the manual original look without adding a grade or vignette', () => {
    const untouched = project();
    untouched.projectMetadata.visualLook = 'original';
    const compiled = compileTimelineToFiltergraph(untouched, {
      sourceHasAudio: { '/uploads/a.mp4': false },
    });

    expect(compiled.filterComplex).not.toContain('[v_graded]');
    expect(compiled.filterComplex).not.toContain('vignette=');
    expect(compiled.filterComplex).toContain('format=yuv420p[vout]');
  });

  it('keeps the box only for the solid-pill caption preset', () => {
    const base = caption();
    const pill = compileTimelineToFiltergraph(
      project({
        captions: [
          caption({
            style: {
              ...base.style,
              animation: 'bannerPill',
              bannerPillColorHex: 'rgba(12, 34, 56, 0.56)',
            },
          }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    expect(pill.filterComplex).toContain('box=1');
    expect(pill.filterComplex).toContain('boxcolor=0x0c2238@0.56');
    expect(pill.filterComplex).toContain('boxborderw=');
    const activeWord = pill.filterComplex.slice(pill.filterComplex.indexOf('textfile=word_000_000.txt'));
    expect(activeWord).toContain('box=1');
    expect(activeWord).toContain('borderw=6');
    expect(activeWord).toContain('shadowx=3');
    expect(activeWord).not.toContain('between(t,');
  });

  it('keeps each caption’s own size, colour and position in the burn-in', () => {
    const base = caption();
    const compiled = compileTimelineToFiltergraph(
      project({
        captions: [
          caption({ id: 'caption_a', startOnTimeline: 0.2, duration: 0.8 }),
          caption({
            id: 'caption_b',
            startOnTimeline: 1.1,
            duration: 0.8,
            content: 'A different line.',
            style: {
              ...base.style,
              fontSize: 40,
              colorHex: '#00FF00',
              position: 'top',
              words: [],
            },
          }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    expect(compiled.filterComplex).toContain('fontsize=60');
    expect(compiled.filterComplex).toContain('fontsize=40');
    expect(compiled.filterComplex).toContain('fontcolor=0xFFFFFF');
    expect(compiled.filterComplex).toContain('fontcolor=0x00FF00');
    // The second cue is top-anchored, so it must not inherit the first cue's 1566px bottom line.
    expect(compiled.filterComplex).toContain('y=317');
  });

  it('replaces a missing source audio stream with real silence in the graph', () => {
    const silent = compileTimelineToFiltergraph(project(), {
      sourceHasAudio: { '/uploads/a.mp4': false },
    });
    expect(silent.filterComplex).toContain('anullsrc=r=44100:cl=stereo');
    expect(silent.filterComplex).not.toContain('[0:a:0]');

    const withAudio = compileTimelineToFiltergraph(project(), {
      sourceHasAudio: { '/uploads/a.mp4': true },
    });
    expect(withAudio.filterComplex).toContain('[0:a:0]atrim=start=1.000');
  });

  it('attaches the audio output label to the last filter without an empty graph step', () => {
    const compiled = compileTimelineToFiltergraph(project({ captions: [] }), {
      sourceHasAudio: { '/uploads/a.mp4': true },
    });

    expect(compiled.filterComplex).toMatch(
      /aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo\[a_seg_0(?:_\d+)?\]/
    );
    expect(compiled.filterComplex).not.toContain('stereo,[a_seg_0');
    expect(compiled.filterComplex.split(';').every((step) => step.trim().length > 0)).toBe(true);
  });

  it('keeps BGM and SFX inputs in sync with their filter indices', () => {
    const compiled = compileTimelineToFiltergraph(
      project({
        bgm: 'lofi',
        sfx: [{
          id: 'sfx_0', name: 'Pop', type: 'sfx', sfxAssetId: 'pop',
          startOnTimeline: 0.5, duration: 0.4, sourceStartOffset: 0,
          audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0, fadeOutSec: 0 },
        }],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    expect(compiled.inputArgs).toEqual([
      '-i', 'input.mp4',
      '-i', 'bgm_lofi.wav',
      '-i', 'sfx_pop.wav',
    ]);
    expect(compiled.filterComplex).toContain('[1:a:0]aloop=');
    expect(compiled.filterComplex).toContain('[2:a:0]adelay=500:all=1');
  });

  it('uses one input per SFX asset even when that sound fires repeatedly', () => {
    const compiled = compileTimelineToFiltergraph(
      project({
        captions: [],
        sfx: [
          sfxClip({ id: 'sfx_0', startOnTimeline: 0.5 }),
          sfxClip({ id: 'sfx_1', startOnTimeline: 1.2 }),
          sfxClip({ id: 'sfx_2', sfxAssetId: 'whoosh', startOnTimeline: 0.8 }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    expect(compiled.requiredSfxFiles).toEqual(['sfx_pop.wav', 'sfx_whoosh.wav']);
    expect(compiled.inputArgs).toEqual([
      '-i', 'input.mp4',
      '-i', 'sfx_pop.wav',
      '-i', 'sfx_whoosh.wav',
    ]);
    expect(compiled.filterComplex).toContain('[1:a:0]adelay=500:all=1');
    expect(compiled.filterComplex).toContain('[1:a:0]adelay=1200:all=1');
    expect(compiled.filterComplex).toContain('[2:a:0]adelay=800:all=1');
  });

  it('fades real source audio in and out from the clip modifier values', () => {
    const compiled = compileTimelineToFiltergraph(
      project({
        captions: [],
        clips: [
          videoClip({
            audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0.25, fadeOutSec: 0.4 },
          }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': true } }
    );

    expect(compiled.filterComplex).toContain('afade=t=in:st=0:d=0.250');
    // Fade-out belongs to the final punch subsegment, not the whole pre-punch clip.
    expect(compiled.filterComplex).toContain('afade=t=out:st=1.100:d=0.400');

    const silent = compileTimelineToFiltergraph(
      project({
        captions: [],
        clips: [
          videoClip({
            audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0.25, fadeOutSec: 0.4 },
          }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );
    expect(silent.filterComplex).not.toContain('afade=');
  });

  it('surfaces captions the bundled font cannot draw instead of shipping empty boxes', () => {
    expect(() =>
      compileTimelineToFiltergraph(project({ captions: [caption({ content: 'नमस्ते दोस्तों', style: { ...caption().style, words: [] } })] }))
    ).toThrow(/no readable text/);
  });

  it('strips emoji decoration from generated captions and keeps the readable words', () => {
    const compiled = compileTimelineToFiltergraph(
      project({
        captions: [
          caption({
            content: '🚨 Ship it 🔥 1️⃣ today',
            style: {
              ...caption().style,
              words: [
                { word: '🚨 Ship', start: 0, end: 0.5 },
                { word: 'it', start: 0.5, end: 0.8 },
                { word: '🔥 1️⃣ today', start: 0.8, end: 1.4 },
              ],
            },
          }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    expect(compiled.hasCaptions).toBe(true);
    const burned = compiled.captionFiles.map((file) => file.text).join(' ');
    expect(burned).toContain('Ship it');
    expect(burned).toContain('1 today');
    expect(burned).not.toMatch(/[\u{1F000}-\u{1FAFF}]/u);
  });

  it('places segments at their timeline positions, including gaps', () => {
    const compiled = compileTimelineToFiltergraph(
      project({
        clips: [
          videoClip({ id: 'a', startOnTimeline: 0, duration: 0.5 }),
          videoClip({ id: 'b', startOnTimeline: 1, duration: 0.5, sourceStartOffset: 4 }),
        ],
        captions: [],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    expect(compiled.filterComplex).toContain('d=0.500,setsar=1[v_gap_1]');
    expect(compiled.filterComplex).toContain('a_gap_1');
    expect(compiled.filterComplex).toContain('trim=start=4.000:duration=0.500');
    expect(compiled.filterComplex).toContain('concat=n=4:v=1:a=1');
  });

  it('forces square pixels on every concat input so zoomed clips cannot trigger an SAR mismatch', () => {
    const compiled = compileTimelineToFiltergraph(
      project({
        captions: [],
        clips: [
          videoClip({
            id: 'zoomed',
            startOnTimeline: 0,
            duration: 0.5,
            keyframes: [{ timeOffset: 0, scale: 1.3, position: { x: 0, y: 0 }, easing: 'easeInOut' }],
          }),
          videoClip({ id: 'plain', startOnTimeline: 1, duration: 0.5, sourceStartOffset: 4, keyframes: [] }),
        ],
      }),
      { sourceHasAudio: { '/uploads/a.mp4': false } }
    );

    const chains = compiled.filterComplex.split(';').map((chain) => chain.trim());
    const concatChain = chains.find((chain) => chain.includes('concat='));
    expect(concatChain, 'expected a multi-segment concat').toBeDefined();

    // Pull the video labels handed to concat (e.g. [v_gap_1][a_gap_1][v_seg_0][a_seg_0]...).
    const concatInputs = concatChain!.slice(0, concatChain!.indexOf('concat='));
    const videoLabels = concatInputs.match(/\[v_[^\]]+\]/g) ?? [];
    expect(videoLabels.length).toBeGreaterThan(1);

    for (const label of videoLabels) {
      const definingChain = chains.find((chain) => chain.endsWith(label));
      expect(definingChain, `no chain defines ${label}`).toBeDefined();
      expect(definingChain, `${label} would reach concat with a non-square SAR`).toContain('setsar=1');
    }

    // The zoomed clip must normalise SAR again *after* its second scale, which is exactly where the
    // 3368:3375 drift used to survive into concat.
    const zoomChain = chains.find((chain) => chain.endsWith('[v_seg_0]'))!;
    expect(zoomChain).toContain('crop=w=');
    // Everything after the zoom's second scale must still normalise SAR before the segment label.
    const afterZoomScale = zoomChain.split('scale=1080:1920').pop()!;
    expect(afterZoomScale).toContain('setsar=1');
  });
});

describe('Magic motion and caption treatments', () => {
  it('compiles an eased scale-and-position move into a real zoompan expression', () => {
    const compiled = compileTimelineToFiltergraph(project({
      captions: [],
      clips: [videoClip({
        keyframes: [
          { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'easeInOut' },
          { timeOffset: 2, scale: 1.2, position: { x: 0.035, y: -0.012 }, easing: 'linear' },
        ],
      })],
    }), { sourceHasAudio: { '/uploads/a.mp4': false } });

    expect(compiled.filterComplex).toContain("zoompan=z='(1.0000+0.2000*(");
    expect(compiled.filterComplex).toContain("x='(iw-iw/zoom)*(0.5+(0.0000+0.0350*");
    expect(compiled.filterComplex).toContain("y='(ih-ih/zoom)*(0.5+(0.0000+-0.0120*");
    expect(compiled.filterComplex).toContain(':d=1:s=1080x1920:fps=30');
    expect(compiled.filterComplex).not.toContain('.toFixed');
    expect(compiled.filterComplex).not.toContain('xfade');
  });

  it('fades outline captions at their own cue bounds', () => {
    const base = caption();
    const compiled = compileTimelineToFiltergraph(project({
      captions: [caption({ style: { ...base.style, animation: 'fade' } })],
    }), { sourceHasAudio: { '/uploads/a.mp4': false } });

    expect(compiled.filterComplex).toContain(
      "alpha='min(min(max(0,(t-0.200)/0.12),max(0,(1.700-t)/0.12)),1)'"
    );
  });

  it('draws minimal captions without redundant active-word files', () => {
    const base = caption();
    const compiled = compileTimelineToFiltergraph(project({
      captions: [caption({ style: { ...base.style, animation: 'none' } })],
    }), { sourceHasAudio: { '/uploads/a.mp4': false } });

    expect(compiled.hasCaptions).toBe(true);
    expect(compiled.captionFiles.some((file) => file.name.startsWith('cap_'))).toBe(true);
    expect(compiled.captionFiles.some((file) => file.name.startsWith('word_'))).toBe(false);
  });

  it('compiles native captions as one ASS layer with exclusive word timings', () => {
    const compiled = compileTimelineToFiltergraph(project({
      captions: [caption({ duration: 1.4 })],
    }), {
      sourceHasAudio: { '/uploads/a.mp4': false },
      captionFormat: 'ass',
      captionFontMetrics: { unitsPerEm: 1000, advances: {}, family: 'Caption Test' },
    });

    expect(compiled.filterComplex).toContain('subtitles=filename=captions.ass:fontsdir=.');
    expect(compiled.filterComplex).not.toContain('drawtext=');
    expect(compiled.captionFiles).toHaveLength(1);
    const ass = compiled.captionFiles[0].text;
    const events = ass.split(/\r?\n/).filter((line) => line.startsWith('Dialogue:'));
    expect(events).toHaveLength(4);
    expect(events[0]).toContain('0:00:00.20,0:00:00.50');
    expect(events[0].toLowerCase()).toContain('{\\c&h0066e0ff}make{\\c&h00ffffff}');
    expect(events[3]).toContain('0:00:01.20,0:00:01.60');
    expect(ass).toContain('Style: Magic_000,Caption Test,60,');
  });

  it('writes complete ASS style rows so native captions keep their size and pill', () => {
    const base = caption();
    const compiled = compileTimelineToFiltergraph(project({
      captions: [caption({
        style: {
          ...base.style,
          animation: 'bannerPill',
          fontSize: 72,
          bannerPillColorHex: 'rgba(255,224,102,0.96)',
        },
      })],
    }), {
      width: 720,
      height: 1280,
      sourceHasAudio: { '/uploads/a.mp4': false },
      captionFormat: 'ass',
    });
    const ass = compiled.captionFiles[0].text;
    const styleRows = ass.split(/\r?\n/)
      .filter((line) => line.startsWith('Style:'))
      .filter((line) => line.includes('Magic_000'));

    expect(styleRows).toHaveLength(1);
    expect(styleRows[0]).toContain('Style: Magic_000,Arial,48,');
    expect(styleRows[0]).toContain(',&H0a66e0ff,');
    expect(styleRows[0]).toMatch(/,3,13,0,8,/);
  });

  it('keeps untimed equal-colour bookends static in ASS', () => {
    const base = caption();
    const compiled = compileTimelineToFiltergraph(project({
      captions: [caption({
        content: 'KONTENTOS',
        style: { ...base.style, words: [], activeWordColorHex: '#FFFFFF', animation: 'fade' },
      })],
    }), { sourceHasAudio: { '/uploads/a.mp4': false }, captionFormat: 'ass' });
    const events = compiled.captionFiles[0].text.split(/\r?\n/).filter((line) => line.startsWith('Dialogue:'));

    expect(events).toHaveLength(1);
    expect(events[0]).toContain('\\fad(90,90)');
    expect(events[0]).not.toContain('{\\c');
  });

  it('keeps a dense native Montage below the Windows command-line limit', () => {
    const clipCount = 44;
    const duration = 24 / clipCount;
    const dense = project({
      captions: [],
      clips: Array.from({ length: clipCount }, (_, index) => videoClip({
        id: `shot_${index}`,
        startOnTimeline: index * duration,
        duration,
        sourceStartOffset: index * duration,
        keyframes: [
          { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'easeInOut' },
          { timeOffset: duration, scale: 1.08, position: { x: 0.02, y: 0 }, easing: 'linear' },
        ],
      })),
    });
    dense.projectMetadata.totalDuration = 24;
    const compiled = compileTimelineToFiltergraph(dense, {
      sourceHasAudio: { '/uploads/a.mp4': false },
      captionFormat: 'ass',
    });

    expect(compiled.filterComplex.length).toBeLessThan(30_000);
  });

  it.each([
    ['flash', 'white'],
    ['fadeblack', 'black'],
  ] as const)('keeps %s transitions inside adjacent shot durations', (type, color) => {
    const compiled = compileTimelineToFiltergraph(project({
      captions: [],
      clips: [
        videoClip({ id: 'a', startOnTimeline: 0, duration: 1, sourceStartOffset: 0, keyframes: [] }),
        videoClip({
          id: 'b', startOnTimeline: 1, duration: 1, sourceStartOffset: 2, keyframes: [],
          transition: { type, durationSec: 0.3 },
        }),
      ],
    }), { sourceHasAudio: { '/uploads/a.mp4': false } });

    expect(compiled.totalDuration).toBe(2);
    expect(compiled.filterComplex).toContain(`fade=t=out:st=0.850:d=0.150:color=${color}`);
    expect(compiled.filterComplex).toContain(`fade=t=in:st=0:d=0.150:color=${color}`);
    expect(compiled.filterComplex).toContain('concat=n=2:v=1:a=1');
    expect(compiled.filterComplex).not.toContain('xfade');
  });

  it.each([
    ['zoom', [
      "zoompan=z='1+0.160*min(max((on/30-0.850)/0.150,0),1)'",
      "zoompan=z='1+0.160*min(max(on/30/0.150,0),1)'",
    ]],
    ['whip', [
      "gblur=sigma=7:enable='between(t,0.850,1.000)'",
      "gblur=sigma=7:enable='between(t,0,0.150)'",
      "zoompan=z='1.14':x='(iw-iw/zoom)*min(max((on/30-0.850)/0.150,0),1)'",
      "zoompan=z='1.14':x='(iw-iw/zoom)*(1-min(max(on/30/0.150,0),1))'",
    ]],
    ['glitch', [
      "rgbashift=rh=9:bh=-9:enable='between(t,0.850,1.000)'",
      "rgbashift=rh=9:bh=-9:enable='between(t,0,0.150)'",
      "noise=alls=16:allf=t+u:enable='between(t,0.850,1.000)'",
      "noise=alls=16:allf=t+u:enable='between(t,0,0.150)'",
    ]],
  ] as const)('compiles %s motion on both sides of a cut', (type, fragments) => {
    const compiled = compileTimelineToFiltergraph(project({
      captions: [],
      clips: [
        videoClip({ id: 'a', startOnTimeline: 0, duration: 1, sourceStartOffset: 0, keyframes: [] }),
        videoClip({
          id: 'b', startOnTimeline: 1, duration: 1, sourceStartOffset: 2, keyframes: [],
          transition: { type, durationSec: 0.3 },
        }),
      ],
    }), { sourceHasAudio: { '/uploads/a.mp4': false } });

    expect(compiled.totalDuration).toBe(2);
    for (const fragment of fragments) expect(compiled.filterComplex).toContain(fragment);
    expect(compiled.filterComplex).toContain('concat=n=2:v=1:a=1');
    expect(compiled.filterComplex).not.toContain('xfade');
  });

  it('holds a same-source frame for a muted freeze overlay on the timeline clock', () => {
    const frozen = project({
      captions: [],
      clips: [videoClip({ keyframes: [] })],
    });
    frozen.tracks.push({
      id: 'track-broll', name: 'Freeze accents', type: 'video',
      isMuted: false, isLocked: false, zIndex: 15,
      clips: [videoClip({
        id: 'freeze_0', startOnTimeline: 0.6, duration: 0.5, sourceStartOffset: 0.7,
        freezeFrame: true, keyframes: [],
        audioModifiers: { pitchShiftCents: 0, volume: 0, fadeInSec: 0, fadeOutSec: 0 },
      })],
    });
    const compiled = compileTimelineToFiltergraph(frozen, {
      sourceHasAudio: { '/uploads/a.mp4': true },
    });

    expect(compiled.inputArgs).toEqual(['-i', 'input.mp4']);
    expect(compiled.filterComplex).toContain(
      'trim=start=0.700:end_frame=1,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=0.500,trim=duration=0.500'
    );
    expect(compiled.filterComplex).toMatch(/trim=duration=0\.500,[\s\S]*setpts=PTS-STARTPTS\+0\.600\/TB/);
    expect(compiled.filterComplex).toContain("overlay=enable='gte(t,0.600)*lt(t,1.100)':shortest=0");
    expect(compiled.filterComplex).not.toContain('v_broll_0:a:0');
  });

  it.each([
    ['kineticWave', '\\move(540,1554,540,1566,0,90)'],
    ['popIn', '\\fscx92\\fscy92\\t(0,90,\\fscx108\\fscy108)\\t(90,160,\\fscx100\\fscy100)'],
    ['bouncePop', '\\fscx92\\fscy92\\t(0,90,\\fscx108\\fscy108)\\t(90,160,\\fscx100\\fscy100)'],
  ] as const)('moves only active words with the %s ASS treatment', (animation, motion) => {
    const base = caption();
    const compiled = compileTimelineToFiltergraph(project({
      captions: [caption({ duration: 1.5, style: { ...base.style, animation } })],
    }), {
      sourceHasAudio: { '/uploads/a.mp4': false },
      captionFormat: 'ass',
    });
    const events = compiled.captionFiles[0].text.split(/\r?\n/)
      .filter((line) => line.startsWith('Dialogue:'));
    const active = events.find((line) => line.toLowerCase().includes('{\\c&h0066e0ff}'));
    const inactive = events.find((line) => !line.toLowerCase().includes('{\\c&h0066e0ff}'));

    expect(active).toContain(motion);
    expect(inactive).toBeDefined();
    expect(inactive).not.toContain('\\move(');
    expect(inactive).not.toContain('\\fscx92');
  });
});
