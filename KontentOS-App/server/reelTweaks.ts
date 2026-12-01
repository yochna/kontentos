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
import { GRADES, REEL_FINISHES, type CaptionLook, type ReelFinish } from './reelComposer.js';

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
}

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
  for (const key of ['flashCuts', 'progressBar', 'shake', 'sfx', 'cleanup'] as const) {
    if (typeof t[key] === 'boolean') out[key] = t[key] as boolean;
  }
  return out;
}

/** The common asks, understood without a model. Each clause is read on its own. */
export function parseInstruction(text: string): ReelTweaks {
  const t: ReelTweaks = {};
  const hookMatch = /(?:hook|title|headline)\s*(?:to|:|=|says?|reads?)\s*["“]?([^"”\n]{3,90})["”]?/i.exec(text);
  const rest = hookMatch ? text.replace(hookMatch[0], ' ') : text;
  if (hookMatch) t.hook = hookMatch[1].trim();
  const clauses = rest
    .split(/[,.;\n]+|\s+(?:and|then|also|plus|but)\s+(?=(?:no|remove|add|make|more|less|bigger|smaller|put|use|change|turn|without|with|faster|slower|louder|quieter|lo-?fi|black|warm|cinematic|captions?|music|zoom))/i)
    .map((c) => c.trim())
    .filter(Boolean);
  for (const clause of clauses) Object.assign(t, parseClause(clause));
  if (hookMatch) t.hook = hookMatch[1].trim();
  return t;
}

function parseClause(text: string): ReelTweaks {
  const s = ` ${text.toLowerCase().replace(/[’']/g, "'")} `;
  const has = (re: RegExp) => re.test(s);
  const t: ReelTweaks = {};

  if (has(/\b(no|remove|without|hide|drop)\b[^.]*\b(hook|title|headline)\b/)) t.hook = '';

  if (has(/\b(no|remove|without|hide|turn off)\b[^.]*\b(captions?|subtitles?|text)\b/)) t.captions = 'off';
  else if (has(/\b(box|boxed|highlight box(es)?|boxes)\b/)) t.captions = 'box';
  else if (has(/\b(hormozi|bold|punchy captions|big bold)\b/)) t.captions = 'bold';
  else if (has(/\b(clean|simple|sentence case)\b[^.]*\b(captions?|subtitles?)\b/)) t.captions = 'clean';
  else if (has(/\b(serif|editorial|aesthetic|elegant)\b/)) t.captions = 'editorial';
  else if (has(/\b(minimal|subtle|small)\b[^.]*\b(captions?|subtitles?)\b/)) t.captions = 'minimal';

  if (has(/\b(bigger|larger|huge|large|increase)\b[^.]*\b(captions?|subtitles?|text|font)\b|\b(captions?|subtitles?|text|font)\b[^.]*\b(bigger|larger)\b/)) t.captionScale = 1.22;
  if (has(/\b(smaller|tiny|reduce)\b[^.]*\b(captions?|subtitles?|text|font)\b|\b(captions?|subtitles?|text|font)\b[^.]*\bsmaller\b/)) t.captionScale = 0.82;
  if (has(/\b(captions?|subtitles?|text)\b[^.]*\b(at the |on |to the )?top\b|\btop\b[^.]*\b(captions?|subtitles?)\b/)) t.captionPosition = 'top';
  else if (has(/\b(captions?|subtitles?|text)\b[^.]*\b(middle|center|centre)\b/)) t.captionPosition = 'middle';
  else if (has(/\b(captions?|subtitles?|text)\b[^.]*\bbottom\b/)) t.captionPosition = 'bottom';
  if (has(/\b(all caps|uppercase|capital)\b/)) t.uppercase = true;
  if (has(/\b(lowercase|sentence case|no caps)\b/)) t.uppercase = false;

  if (has(/\b(no|remove|without|stop)\b[^.]*\bzooms?\b/)) t.zoom = 'none';
  else if (has(/\b(more|bigger|stronger|extra|punchier|lots of)\b[^.]*\bzooms?\b|\bzoom (in )?more\b|\bpunchier\b/)) t.zoom = 'strong';
  else if (has(/\b(less|fewer|softer|gentle|subtle)\b[^.]*\bzooms?\b/)) t.zoom = 'subtle';

  if (has(/\b(faster|quicker|tighter|snappier|speed (it )?up|more energy|energetic)\b/)) t.pace = 'fast';
  else if (has(/\b(slower|natural|keep (the )?pauses|breathe|calmer)\b/)) t.pace = 'natural';

  if (has(/\b(no|remove|without|mute|kill|turn off)\b[^.]*\bmusic\b/)) t.music = false;
  else if (has(/\b(add|with|some|put)\b[^.]*\bmusic\b/)) t.music = true;
  if (has(/\b(louder|more)\b[^.]*\bmusic\b|\bmusic\b[^.]*\blouder\b/)) { t.musicLevel = 'high'; t.music = true; }
  if (has(/\b(quieter|softer|lower|less)\b[^.]*\bmusic\b|\bmusic\b[^.]*\b(quieter|lower)\b/)) t.musicLevel = 'low';
  if (has(/\b(lo-?fi|chill)\b/)) { t.musicTrack = 'lofi_chill'; t.music = true; }
  else if (has(/\b(cinematic|epic|emotional)\b[^.]*\bmusic\b/)) { t.musicTrack = 'cinematic_ambient'; t.music = true; }
  else if (has(/\b(upbeat|happy|fun)\b/)) { t.musicTrack = 'upbeat_creator'; t.music = true; }
  else if (has(/\b(trending|viral|hype)\b[^.]*\bmusic\b/)) { t.musicTrack = 'viral_pulse'; t.music = true; }

  if (has(/\b(black and white|b&w|black & white|monochrome|grayscale|greyscale)\b/)) t.grade = 'bw';
  else if (has(/\b(warm|warmer|golden)\b/)) t.grade = 'warm';
  else if (has(/\b(cinematic|moody|film look|filmic)\b/)) t.grade = 'cinematic';
  else if (has(/\b(vibrant|saturated|colou?rful|pop(py)?)\b/)) t.grade = 'viral';
  else if (has(/\b(no filter|natural colou?rs?|original colou?rs?)\b/)) t.grade = 'none';

  if (has(/\b(no|remove|without)\b[^.]*\b(flash|flashes|transitions?)\b/)) t.flashCuts = false;
  else if (has(/\b(add|more|with)\b[^.]*\b(flash|flashes|transitions?)\b/)) t.flashCuts = true;
  if (has(/\b(no|remove|hide)\b[^.]*\bprogress bar\b/)) t.progressBar = false;
  else if (has(/\bprogress bar\b/)) t.progressBar = true;
  if (has(/\b(no|remove|without|stop)\b[^.]*\b(shake|shaking)\b/)) t.shake = false;
  else if (has(/\b(shake|impact|hits?)\b/)) t.shake = true;
  if (has(/\b(no|remove|without|mute)\b[^.]*\b(sfx|sound effects?|whoosh|pops?)\b/)) t.sfx = false;
  else if (has(/\b(sfx|sound effects?|whoosh|pops?)\b/)) t.sfx = true;

  if (has(/\b(keep|leave|don't cut|do not cut)\b[^.]*\b(ums?|uhs?|fillers?|retakes?|mistakes?|stutters?|everything i said)\b/)) t.cleanup = false;
  else if (has(/\b(remove|cut|delete|drop|clean)\b[^.]*\b(ums?|uhs?|fillers?|retakes?|mistakes?|stutters?|repeats?)\b/)) t.cleanup = true;

  const colour = /\b(yellow|gold|green|lime|blue|cyan|red|pink|orange|purple|violet|white)\b/.exec(s);
  if (colour && has(/\b(highlight|accent|colou?r|captions?|words?|box)\b/)) t.accent = COLOURS[colour[1]];
  return t;
}

const MODEL_PROMPT = `You turn a creator's request about their short vertical video into edit settings.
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
grade: "bold" | "viral" | "clean" | "cinematic" | "documentary" | "warm" | "bw" | "none"
flashCuts, progressBar, shake, sfx: boolean
cleanup: boolean (true cuts retakes, um/uh fillers and stutters; false keeps everything said)
Request: `;

async function askModel(instruction: string): Promise<ReelTweaks | null> {
  const key = envGeminiKey();
  if (!key) return null;
  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const call = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: MODEL_PROMPT + JSON.stringify(instruction.slice(0, 600)),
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
  if (t.grade) out.push(t.grade === 'bw' ? 'Black and white' : t.grade === 'none' ? 'Original colours' : `${t.grade} grade`);
  if (t.flashCuts !== undefined) out.push(t.flashCuts ? 'Flash transitions' : 'No flashes');
  if (t.progressBar !== undefined) out.push(t.progressBar ? 'Progress bar' : 'No progress bar');
  if (t.shake !== undefined) out.push(t.shake ? 'Impact shakes' : 'No shakes');
  if (t.sfx !== undefined) out.push(t.sfx ? 'Sound effects' : 'No sound effects');
  if (t.cleanup !== undefined) out.push(t.cleanup ? 'Retakes and fillers cut' : 'Retakes and fillers kept');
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
  return f;
}
