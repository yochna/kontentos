import { describe, expect, it } from 'vitest';
import { cleanCta, planCallouts, planStickers, stickerFor } from './reelStickers.js';
import { buildCaptionsAss, buildFilterGraph, ctaStart, keepRanges, reelFinish, wordsFromCues } from './reelComposer.js';
import { applyTweaks, parseInstruction } from './reelTweaks.js';

const words = wordsFromCues([
  { start: 0.3, end: 3, text: 'Most creators film one great clip' },
  { start: 3.2, end: 6.5, text: 'and make no money from it' },
  { start: 6.7, end: 10, text: 'that is the biggest mistake I see' },
  { start: 10.2, end: 13.8, text: 'here are 3 steps to grow faster' },
  { start: 14, end: 17.5, text: 'I made $10K and 90 percent of it came from reels' },
]);

describe('stickers', () => {
  it('picks a sticker for words that earn one', () => {
    expect(stickerFor('money,')).toBe('money');
    expect(stickerFor('Mistake')).toBe('cross');
    expect(stickerFor('$10K')).toBe('money');
    expect(stickerFor('table')).toBeNull();
  });

  it('spaces them out, alternates sides and keeps clear of the hook and the CTA', () => {
    const plan = planStickers(words, 18, { from: 3, until: 15.4 });
    expect(plan.length).toBeGreaterThanOrEqual(3);
    plan.forEach((st, i) => {
      expect(st.t).toBeGreaterThanOrEqual(3);
      expect(st.t).toBeLessThan(15.4);
      if (i) expect(st.t - plan[i - 1].t).toBeGreaterThanOrEqual(3.2);
      if (i) expect(st.side).not.toBe(plan[i - 1].side);
    });
  });

  it('turns numbers into callout cards', () => {
    const c = planCallouts(words, 18, { from: 1 }).map((x) => x.text);
    expect(c).toContain('3 STEPS');
    expect(c.some((t) => t.startsWith('$10K'))).toBe(true);
  });

  it('cleans a CTA', () => {
    expect(cleanCta('  Follow   for part 2 👇 ')).toBe('Follow for part 2');
    expect(cleanCta('a')).toBeNull();
  });
});

describe('finishing layer in the render', () => {
  it('draws callouts and the CTA in the captions file', () => {
    const fonts = { heavy: { family: 'H', metrics: null, emScale: 0.82 }, sans: { family: 'S', metrics: null, emScale: 0.82 }, serif: { family: 'F', metrics: null, emScale: 0.82 } };
    const ass = buildCaptionsAss({ words, duration: 18, finish: reelFinish('hook'), accent: '#FF7A1A', fonts, callouts: [{ t: 11, text: '3 STEPS' }], cta: 'Follow for more' });
    expect(ass).toContain('3 STEPS');
    expect(ass).toContain('FOLLOW FOR MORE');
    expect(ctaStart(18)).toBeCloseTo(15.4);
  });

  it('overlays stickers under the captions and blurs through cuts', () => {
    const keep = keepRanges(18, [], 0);
    const g = buildFilterGraph({
      keep, shots: [{ start: 0, end: 18, level: 0 }], finish: applyTweaks(reelFinish('hook'), parseInstruction('blur transitions')), accent: '#FF7A1A', duration: 18,
      source: { width: 1080, height: 1920, hasAudio: true }, musicInput: null, sfxInput: null, whooshes: [], flashes: [], blurs: [6],
      stickers: [{ input: 2, t: 5, x: 800, y: 760, size: 320, hold: 1.5 }], captionsFile: 'captions.ass',
    });
    expect(g.videoGraph).toContain('[2:v]format=rgba,scale=');
    expect(g.videoGraph).toContain('gblur');
    expect(g.videoGraph.indexOf('overlay=x=')).toBeLessThan(g.videoGraph.indexOf('subtitles='));
  });

  it('is on by default for the energetic looks and off for the calm ones', () => {
    expect(reelFinish('hook')).toMatchObject({ stickers: 'normal', callouts: true, cta: 'Follow for more' });
    expect(reelFinish('story').stickers).toBeUndefined();
  });
});
