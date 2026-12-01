/**
 * Stickers, number callouts and the closing call to action: the finishing layer that makes a reel
 * look edited by a person. Emoji stickers pop in on the words that earn them ("money" gets 💰,
 * "mistake" gets ❌), numbers burst onto the screen as callout cards, and the reel ends on a CTA.
 */

export interface StickerWord { word: string; start: number; end: number }
export interface PlannedSticker { t: number; name: string; side: 'left' | 'right' }
export interface Callout { t: number; text: string }

export const STICKER_WORDS: Record<string, string[]> = {
  money: ['money', 'cash', 'dollar', 'dollars', 'rich', 'profit', 'profits', 'income', 'paid', 'earn', 'earned', 'salary', 'revenue', 'sales', 'price'],
  fire: ['fire', 'insane', 'crazy', 'amazing', 'viral', 'hot', 'incredible', 'best'],
  rocket: ['grow', 'growth', 'growing', 'launch', 'launched', 'scale', 'boost', 'skyrocket', 'explode', 'exploded'],
  chart: ['views', 'followers', 'subscribers', 'engagement', 'results', 'increase', 'doubled', 'double', 'reach'],
  idea: ['idea', 'ideas', 'tip', 'tips', 'trick', 'tricks', 'hack', 'hacks', 'secret', 'secrets', 'learn', 'lesson'],
  check: ['step', 'steps', 'done', 'easy', 'simple', 'works', 'correct', 'right', 'checklist'],
  cross: ['mistake', 'mistakes', 'wrong', 'never', 'stop', 'avoid', 'fail', 'failed', 'failure', 'bad', "don't"],
  warning: ['warning', 'careful', 'danger', 'dangerous', 'problem', 'problems', 'risk'],
  laugh: ['funny', 'laugh', 'lol', 'joke', 'hilarious'],
  mindblown: ['mind', 'shocking', 'shocked', 'wow', 'unbelievable', 'blown'],
  heart: ['love', 'loved', 'heart', 'favorite', 'favourite'],
  clock: ['time', 'hours', 'minutes', 'seconds', 'deadline', 'wasting', 'wasted', 'faster'],
  target: ['goal', 'goals', 'focus', 'target', 'exactly', 'aim'],
  eyes: ['look', 'watch', 'notice', 'see'],
  brain: ['think', 'brain', 'smart', 'mindset', 'psychology'],
  muscle: ['strong', 'discipline', 'power', 'workout', 'gym', 'consistent', 'consistency'],
  party: ['win', 'won', 'celebrate', 'finally', 'congrats', 'success'],
  phone: ['phone', 'instagram', 'tiktok', 'app', 'youtube', 'post', 'posting'],
  clapper: ['film', 'filmed', 'video', 'videos', 'clip', 'clips', 'edit', 'editing', 'reel', 'reels', 'camera'],
  star: ['quality', 'great', 'perfect', 'excellent'],
  hands: ['thank', 'thanks', 'grateful'],
  thinking: ['why', 'wonder', 'question', 'confused'],
  hundred: ['honestly', 'truth', 'percent', 'guaranteed', 'literally'],
};

export const STICKER_NAMES = [...Object.keys(STICKER_WORDS), 'pointdown'];

const LOOKUP = new Map<string, string>();
for (const [name, words] of Object.entries(STICKER_WORDS)) for (const w of words) if (!LOOKUP.has(w)) LOOKUP.set(w, name);

const norm = (word: string) => word.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9$%']/g, '');

export function stickerFor(word: string): string | null {
  const w = norm(word);
  if (!w) return null;
  if (/^\$|\$$/.test(w)) return 'money';
  return LOOKUP.get(w) ?? null;
}

/**
 * Stickers along the reel: one per matching word, spaced out, never on the hook beat or the CTA,
 * the same sticker never twice in a row, sides alternating.
 */
export function planStickers(
  words: StickerWord[],
  duration: number,
  options: { density?: 'normal' | 'lots'; from?: number; until?: number } = {}
): PlannedSticker[] {
  const gap = options.density === 'lots' ? 1.8 : 3.2;
  const cap = options.density === 'lots' ? 14 : 8;
  const from = options.from ?? 1.2;
  const until = options.until ?? duration - 0.8;
  const out: PlannedSticker[] = [];
  let last = -Infinity;
  for (const w of words) {
    if (out.length >= cap) break;
    if (w.start < from || w.start > until - 1.2 || w.start - last < gap) continue;
    const name = stickerFor(w.word);
    if (!name || (out.length && out[out.length - 1].name === name)) continue;
    out.push({ t: Math.round(w.start * 1000) / 1000, name, side: out.length % 2 === 0 ? 'right' : 'left' });
    last = w.start;
  }
  return out;
}

const UNITS = new Set(['steps', 'step', 'tips', 'ways', 'days', 'day', 'hours', 'hour', 'minutes', 'seconds', 'times', 'x', 'k', 'percent',
  'followers', 'views', 'subscribers', 'likes', 'years', 'months', 'weeks', 'mistakes', 'things', 'rules', 'reasons', 'people', 'dollars']);
const NUMBER_WORDS: Record<string, string> = { three: '3', four: '4', five: '5', seven: '7', ten: '10', hundred: '100', thousand: '1,000', million: '1M' };

/** Numbers worth a big on-screen card: "$10K", "90%", "3 steps", "10x". */
export function planCallouts(words: StickerWord[], duration: number, options: { from?: number; until?: number } = {}): Callout[] {
  const from = options.from ?? 1.4;
  const until = options.until ?? duration - 1;
  const out: Callout[] = [];
  let last = -Infinity;
  for (let i = 0; i < words.length && out.length < 5; i += 1) {
    const raw = words[i].word.replace(/[“”"(),.!?;:]/g, '');
    const lower = raw.toLowerCase();
    let text: string | null = null;
    if (/\d/.test(raw)) text = raw;
    else if (NUMBER_WORDS[lower] && UNITS.has(norm(words[i + 1]?.word ?? ''))) text = NUMBER_WORDS[lower];
    if (!text) continue;
    const next = norm(words[i + 1]?.word ?? '');
    if (next === 'percent') text = `${text.replace(/%$/, '')}%`;
    else if (UNITS.has(next) && !/[%$]/.test(text)) text = `${text} ${next}`;
    if (/^(19|20)\d\d$/.test(text)) continue; // a year, not a number to shout
    const t = words[i].start;
    if (t < from || t > until || t - last < 2.4) continue;
    out.push({ t: Math.round(t * 1000) / 1000, text: text.toUpperCase().slice(0, 18) });
    last = t;
  }
  return out;
}

/** The closing call to action: clean, short, uppercase-ready. */
export function cleanCta(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const t = text.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 34);
  return t.length >= 3 ? t : null;
}
