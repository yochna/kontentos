/**
 * AI edits for a finished Magic Click reel.
 *
 * A creator types what they want changed ("bigger captions at the top, more zooms, no music") or taps a
 * suggestion. The instruction becomes a small, bounded set of tweaks the reel composer understands, and
 * the reel is rendered again from the same take. Gemini reads free text when a key is configured; a
 * phrase parser covers the common asks without one, so the feature works on every deployment.
 */
import { GoogleGenAI } from '@google/genai';
import { envGeminiKey } from './geminiKey.js';
import { CAPTION_FONTS, FILTERS, GRADES, REEL_FINISHES, type CaptionAnim, type CaptionFontId, type CaptionLook, type ReelFinish } from './reelComposer.js';

export type ZoomLevel = 'none' | 'subtle' | 'normal' | 'strong';
export type Pace = 'natural' | 'normal' | 'tight' | 'fast';
export type GradeId = keyof typeof GRADES;
export type MusicTrack = 'viral_pulse' | 'upbeat_creator' | 'lofi_chill' | 'cinematic_ambient' | 'chill_tozen';

export interface ReelTweaks {
  captions?: CaptionLook | 'off';
  captionScale?: number;
  captionPosition?: 'top' | 'middle' | 'bottom';
  uppercase?: boolean;
  zoom?: ZoomLevel;
  pace?: Pace;
  music?: boolean;
  musicTrack?: MusicTrack;
  musicLevel?: 'low' | 'normal' | 'high';
  /** Custom hook title; '' removes it. */
  hook?: string;
  accent?: string;
  grade?: GradeId;
  flashCuts?: boolean;
  progressBar?: boolean;
  shake?: boolean;
  sfx?: boolean;
  /** Cut retakes, fillers and stutters. */
  cleanup?: boolean;
  font?: CaptionFontId;
  animation?: CaptionAnim;
  /** Resting caption colour. */
  textColor?: string;
  hookStyle?: 'box' | 'serif' | 'none';
  grain?: boolean;
  vignette?: boolean;
  letterbox?: boolean;
  transition?: 'flash' | 'glitch' | 'blur' | 'zoom' | 'none';
  /** Slow camera drift within shots. */
  motion?: boolean;
  stickers?: 'off' | 'normal' | 'lots';
  callouts?: boolean;
  /** Closing call to action; '' removes it. */
  cta?: string;
  /** Most words on screen at once (1-6). */
  wordsPerLine?: number;
}

const FONT_IDS = new Set(Object.keys(CAPTION_FONTS));
const ANIMS = new Set(['pop', 'bounce', 'typewriter', 'fade', 'slide', 'none']);

const CAPTION_LOOKS = new Set(['bold', 'box', 'clean', 'editorial', 'minimal', 'off']);
const ZOOMS = new Set(['none', 'subtle', 'normal', 'strong']);
const PACES = new Set(['natural', 'normal', 'tight', 'fast']);
const TRACKS = new Set(['viral_pulse', 'upbeat_creator', 'lofi_chill', 'cinematic_ambient', 'chill_tozen']);
const GRADE_IDS = new Set(Object.keys(GRADES));
const POSITIONS = new Set(['top', 'middle', 'bottom']);

const COLOURS: Record<string, string> = {
  yellow: '#FFE14D', gold: '#F6C343', green: '#3BE58A', lime: '#B7F34A', blue: '#3B82F6', cyan: '#22D3EE',
  red: '#FF453A', pink: '#FF4FA3', orange: '#FF7A1A', purple: '#8B5CF6', violet: '#8B5CF6', white: '#FFFFFF',
};

/** Keep only fields with valid values; anything else from a model is dropped, never trusted. */
export function cleanTweaks(raw: unknown): ReelTweaks {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: ReelTweaks = {};
  if (typeof t.captions === 'string' && CAPTION_LOOKS.has(t.captions)) out.captions = t.captions as ReelTweaks['captions'];
  if (typeof t.captionScale === 'number' && Number.isFinite(t.captionScale)) out.captionScale = Math.min(1.4, Math.max(0.7, t.captionScale));
  if (typeof t.captionPosition === 'string' && POSITIONS.has(t.captionPosition)) out.captionPosition = t.captionPosition as ReelTweaks['captionPosition'];
  if (typeof t.uppercase === 'boolean') out.uppercase = t.uppercase;
  if (typeof t.zoom === 'string' && ZOOMS.has(t.zoom)) out.zoom = t.zoom as ZoomLevel;
  if (typeof t.pace === 'string' && PACES.has(t.pace)) out.pace = t.pace as Pace;
  if (typeof t.music === 'boolean') out.music = t.music;
  if (typeof t.musicTrack === 'string' && TRACKS.has(t.musicTrack)) out.musicTrack = t.musicTrack as MusicTrack;
  if (t.musicLevel === 'low' || t.musicLevel === 'normal' || t.musicLevel === 'high') out.musicLevel = t.musicLevel;
  if (typeof t.hook === 'string') out.hook = t.hook.replace(/\s+/g, ' ').trim().slice(0, 90);
  if (typeof t.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(t.accent)) out.accent = t.accent.toUpperCase();
  if (typeof t.grade === 'string' && GRADE_IDS.has(t.grade)) out.grade = t.grade as GradeId;
  for (const key of ['flashCuts', 'progressBar', 'shake', 'sfx', 'cleanup', 'grain', 'vignette', 'letterbox'] as const) {
    if (typeof t[key] === 'boolean') out[key] = t[key] as boolean;
  }
  if (typeof t.font === 'string' && FONT_IDS.has(t.font)) out.font = t.font as CaptionFontId;
  if (typeof t.animation === 'string' && ANIMS.has(t.animation)) out.animation = t.animation as CaptionAnim;
  if (typeof t.textColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(t.textColor)) out.textColor = t.textColor.toUpperCase();
  if (t.hookStyle === 'box' || t.hookStyle === 'serif' || t.hookStyle === 'none') out.hookStyle = t.hookStyle;
  if (t.transition === 'flash' || t.transition === 'glitch' || t.transition === 'blur' || t.transition === 'zoom' || t.transition === 'none') out.transition = t.transition;
  if (typeof t.motion === 'boolean') out.motion = t.motion;
  if (t.stickers === 'off' || t.stickers === 'normal' || t.stickers === 'lots') out.stickers = t.stickers;
  if (typeof t.callouts === 'boolean') out.callouts = t.callouts;
  if (typeof t.cta === 'string') out.cta = t.cta.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 34);
  if (typeof t.wordsPerLine === 'number' && Number.isFinite(t.wordsPerLine)) out.wordsPerLine = Math.round(Math.min(6, Math.max(1, t.wordsPerLine)));
  return out;
}

/** The common asks, understood without a model. Each clause is read on its own. */
export function parseInstruction(text: string): ReelTweaks {
  const t: ReelTweaks = {};
  const hookMatch = /(?:hook|title|headline)\s*(?:to|:|=|says?|reads?)\s*["“]?([^"”\n]{3,90})["”]?/i.exec(text);
  const ctaMatch = /\b(?:cta|call to action|end (?:card|with|on))\s*(?:to|:|=|says?|reads?)?\s*["“]([^"”\n]{3,34})["”]/i.exec(text)
    ?? /\b(?:cta|call to action)\s*(?::|=|says?|reads?)\s*([^.,;\n]{3,34})/i.exec(text);
  let rest = hookMatch ? text.replace(hookMatch[0], ' ') : text;
  if (ctaMatch) rest = rest.replace(ctaMatch[0], ' ');
  if (hookMatch) t.hook = hookMatch[1].trim();
  const clauses = rest
    .split(/[,.;\n]+|\s+(?:and|then|also|plus|but)\s+(?=(?:no|remove|add|make|more|less|bigger|smaller|put|use|change|turn|without|with|faster|slower|louder|quieter|lo-?fi|black|warm|cinematic|captions?|music|zoom))/i)
    .map((c) => c.trim())
    .filter(Boolean);
  for (const clause of clauses) Object.assign(t, parseClause(clause));
  Object.assign(t, generalAsks(rest, t));
  if (hookMatch) t.hook = hookMatch[1].trim();
  if (ctaMatch) t.cta = ctaMatch[1].trim();
  return t;
}

/**
 * General asks ("apply a filter", "add effects", "make it reel ready") pick good defaults for
 * whatever the creator did not name. Anything named specifically elsewhere in the prompt wins.
 */
export function generalAsks(text: string, named: ReelTweaks): ReelTweaks {
  const s = ` ${text.toLowerCase().replace(/[’']/g, "'")} `;
  const has = (re: RegExp) => re.test(s);
  const out: ReelTweaks = {};
  const set = <K extends keyof ReelTweaks>(key: K, value: ReelTweaks[K]) => {
    if (named[key] === undefined && out[key] === undefined) out[key] = value;
  };
  const full = has(/\breel[- ]ready\b|\bready (to|for) (post|posting|publish|upload|instagram|reels?)\b|\bpost[- ]ready\b|\bdirectly (be )?(post|posted|upload)|\bfull (edit|package|treatment)\b|\b(apply|add|use) (everything|all)\b|\ball (the )?(effects|features)\b|\bmake it (viral|pro|professional|perfect|amazing|look professional)\b|\b(pro|professional)(ly)? edit/);
  const wantsFilter = full || (has(/\bfilters?\b/) && !has(/\b(no|without|remove)\b[^.]*\bfilters?\b/));
  const wantsAnimation = full || (has(/\banimat(e|ed|ion|ions)\b/) && !has(/\b(no|without|remove)\b[^.]*\banimat/));
  const wantsEffects = full || (has(/\b(effects?|fx)\b/) && !has(/\bsound effects?\b/) && !has(/\b(no|without|remove)\b[^.]*\beffects?\b/));
  const wantsTransitions = full || wantsEffects || (has(/\btransitions?\b/) && !has(/\b(no|without|remove)\b[^.]*\btransitions?\b/));
  if (wantsFilter) set('grade', 'crisp');
  if (wantsAnimation) set('animation', 'pop');
  if (wantsTransitions) set('transition', 'zoom');
  if (wantsEffects) {
    set('motion', true);
    set('shake', true);
    set('sfx', true);
  }
  if (full) {
    set('cleanup', true);
    set('stickers', 'normal');
    set('callouts', true);
    set('cta', 'Follow for more');
    set('progressBar', true);
    set('music', true);
  }
  return out;
}

function parseClause(text: string): ReelTweaks {
  const s = ` ${text.toLowerCase().replace(/[’']/g, "'")} `;
  const has = (re: RegExp) => re.test(s);
  const t: ReelTweaks = {};

  if (has(/\b(no|remove|without|hide|drop)\b[^.]*\b(hook|title|headline)\b/)) t.hook = '';

  if (has(/\b(no|remove|without|hide|turn off)\b[^.]*\b(captions?|subtitles?|text)\b/)) t.captions = 'off';
  else if (has(/\b(box|boxed|boxes)\b[^.]*\b(captions?|subtitles?|words?)\b|\bhighlight box(es)?\b/)) t.captions = 'box';
  else if (has(/\b(hormozi|bold|punchy captions|big bold)\b/)) t.captions = 'bold';
  else if (has(/\b(clean|simple|sentence case)\b[^.]*\b(captions?|subtitles?)\b/)) t.captions = 'clean';
  else if (has(/\b(editorial|aesthetic)\b|\b(serif|elegant)\b[^.]*\b(captions?|subtitles?)\b/)) t.captions = 'editorial';
  else if (has(/\b(minimal|subtle|small)\b[^.]*\b(captions?|subtitles?)\b/)) t.captions = 'minimal';

  if (has(/\b(bigger|larger|huge|large|increase)\b[^.]*\b(captions?|subtitles?|text|font)\b|\b(captions?|subtitles?|text|font)\b[^.]*\b(bigger|larger)\b/)) t.captionScale = 1.22;
  if (has(/\b(smaller|tiny|reduce)\b[^.]*\b(captions?|subtitles?|text|font)\b|\b(captions?|subtitles?|text|font)\b[^.]*\bsmaller\b/)) t.captionScale = 0.82;
  if (has(/\b(captions?|subtitles?|text)\b[^.]*\b(at the |on |to the )?top\b|\btop\b[^.]*\b(captions?|subtitles?)\b/)) t.captionPosition = 'top';
  else if (has(/\b(captions?|subtitles?|text)\b[^.]*\b(middle|center|centre)\b/)) t.captionPosition = 'middle';
  else if (has(/\b(captions?|subtitles?|text)\b[^.]*\bbottom\b/)) t.captionPosition = 'bottom';
  if (has(/\b(all caps|uppercase|capital)\b/)) t.uppercase = true;
  if (has(/\b(lowercase|sentence case|no caps)\b/)) t.uppercase = false;

  if (has(/\b(no|remove|without|stop)\b[^.]*\bzooms?\b/)) t.zoom = 'none';
  else if (has(/\b(more|bigger|strong|stronger|extra|punchy|punchier|lots of|big)\b[^.]*\bzooms?\b|\bzoom (in )?more\b|\bpunchier\b/)) t.zoom = 'strong';
  else if (has(/\b(less|fewer|softer|gentle|subtle)\b[^.]*\bzooms?\b/)) t.zoom = 'subtle';

  if (has(/\b(fastest|fast pace|faster|quicker|tighter|snappier|speed (it )?up|more energy|energetic)\b/)) t.pace = 'fast';
  else if (has(/\b(slower|natural|keep (the )?pauses|breathe|calmer)\b/)) t.pace = 'natural';

  if (has(/\b(no|remove|without|mute|kill|turn off)\b[^.]*\bmusic\b/)) t.music = false;
  else if (has(/\b(add|with|some|put)\b[^.]*\bmusic\b/)) t.music = true;
  if (has(/\b(louder|more)\b[^.]*\bmusic\b|\bmusic\b[^.]*\blouder\b/)) { t.musicLevel = 'high'; t.music = true; }
  if (has(/\b(quieter|softer|lower|less)\b[^.]*\bmusic\b|\bmusic\b[^.]*\b(quieter|lower)\b/)) t.musicLevel = 'low';
  if (has(/\b(lo-?fi|chill)\b/)) { t.musicTrack = 'lofi_chill'; t.music = true; }
  else if (has(/\b(cinematic|epic|emotional)\b[^.]*\bmusic\b/)) { t.musicTrack = 'cinematic_ambient'; t.music = true; }
  else if (has(/\b(upbeat|happy|fun)\b/)) { t.musicTrack = 'upbeat_creator'; t.music = true; }
  else if (has(/\b(trending|viral|hype)\b[^.]*\bmusic\b/)) { t.musicTrack = 'viral_pulse'; t.music = true; }

  if (has(/\bnoir\b/)) t.grade = 'noir';
  else if (has(/\bsepia\b/)) t.grade = 'sepia';
  else if (has(/\b(black and white|b&w|black & white|monochrome|grayscale|greyscale)\b/)) t.grade = 'bw';
  else if (has(/\bteal( and| &)? orange\b|\bteal\b/)) t.grade = 'tealorange';
  else if (has(/\bgolden( hour)?\b|\bsunset (look|filter|tones?)\b/)) t.grade = 'golden';
  else if (has(/\b(film (look|filter|stock)|kodak|fuji|analog(ue)?( look| filter)?)\b/)) t.grade = 'film';
  else if (has(/\bmoody\b/)) t.grade = 'moody';
  else if (has(/\bvintage\b|\bretro (look|filter|colou?rs?)\b/)) t.grade = 'vintage';
  else if (has(/\bfaded\b|\bmatte (look|filter)\b|\bwashed[- ]out\b/)) t.grade = 'faded';
  else if (has(/\bpastel\b|\bsoft colou?rs\b/)) t.grade = 'pastel';
  else if (has(/\bneon\b/)) t.grade = 'neon';
  else if (has(/\bcool(er)? (tones?|filter|look|colou?rs?)\b|\bblue tones?\b|\bcold (look|filter|tones?)\b/)) t.grade = 'cool';
  else if (has(/\bcrisp\b|\bclarendon\b/)) t.grade = 'crisp';
  else if (has(/\b(warm|warmer)\b/)) t.grade = 'warm';
  else if (has(/\b(cinematic|filmic)\b/)) t.grade = 'cinematic';
  else if (has(/\b(vibrant|saturated|colou?rful|poppy)\b|\bpop of colou?r\b/)) t.grade = 'viral';
  else if (has(/\bbold (filter|look|grade)\b/)) t.grade = 'bold';
  else if (has(/\bclean (filter|look|grade)\b/)) t.grade = 'clean';
  else if (has(/\b(no filter|natural colou?rs?|original colou?rs?|original (filter|look))\b/)) t.grade = 'none';

  if (has(/\b(no|remove|without)\b[^.]*\b(flash|flashes|transitions?)\b/)) t.flashCuts = false;
  else if (has(/\b(add|more|with)\b[^.]*\b(flash|flashes|transitions?)\b/)) t.flashCuts = true;
  if (has(/\b(no|remove|hide)\b[^.]*\bprogress bar\b/)) t.progressBar = false;
  else if (has(/\bprogress bar\b/)) t.progressBar = true;
  if (has(/\b(no|remove|without|stop)\b[^.]*\b(shake|shaking)\b/)) t.shake = false;
  else if (has(/\b(shake|impact|hits?)\b/)) t.shake = true;
  if (has(/\b(no|remove|without|mute)\b[^.]*\b(sfx|sound effects?|whoosh(es)?|pop sounds?)\b/)) t.sfx = false;
  else if (has(/\b(sfx|sound effects?|whoosh(es)?|pop sounds?)\b/)) t.sfx = true;

  if (has(/\b(keep|leave|don't cut|do not cut)\b[^.]*\b(ums?|uhs?|fillers?|retakes?|mistakes?|stutters?|everything i said)\b/)) t.cleanup = false;
  else if (has(/\b(remove|cut|delete|drop|clean)\b[^.]*\b(ums?|uhs?|fillers?|retakes?|mistakes?|stutters?|repeats?)\b/)) t.cleanup = true;

  const fonts: [RegExp, CaptionFontId][] = [
    [/\banton\b|\bimpact font\b|\bcondensed\b/, 'anton'],
    [/\bbebas\b/, 'bebas'],
    [/\bbangers\b|\bcomic\b|\bcartoon\b/, 'bangers'],
    [/\b(permanent )?marker\b|\bhand-?written\b|\bhandwriting\b|\bscribble\b/, 'marker'],
    [/\bpoppins\b|\brounded\b/, 'poppins'],
    [/\bdm serif\b|\bserif font\b|\bclassy font\b/, 'dmserif'],
    [/\bplayfair\b|\bitalic\b/, 'playfair'],
    [/\bmontserrat\b/, 'montserrat'],
    [/\binter\b|\bclean font\b|\bmodern font\b/, 'inter'],
  ];
  for (const [re, id] of fonts) if (has(re)) { t.font = id; break; }

  if (has(/\b(no|without|remove|static)\b[^.]*\banimat(ion|ions|ed)\b/)) t.animation = 'none';
  else if (has(/\bbounc(e|y|ing)\b/)) t.animation = 'bounce';
  else if (has(/\btypewriter\b|\bword[- ]by[- ]word\b|\bappear as (they|i) (speak|talk|say)\b/)) t.animation = 'typewriter';
  else if (has(/\bslid(e|es|ing)\b/)) t.animation = 'slide';
  else if (has(/\bfade[sd]?( in)?\b[^.]*\b(captions?|words?|text|animation)\b|\b(captions?|words?|text)\b[^.]*\bfade/)) t.animation = 'fade';
  else if (has(/\bpop(ping|py)?( in)?\b[^.]*\b(captions?|words?|text|animation)\b|\bword pop\b/)) t.animation = 'pop';

  const one = /\b(one|single|1)\s+word(s)?\s+(at a time|on screen|per line)\b/.test(s);
  const nWords = /\b([1-6]|two|three|four|five|six)\s+words?\s+(at a time|on screen|per line|max)\b/.exec(s);
  if (one) t.wordsPerLine = 1;
  else if (nWords) t.wordsPerLine = ({ two: 2, three: 3, four: 4, five: 5, six: 6 } as Record<string, number>)[nWords[1]] ?? Number(nWords[1]);

  if (has(/\b(static|locked|still) (camera|frame|shot)s?\b|\bno (camera )?(movement|motion|drift)\b/)) t.motion = false;
  else if (has(/\b(camera (movement|motion)|slow (push|zoom)|ken burns|moving camera|dynamic (camera|zoom|motion)|smooth (cuts|transitions|zooms?))\b/)) t.motion = true;

  if (has(/\b(no|without|remove)\b[^.]*\bgrain\b/)) t.grain = false;
  else if (has(/\b(film )?grain(y)?\b|\bvintage\b|\bretro\b|\bvhs\b/)) t.grain = true;
  if (has(/\b(no|without|remove)\b[^.]*\bvignette\b/)) t.vignette = false;
  else if (has(/\bvignette\b|\bdark (corners|edges)\b/)) t.vignette = true;
  if (has(/\b(no|without|remove)\b[^.]*\b(letterbox|black bars|cinema bars)\b/)) t.letterbox = false;
  else if (has(/\bletterbox(ed)?\b|\b(black|cinematic|cinema|movie) bars\b|\bwidescreen\b/)) t.letterbox = true;
  if (has(/\bglitch(y|es)?\b|\brgb (split|shift)\b|\bchromatic\b|\bvhs\b/)) t.transition = 'glitch';
  else if (has(/\bzoom (transitions?|cuts?|ins? on cuts)\b|\bsmooth (cuts|transitions|zooms?)\b|\bpunch(-| )?in transitions?\b/)) t.transition = 'zoom';
  else if (has(/\bblur(red|ry)? (transitions?|cuts?)\b|\bblur[- ]through\b|\b(transitions?|cuts?) (with|in) blur\b/)) t.transition = 'blur';
  else if (has(/\b(no|without|remove)\b[^.]*\btransitions?\b|\bhard cuts\b|\bclean cuts\b/)) t.transition = 'none';
  else if (has(/\bflash(es)?\b|\bwhite flash\b/) && !has(/\b(no|without|remove)\b[^.]*\bflash/)) t.transition = 'flash';

  if (has(/\b(no|without|remove|hide)\b[^.]*\b(stickers?|emojis?|emoji)\b/)) t.stickers = 'off';
  else if (has(/\b(lots of|many|more|loads of|tons of|plenty of)\b[^.]*\b(stickers?|emojis?|emoji)\b/)) t.stickers = 'lots';
  else if (has(/\b(stickers?|emojis?|emoji)\b/)) t.stickers = 'normal';
  if (has(/\b(no|without|remove)\b[^.]*\b(number|numbers|stat|stats)\b[^.]*\b(callouts?|cards?|pop-?ups?)\b|\bno callouts?\b/)) t.callouts = false;
  else if (has(/\b(number|numbers|stat|stats)\b[^.]*\b(callouts?|cards?|pop-?ups?)\b|\bcallouts?\b/)) t.callouts = true;
  if (has(/\b(no|without|remove|skip)\b[^.]*\b(cta|call to action|follow (card|button|prompt)|end card|ending card)\b/)) t.cta = '';
  else if (has(/\b(add|with|end with|end on)\b[^.]*\b(cta|call to action|follow (card|button|prompt)|end card)\b|\bfollow for more\b/)) t.cta = 'Follow for more';

  if (has(/\b(boxed|box) (hook|title|headline)\b|\b(hook|title|headline)\b[^.]*\bin a box\b/)) t.hookStyle = 'box';
  else if (has(/\b(serif|elegant|italic)\b[^.]*\b(hook|title|headline)\b|\b(hook|title|headline)\b[^.]*\b(serif|elegant|italic)\b/)) t.hookStyle = 'serif';

  const textColour = /\b(white|yellow|gold|green|lime|blue|cyan|red|pink|orange|purple|violet)\s+(text|font|letters|words)\b|\b(text|captions?|subtitles?)\s+(in|colou?r(ed)?)\s+(white|yellow|gold|green|lime|blue|cyan|red|pink|orange|purple|violet)\b/.exec(s);
  if (textColour) t.textColor = COLOURS[textColour[1] || textColour[6]];

  const colour = /\b(yellow|gold|green|lime|blue|cyan|red|pink|orange|purple|violet|white)\b/.exec(s);
  const C = '(yellow|gold|green|lime|blue|cyan|red|pink|orange|purple|violet|white)';
  const accentNear = new RegExp(`\\b${C}\\s+(highlights?|highlighted|accent|boxes|box|keywords?|emphasis)\\b|\\b(highlights?|highlighted|accent)\\w*\\s+(in\\s+|colou?r\\s+)?${C}\\b`).exec(s);
  if (accentNear) t.accent = COLOURS[accentNear[1] || accentNear[5]];
  else if (colour && !textColour && has(/\b(highlight|highlighted|accent|active|spoken|current|box|keywords?|emphasis)\b/)) t.accent = COLOURS[colour[1]];
  else if (colour && !textColour && has(/\b(colou?r|captions?|words?)\b/)) t.accent = COLOURS[colour[1]];
  return t;
}

const MODEL_PROMPT = () => `You turn a creator's request about their short vertical video into edit settings.
When the request is general ("apply a filter", "add effects", "make it reel ready"), choose a complete, tasteful set of values for those areas instead of leaving them out.
Reply with JSON only, using any of these keys (omit what the request does not mention):
captions: "bold" | "box" | "clean" | "editorial" | "minimal" | "off"
captionScale: number 0.7-1.4 (1 = current)
captionPosition: "top" | "middle" | "bottom"
uppercase: boolean
zoom: "none" | "subtle" | "normal" | "strong"
pace: "natural" | "normal" | "tight" | "fast"
music: boolean
musicTrack: "viral_pulse" | "upbeat_creator" | "lofi_chill" | "cinematic_ambient" | "chill_tozen"
musicLevel: "low" | "normal" | "high"
hook: string (the on-screen title; "" removes it)
accent: "#RRGGBB" (highlight colour)
grade: ${Object.keys(GRADES).map((g) => `"${g}"`).join(' | ')} (colour filter: tealorange = teal & orange, golden = golden hour, film = analog film stock, noir = high-contrast black and white, viral = vibrant)
flashCuts, progressBar, shake, sfx: boolean
font: ${Object.keys(CAPTION_FONTS).map((f) => `"${f}"`).join(' | ')} (anton/bebas = tall condensed, bangers = comic, marker = handwritten, poppins = rounded bold, dmserif/playfair = elegant serif)
animation: "pop" | "bounce" | "typewriter" | "fade" | "slide" | "none" (how caption words appear)
textColor: "#RRGGBB" (resting caption colour; accent is the spoken-word highlight)
wordsPerLine: integer 1-6
hookStyle: "box" | "serif" | "none"
grain, vignette, letterbox: boolean
transition: "flash" | "glitch" | "blur" | "zoom" | "none" (effect on cuts; zoom = smooth eased punch-in)
motion: boolean (slow camera push in/out within each shot)
stickers: "off" | "normal" | "lots" (animated emoji stickers on matching words)
callouts: boolean (big on-screen cards for numbers like "$10K" or "3 steps")
cta: string (closing call to action shown at the end, max 34 chars, e.g. "Follow for part 2"; "" removes it)
cleanup: boolean (true cuts retakes, um/uh fillers and stutters; false keeps everything said)
Request: `;

async function askModel(instruction: string): Promise<ReelTweaks | null> {
  const key = envGeminiKey();
  if (!key) return null;
  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const call = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: MODEL_PROMPT() + JSON.stringify(instruction.slice(0, 1500)),
      config: { responseMimeType: 'application/json', temperature: 0.1 },
    });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000));
    const response = await Promise.race([call, timeout]);
    if (!response) return null;
    const text = typeof (response as { text?: unknown }).text === 'string' ? (response as { text: string }).text : '';
    return cleanTweaks(JSON.parse(text.replace(/^```(?:json)?|```$/g, '').trim()));
  } catch {
    return null;
  }
}

/** Understand an instruction: the model when available, the phrase parser always, model wins on conflicts. */
export async function understandInstruction(instruction: string): Promise<{ tweaks: ReelTweaks; engine: 'gemini' | 'local' }> {
  const local = parseInstruction(instruction);
  const model = await askModel(instruction);
  return model ? { tweaks: { ...local, ...model }, engine: 'gemini' } : { tweaks: local, engine: 'local' };
}

/** Plain-English list of what a set of tweaks does, for the creator. */
export function describeTweaks(t: ReelTweaks): string[] {
  const out: string[] = [];
  if (t.captions === 'off') out.push('Captions off');
  else if (t.captions) out.push(`${t.captions[0].toUpperCase()}${t.captions.slice(1)} captions`);
  if (t.captionScale) out.push(t.captionScale > 1 ? 'Bigger captions' : 'Smaller captions');
  if (t.captionPosition) out.push(`Captions at the ${t.captionPosition}`);
  if (t.uppercase !== undefined) out.push(t.uppercase ? 'All caps' : 'Sentence case');
  if (t.zoom) out.push(t.zoom === 'none' ? 'No zooms' : t.zoom === 'strong' ? 'Stronger zooms' : t.zoom === 'subtle' ? 'Gentler zooms' : 'Normal zooms');
  if (t.pace) out.push(t.pace === 'fast' ? 'Faster pace' : t.pace === 'natural' ? 'Natural pace' : 'Tighter pace');
  if (t.music === false) out.push('Music off');
  else if (t.musicTrack) out.push(`Music: ${t.musicTrack.replace(/_/g, ' ')}`);
  else if (t.music) out.push('Music on');
  if (t.musicLevel) out.push(t.musicLevel === 'high' ? 'Louder music' : t.musicLevel === 'low' ? 'Quieter music' : 'Normal music level');
  if (t.hook !== undefined) out.push(t.hook ? `Hook: “${t.hook}”` : 'No hook title');
  if (t.accent) out.push(`Highlight ${t.accent}`);
  if (t.grade) out.push(`${FILTERS.find((f) => f.id === t.grade)?.name ?? t.grade} filter`);
  if (t.flashCuts !== undefined) out.push(t.flashCuts ? 'Flash transitions' : 'No flashes');
  if (t.progressBar !== undefined) out.push(t.progressBar ? 'Progress bar' : 'No progress bar');
  if (t.shake !== undefined) out.push(t.shake ? 'Impact shakes' : 'No shakes');
  if (t.sfx !== undefined) out.push(t.sfx ? 'Sound effects' : 'No sound effects');
  if (t.cleanup !== undefined) out.push(t.cleanup ? 'Retakes and fillers cut' : 'Retakes and fillers kept');
  if (t.font) out.push(`${CAPTION_FONTS[t.font].label} font`);
  if (t.animation) out.push(t.animation === 'none' ? 'Static captions' : `${t.animation[0].toUpperCase()}${t.animation.slice(1)} caption animation`);
  if (t.wordsPerLine) out.push(`${t.wordsPerLine} word${t.wordsPerLine === 1 ? '' : 's'} at a time`);
  if (t.textColor) out.push(`Caption text ${t.textColor}`);
  if (t.hookStyle) out.push(t.hookStyle === 'none' ? 'No hook title' : t.hookStyle === 'box' ? 'Boxed hook title' : 'Serif hook title');
  if (t.grain !== undefined) out.push(t.grain ? 'Film grain' : 'No grain');
  if (t.vignette !== undefined) out.push(t.vignette ? 'Vignette' : 'No vignette');
  if (t.letterbox !== undefined) out.push(t.letterbox ? 'Cinema bars' : 'No cinema bars');
  if (t.transition) out.push(t.transition === 'glitch' ? 'Glitch transitions' : t.transition === 'flash' ? 'Flash transitions' : t.transition === 'blur' ? 'Blur transitions' : t.transition === 'zoom' ? 'Smooth zoom transitions' : 'Clean cuts');
  if (t.motion !== undefined) out.push(t.motion ? 'Moving camera' : 'Static camera');
  if (t.stickers) out.push(t.stickers === 'off' ? 'No stickers' : t.stickers === 'lots' ? 'Lots of stickers' : 'Emoji stickers');
  if (t.callouts !== undefined) out.push(t.callouts ? 'Number callouts' : 'No number callouts');
  if (t.cta !== undefined) out.push(t.cta ? `Ends with “${t.cta}”` : 'No call to action');
  return out;
}

const ZOOM_LEVELS: Record<ZoomLevel, number[]> = {
  none: [1],
  subtle: [1, 1.08],
  normal: [1, 1.16, 1.3],
  strong: [1, 1.24, 1.42],
};
const PACE_SILENCE: Record<Pace, number> = { natural: 0.7, normal: 0.34, tight: 0.26, fast: 0.18 };
const PACE_SHOT: Record<Pace, number> = { natural: 5, normal: 3.4, tight: 2.6, fast: 1.8 };

/** Apply tweaks on top of a style's finish. */
export function applyTweaks(base: ReelFinish, t: ReelTweaks = {}): ReelFinish {
  const f: ReelFinish = { ...base };
  if (t.captions === 'off') f.captionsOff = true;
  else if (t.captions) {
    f.captions = t.captions;
    f.maxWords = REEL_FINISHES[Object.keys(REEL_FINISHES).find((k) => REEL_FINISHES[k].captions === t.captions) ?? 'hook'].maxWords;
  }
  if (t.captionScale) f.captionScale = t.captionScale;
  if (t.captionPosition) f.captionPosition = t.captionPosition;
  if (t.uppercase !== undefined) f.uppercase = t.uppercase;
  if (t.zoom) f.zoom = ZOOM_LEVELS[t.zoom];
  if (t.zoom === 'none' && t.motion === undefined) f.motion = false;
  if (t.pace) {
    f.minSilence = PACE_SILENCE[t.pace];
    f.maxShot = PACE_SHOT[t.pace];
  }
  if (t.musicTrack) f.music = `${t.musicTrack}.mp3`;
  if (t.musicLevel) f.musicGain = t.musicLevel === 'high' ? base.musicGain * 1.8 : t.musicLevel === 'low' ? base.musicGain * 0.5 : base.musicGain;
  if (t.hook === '') f.hook = 'none';
  if (t.grade) f.grade = GRADES[t.grade];
  if (t.flashCuts !== undefined) f.flashCuts = t.flashCuts;
  if (t.progressBar !== undefined) f.progressBar = t.progressBar;
  if (t.shake !== undefined) f.shake = t.shake;
  if (t.sfx !== undefined) f.emphasisSfx = t.sfx;
  if (t.font) f.captionFont = t.font;
  if (t.animation) f.captionAnim = t.animation;
  if (t.textColor) f.captionColor = t.textColor;
  if (t.wordsPerLine) f.maxWords = t.wordsPerLine;
  if (t.hookStyle) f.hook = t.hookStyle;
  if (t.grain !== undefined) f.grain = t.grain;
  if (t.vignette !== undefined) f.vignette = t.vignette;
  if (t.letterbox !== undefined) f.letterbox = t.letterbox;
  if (t.transition) {
    f.flashCuts = t.transition === 'flash';
    f.glitchCuts = t.transition === 'glitch';
    f.blurCuts = t.transition === 'blur';
    f.zoomCuts = t.transition === 'zoom';
  }
  if (t.motion !== undefined) f.motion = t.motion;
  if (t.stickers) f.stickers = t.stickers;
  if (t.callouts !== undefined) f.callouts = t.callouts;
  if (t.cta !== undefined) f.cta = t.cta;
  return f;
}
