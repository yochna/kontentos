/**
 * Speech audio for transcription. A raw phone video is often 60-150 MB, far past what can be sent
 * inline to a speech model, so only its voice goes: mono, 16 kHz, low-bitrate AAC (about 0.3 MB a
 * minute). The same pass finds where the speaker is talking, so text that comes back without timings
 * is placed on the actual speech instead of being spread evenly over the clip.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { parseSilences } from './reelComposer.js';

export interface SpeechRange { start: number; end: number }
export interface TimedCue { id: number; start: string; end: string; text: string }

function run(args: string[], timeoutMs: number): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-200_000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve({ code: -1, stderr }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
}

export interface ExtractedSpeech {
  audio: Buffer;
  mimeType: 'audio/mp4';
  duration: number;
  speech: SpeechRange[];
}

/** Pull the voice out of a clip, and where it speaks. Null when the clip has no audio at all. */
export async function extractSpeech(sourcePath: string): Promise<ExtractedSpeech | null> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kontentos-speech-'));
  // MP4 audio (AAC) is the container the speech models are known to accept; MP3 was refused.
  const out = path.join(dir, 'speech.m4a');
  try {
    const result = await run(
      ['-hide_banner', '-nostdin', '-i', sourcePath, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000',
        '-af', 'highpass=f=70,silencedetect=noise=-36dB:d=0.25', '-c:a', 'aac', '-b:a', '40k', '-f', 'mp4', '-movflags', '+faststart', '-y', out],
      180_000
    );
    if (result.code !== 0 || !fs.existsSync(out)) return null;
    const audio = await fs.promises.readFile(out);
    if (audio.length < 1024) return null;
    const durationMatch = /time=(\d+):(\d+):([\d.]+)/g;
    let duration = 0;
    for (const m of result.stderr.matchAll(durationMatch)) duration = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const declared = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(result.stderr);
    if (declared) duration = Math.max(duration, Number(declared[1]) * 3600 + Number(declared[2]) * 60 + Number(declared[3]));
    const silences = parseSilences(result.stderr, duration);
    return { audio, mimeType: 'audio/mp4', duration, speech: speechFromSilences(silences, duration) };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The talking parts: everything between the pauses, ignoring blips under a fifth of a second. */
export function speechFromSilences(silences: SpeechRange[], duration: number): SpeechRange[] {
  const out: SpeechRange[] = [];
  let cursor = 0;
  for (const s of [...silences].sort((a, b) => a.start - b.start)) {
    if (s.start - cursor >= 0.2) out.push({ start: cursor, end: s.start });
    cursor = Math.max(cursor, s.end);
  }
  if (duration - cursor >= 0.2) out.push({ start: cursor, end: duration });
  return out.length ? out : duration > 0 ? [{ start: 0, end: duration }] : [];
}

export function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

/**
 * Place untimed words on the speech: each talking stretch gets a share of the words in proportion to
 * its length, words inside it are weighted by their letters, and cues of about three words never
 * straddle a pause.
 */
export function alignToSpeech(text: string, speech: SpeechRange[], wordsPerCue = 3): TimedCue[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length || !speech.length) return [];
  const total = speech.reduce((sum, r) => sum + (r.end - r.start), 0);
  const weight = (w: string) => Math.max(1.6, w.replace(/[^\p{L}\p{N}]/gu, '').length) + (/[.,!?;:]$/.test(w) ? 1.2 : 0);
  const totalWeight = words.reduce((sum, w) => sum + weight(w), 0);
  // Walk the words along the speech timeline, which skips the pauses.
  const timed: { word: string; start: number; end: number }[] = [];
  let spent = 0;
  const toClock = (talk: number) => {
    let left = talk;
    for (const r of speech) {
      const len = r.end - r.start;
      if (left <= len + 1e-9) return r.start + left;
      left -= len;
    }
    return speech[speech.length - 1].end;
  };
  const rangeOf = (clock: number) => speech.findIndex((r) => clock >= r.start - 1e-6 && clock <= r.end + 1e-6);
  for (const w of words) {
    const share = (weight(w) / totalWeight) * total;
    const start = toClock(spent);
    spent += share;
    let end = toClock(spent - 1e-6);
    // A word never runs over a pause: it ends where its own stretch of speech ends.
    const own = speech[rangeOf(start)];
    if (own && end > own.end) end = own.end;
    timed.push({ word: w, start, end: Math.max(end, start + 0.05) });
  }
  const cues: TimedCue[] = [];
  let group: typeof timed = [];
  const flush = () => {
    if (!group.length) return;
    cues.push({ id: cues.length + 1, start: srtTime(group[0].start), end: srtTime(group[group.length - 1].end), text: group.map((g) => g.word).join(' ') });
    group = [];
  };
  for (const t of timed) {
    if (group.length && (group.length >= wordsPerCue || rangeOf(t.start) !== rangeOf(group[group.length - 1].start))) flush();
    group.push(t);
    if (/[.!?]$/.test(t.word)) flush();
  }
  flush();
  return cues;
}

const toSec = (v: unknown): number | null => {
  const m = /^(\d+):(\d+):(\d+)[,.](\d+)$/.exec(String(v ?? '').trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`) : null;
};

/**
 * Timings a model wrote can be invented: past the end of the clip, out of order, or bunched at the
 * start. They are kept only when they look like the audio; otherwise the words are re-placed on
 * the detected speech.
 */
export function timingsLookReal(cues: { start: unknown; end: unknown }[], duration: number): boolean {
  if (!cues.length || duration <= 0) return false;
  let last = -1;
  for (const c of cues) {
    const s = toSec(c.start);
    const e = toSec(c.end);
    if (s === null || e === null || e < s || s < last - 0.5 || e > duration + 1.5) return false;
    last = s;
  }
  const lastEnd = toSec(cues[cues.length - 1].end) ?? 0;
  return lastEnd >= duration * 0.5;
}
