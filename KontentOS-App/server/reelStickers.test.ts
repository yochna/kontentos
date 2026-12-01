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

import { zoomExpression } from './reelComposer.js';

describe('smooth cuts', () => {
  const evalAt = (expr: string, it: number) =>
    // A tiny evaluator for the subset zoomExpression emits.
    Function('it', 'gte', 'lt', 'clip', 'max', 'pow', `return ${expr};`)(
      it, (a: number, b: number) => (a >= b ? 1 : 0), (a: number, b: number) => (a < b ? 1 : 0),
      (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)), Math.max, Math.pow);

  it('eases between framings instead of snapping, and drifts within a shot', () => {
    const finish = { ...reelFinish('hook'), zoomCuts: false };
    const shots = [{ start: 0, end: 2, level: 0 }, { start: 2, end: 4, level: 1 }];
    const z = zoomExpression(shots, finish);
    const before = evalAt(z, 1.99);
    const atCut = evalAt(z, 2.0);
    const settled = evalAt(z, 2.3);
    expect(Math.abs(atCut - before)).toBeLessThan(0.01);
    expect(settled).toBeGreaterThan(1.15);
    expect(evalAt(z, 0.5)).toBeGreaterThan(evalAt(z, 0.1));
  });

  it('starts a zoom transition punched in and settles', () => {
    const shots = [{ start: 0, end: 2, level: 0 }, { start: 2, end: 4, level: 0 }];
    const z = zoomExpression(shots, reelFinish('hook'), [2]);
    expect(evalAt(z, 2.0)).toBeGreaterThan(1.13);
    expect(evalAt(z, 2.4)).toBeLessThan(1.05);
  });

  it('fades every audio piece in and out', () => {
    const g = buildFilterGraph({
      keep: [{ start: 0, end: 3 }, { start: 3.5, end: 6 }], shots: [{ start: 0, end: 5.5, level: 0 }], finish: reelFinish('hook'),
      accent: '#FF7A1A', duration: 5.5, source: { width: 1080, height: 1920, hasAudio: true }, musicInput: null, sfxInput: null,
      whooshes: [], flashes: [], captionsFile: null,
    });
    expect(g.audioGraph.match(/afade=t=in/g)?.length).toBe(2);
    expect(g.audioGraph).toContain('concat=n=2:v=0:a=1');
    expect(g.videoGraph).toContain('zoompan=');
  });
});
