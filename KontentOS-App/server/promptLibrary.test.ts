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
