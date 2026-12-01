/**
 * Where is the speaker in a wide shot? A landscape talking-head reframed to 9:16 should crop around
 * the person, not sit small on a blurred backdrop. Three frames from the span go to Gemini, which
 * answers with the horizontal centre of the main person's face; no key, no person or no answer
 * leaves the reel on the safe blurred-backdrop framing.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { GoogleGenAI } from '@google/genai';
import { envGeminiKey } from './geminiKey.js';

const PROMPT = `These are frames from one landscape video. Is there one main person on camera (a talking head, vlogger, presenter or interview subject)?
Reply with JSON only: {"person": boolean, "x": number}
x is the horizontal centre of that person's face as a fraction of the frame width, 0 = left edge, 1 = right edge. If there is no single main person, or the frames show products, screens or scenery, set person to false.`;

function grabFrame(source: string, at: number, out: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', at.toFixed(2), '-i', source,
      '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '6', '-y', out], { stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 && fs.existsSync(out)); });
  });
}

/** Parse the model's reply into a usable position, or null. */
export function readSubjectReply(text: string): number | null {
  try {
    const parsed = JSON.parse(text.replace(/^```(?:json)?|```$/g, '').trim()) as { person?: unknown; x?: unknown };
    if (parsed.person !== true || typeof parsed.x !== 'number' || !Number.isFinite(parsed.x)) return null;
    if (parsed.x < 0 || parsed.x > 1) return null;
    return Math.round(parsed.x * 1000) / 1000;
  } catch {
    return null;
  }
}

export async function locateSubject(source: string, span: { start: number; end: number }): Promise<number | null> {
  const key = envGeminiKey();
  if (!key) return null;
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kontentos-subject-'));
  try {
    const length = Math.max(0.5, span.end - span.start);
    const images: { inlineData: { data: string; mimeType: string } }[] = [];
    for (const [i, f] of [0.2, 0.5, 0.8].entries()) {
      const out = path.join(dir, `f${i}.jpg`);
      if (await grabFrame(source, span.start + length * f, out)) {
        images.push({ inlineData: { data: (await fs.promises.readFile(out)).toString('base64'), mimeType: 'image/jpeg' } });
      }
    }
    if (!images.length) return null;
    const ai = new GoogleGenAI({ apiKey: key });
    const call = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: [{ role: 'user', parts: [...images, { text: PROMPT }] }],
      config: { responseMimeType: 'application/json', temperature: 0 },
    });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000));
    const response = await Promise.race([call, timeout]).catch(() => null);
    const text = response && typeof (response as { text?: unknown }).text === 'string' ? (response as { text: string }).text : '';
    return text ? readSubjectReply(text) : null;
  } catch {
    return null;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
