import { describe, expect, it } from 'vitest';
import { PROMPT_LIBRARY } from '../src/lib/promptLibrary.js';
import { applyTweaks, describeTweaks, parseInstruction } from './reelTweaks.js';
import { reelFinish } from './reelComposer.js';

describe('prompt library', () => {
  for (const item of PROMPT_LIBRARY) {
    it(`understands “${item.name}” without a model`, () => {
      const t = parseInstruction(item.prompt);
      const changes = describeTweaks(t);
      expect(changes.length, `${item.id}: ${JSON.stringify(t)}`).toBeGreaterThanOrEqual(6);
      if (item.id !== 'vlog') expect(t.hook, item.id).toBeUndefined();
      applyTweaks(reelFinish('hook'), t);
    });
  }

  it('reads each prompt’s key choices', () => {
    const by = Object.fromEntries(PROMPT_LIBRARY.map((p) => [p.id, parseInstruction(p.prompt)]));
    expect(by.retention).toMatchObject({ font: 'montserrat', wordsPerLine: 2, animation: 'pop', accent: '#FFE14D', zoom: 'strong', transition: 'flash', hookStyle: 'box', cleanup: true });
    expect(by.storytime).toMatchObject({ font: 'dmserif', animation: 'fade', grain: true, vignette: true, letterbox: true, hookStyle: 'serif', zoom: 'subtle' });
    expect(by.podcast).toMatchObject({ font: 'inter', textColor: '#FFFFFF', accent: '#3BE58A', animation: 'slide', music: false });
    expect(by.hype).toMatchObject({ font: 'bangers', wordsPerLine: 1, animation: 'bounce', transition: 'glitch', grade: 'viral' });
    expect(by.retro).toMatchObject({ font: 'anton', animation: 'typewriter', transition: 'glitch', grain: true, accent: '#FF453A' });
    expect(by.minimal).toMatchObject({ font: 'bebas', animation: 'none', zoom: 'none', music: false, grade: 'none' });
    expect(by.handwritten).toMatchObject({ font: 'marker', captionPosition: 'top', animation: 'typewriter', accent: '#FF4FA3' });
  });
});

import { BUILDER, addPhrase, hasPhrase, toggleChip } from '../src/lib/promptBuilder.js';

describe('prompt builder', () => {
  for (const group of BUILDER) {
    for (const chip of group.chips) {
      it(`“${chip.phrase}” maps to an edit`, () => {
        expect(describeTweaks(parseInstruction(chip.phrase)).length, chip.phrase).toBeGreaterThan(0);
      });
    }
  }

  it('adds, swaps and removes chips', () => {
    const font = BUILDER.find((g) => g.id === 'font')!;
    const anton = font.chips.find((c) => c.label === 'Anton')!;
    const bebas = font.chips.find((c) => c.label === 'Bebas')!;
    let p = toggleChip('Fast pace', font, anton);
    expect(p).toBe('Fast pace. Anton font.');
    p = toggleChip(p, font, bebas);
    expect(p).toBe('Fast pace. Bebas font.');
    expect(hasPhrase(p, 'Anton font')).toBe(false);
    p = toggleChip(p, font, bebas);
    expect(p).toBe('Fast pace.');
    expect(addPhrase('', 'Vignette')).toBe('Vignette.');
  });

  it('builds a full edit from chips', () => {
    let p = '';
    for (const [g, label] of [['pace', 'Fast'], ['font', 'Bangers'], ['anim', 'Bounce'], ['words', '1 word'], ['cuts', 'Glitch'], ['fx', 'Film grain'], ['music', 'Hype']] as const) {
      const group = BUILDER.find((x) => x.id === g)!;
      p = toggleChip(p, group, group.chips.find((c) => c.label === label)!);
    }
    expect(parseInstruction(p)).toMatchObject({ pace: 'fast', font: 'bangers', animation: 'bounce', wordsPerLine: 1, transition: 'glitch', grain: true, musicTrack: 'viral_pulse' });
  });
});

import { lookForPrompt } from '../src/lib/promptBuilder.js';

describe('base look from a prompt', () => {
  it('matches the mood of each pro prompt', () => {
    const by = Object.fromEntries(PROMPT_LIBRARY.map((p) => [p.id, lookForPrompt(p.prompt)]));
    expect(by).toEqual(Object.fromEntries(PROMPT_LIBRARY.map((p) => [p.id, p.look])));
    expect(lookForPrompt('cinematic storytime with film grain')).toBe('story');
    expect(lookForPrompt('a podcast clip, clean captions')).toBe('explainer');
    expect(lookForPrompt('bigger captions')).toBe('hook');
  });
});

import { FILTERS } from './reelComposer.js';
import { FILTER_LIST } from '../src/lib/filters.js';

describe('filters', () => {
  it('client and server list the same filters', () => {
    expect(FILTER_LIST).toEqual(FILTERS);
  });
  for (const f of FILTERS) {
    it(`“${f.name} filter” picks ${f.id}`, () => {
      expect(parseInstruction(`${f.name} filter`).grade).toBe(f.id);
    });
  }
  it('understands everyday words for filters', () => {
    expect(parseInstruction('make it moody').grade).toBe('moody');
    expect(parseInstruction('golden hour look').grade).toBe('golden');
    expect(parseInstruction('teal and orange colours').grade).toBe('tealorange');
    expect(parseInstruction('analog film look').grade).toBe('film');
  });
});

describe('general asks', () => {
  it('turns "make it reel ready" into the full package', () => {
    const t = parseInstruction('apply filter, apply animation, effect, stickers and make it reel ready so that it can directly be posted as a reel');
    expect(t).toMatchObject({ grade: 'crisp', animation: 'pop', transition: 'zoom', motion: true, shake: true, sfx: true, stickers: 'normal', callouts: true, cta: 'Follow for more', cleanup: true, progressBar: true, music: true });
  });
  it('lets named choices win over the defaults', () => {
    expect(parseInstruction('reel ready, golden hour filter, bounce animation, no music')).toMatchObject({ grade: 'golden', animation: 'bounce', music: false });
  });
  it('respects "no effects" and stays quiet on specific asks', () => {
    expect(describeTweaks(parseInstruction('no effects'))).toEqual([]);
    expect(parseInstruction('bigger captions').grade).toBeUndefined();
  });
});
