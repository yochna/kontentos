import { GoogleGenAI } from '@google/genai';
import { engineTimeout, isEngineCeiling, readEngineJson } from './engine.js';
import { envGeminiKey } from './geminiKey.js';
import { DEFAULT_MODEL } from './routes/caption.js';
import {
  normalizePressDirectorPlan,
  type PressDirectorObservation,
  type PressDirectorPlan,
  type PressDirectorResult,
  type PressDirectorWord,
} from '../src/lib/pressDirector.js';
import type { PressStyle } from '../src/lib/press.js';

const ATTEMPT_TIMEOUT_MS = 12_000;
const MAX_FRAMES = 6;
const MAX_FRAME_BYTES = 700_000;
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';

function systemPrompt(style: PressStyle, duration: number): string {
  return `You are the senior short-form editor inside KontentOS. Direct one real creator take into a finished vertical reel. The selected direction is "${style.label}": ${style.note}

You see the numbered transcript, detected picture cuts, measured audio onsets and up to six real frames. Choose an edit, not a cosmetic filter. Build a clear opening, a visual rhythm and a payoff. Use hard cuts, reframes, restrained speed-of-information changes, freeze accents, kinetic caption groups and transitions only where the content earns them.

HARD RULES:
- Return strict JSON only, with the exact shape below.
- Every index is an integer shown in [n] before a transcript word. Never invent an index or a timestamp.
- Keep the footage in its original order. Do not remove or rewrite words.
- Use 4-14 cutWords at natural phrase, visible-cut or audio-onset anchors. Do not cut every word.
- punchWords: 1-4 genuine emphasis beats. freezeWords: 0-2 payoff accents.
- transitions: 0-5 entries, anchored to cutWords. "glitch" and "whip" are accents, not a style applied to every cut.
- captionGroups cover every word exactly once, in order, 2-6 words per group, broken on natural thought boundaries.
- sfx: 0-2 restrained accents. Never add meme sounds.
- opening and ending describe the treatment; all words shown must still come from the transcript or the creator's real brand line.
- No claims about speech, facts, identity or visuals that are not present in the supplied material.
- Total reel duration stays ${duration.toFixed(2)} seconds. You do not control encoding settings.

SHAPE:
{
  "version": 1,
  "rationale": "one sentence describing the editorial structure",
  "pace": "tight|balanced|breathing",
  "hookWord": 0,
  "payoffWord": 0,
  "cutWords": [0],
  "punchWords": [0],
  "freezeWords": [0],
  "transitions": [{"wordIndex": 0, "type": "cut|flash|dip|whip|glitch|zoom"}],
  "captionGroups": [[0, 2]],
  "sfx": [{"wordIndex": 0, "asset": "pop|whoosh|chime|glitch"}],
  "opening": "cold-open|title|straight",
  "ending": "brand|title|hold"
}

Use null for hookWord or payoffWord when no word earns it. Use [] for empty lists. Be decisive, varied and professional rather than childish.`;
}

function decodeFrame(frame: PressDirectorObservation): { mimeType: string; data: string } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(frame?.dataUrl || '').trim());
  if (!match || match[2].length < 200 || match[2].length > MAX_FRAME_BYTES) return null;
  return { mimeType: match[1] === 'image/jpg' ? 'image/jpeg' : match[1], data: match[2] };
}

function fallback(reason: string): PressDirectorResult {
  return {
    status: 'fallback',
    modelUsed: 'local',
    rationale: 'Using transcript, picture and audio timing for local edit direction.',
    plan: null,
    reason,
    createdAt: new Date().toISOString(),
  };
}

/** Ask for bounded creative choices; the shared normalizer remains the authority on what renders. */
export async function directPressEdit(input: {
  words: PressDirectorWord[];
  style: PressStyle;
  duration: number;
  detectedBoundaries: number[];
  audioPeaks: number[];
  frames?: PressDirectorObservation[];
  preferredModel?: string;
}): Promise<PressDirectorResult> {
  if (!envGeminiKey()) return fallback('No AI engine is configured on this server.');
  if (!input.words.length) return fallback('There are no timed words to direct.');

  const usableFrames = (input.frames || []).slice(0, MAX_FRAMES).map(decodeFrame).filter(Boolean) as Array<{
    mimeType: string;
    data: string;
  }>;
  const transcript = input.words.map((word) =>
    `[${word.index}] "${word.word.replace(/"/g, "'")}" ${word.start.toFixed(2)}-${word.end.toFixed(2)}`
  );
  const prompt = `${systemPrompt(input.style, input.duration)}

Detected picture cuts (seconds): ${JSON.stringify(input.detectedBoundaries.slice(0, 40))}
Measured audio onsets (seconds): ${JSON.stringify(input.audioPeaks.slice(0, 80))}
Transcript:
${transcript.join('\n')}`;
  const parts: any[] = [{ text: prompt }];
  usableFrames.forEach((frame, index) => {
    parts.push({ text: `\nReal frame ${index + 1}:` });
    parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
  });

  try {
    const ai = new GoogleGenAI({
      apiKey: envGeminiKey()!,
      httpOptions: { headers: { 'User-Agent': 'kontentos-editorial-studio' } },
    });
    const models = Array.from(new Set([
      input.preferredModel,
      DEFAULT_MODEL,
      FALLBACK_MODEL,
    ].filter(Boolean))) as string[];
    for (const model of models) {
      try {
        const response = await engineTimeout(
          ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts }],
            config: { responseMimeType: 'application/json', temperature: 0.35 },
          }),
          ATTEMPT_TIMEOUT_MS,
          `Timeout with model ${model}`,
        );
        const raw = typeof response?.text === 'string'
          ? readEngineJson<PressDirectorPlan>(response.text)
          : null;
        const plan = normalizePressDirectorPlan(raw, input.words.length);
        if (!plan) continue;
        return {
          status: 'engine',
          modelUsed: model,
          rationale: plan.rationale || 'Directed from the transcript, visible cuts and measured audio onsets.',
          plan,
          createdAt: new Date().toISOString(),
        };
      } catch (error: any) {
        if (isEngineCeiling(error?.message)) break;
      }
    }
    return fallback('The AI director did not answer with a usable edit plan.');
  } catch (error) {
    console.warn('Press director skipped:', error instanceof Error ? error.message : error);
    return fallback('The AI director could not be reached.');
  }
}
