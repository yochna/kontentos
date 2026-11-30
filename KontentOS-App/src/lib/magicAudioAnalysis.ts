import { readBoundedResponse } from './sourcePreflight';

export interface MagicAudioAnalysis {
  peaks: number[];
  method: 'decoded-audio' | 'unavailable';
  note?: string;
}

const MAX_SOURCE_BYTES = 120 * 1024 * 1024;
const WINDOW_SECONDS = 0.05;
const MIN_PEAK_GAP = 0.32;
const DECODE_BUDGET_MS = 20_000;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function percentile(values: number[], fraction: number): number {
  if (!values.length) return 0;
  return values[clamp(Math.floor((values.length - 1) * fraction), 0, values.length - 1)];
}

/** Strong, separated energy rises are edit anchors; this deliberately does not claim a music BPM. */
export function detectAudioOnsets(energy: number[], duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || energy.length < 4) return [];
  const clean = energy.map((value) => Number.isFinite(value) ? Math.max(0, value) : 0);
  const flux = clean.slice(1).map((value, index) => Math.max(0, Math.log(value + 0.0001) - Math.log(clean[index] + 0.0001)));
  const sorted = [...flux].sort((a, b) => a - b);
  const threshold = Math.max(0.32, percentile(sorted, 0.5) * 3, percentile(sorted, 0.75) * 1.35);
  const peaks: number[] = [];
  for (let index = 1; index < flux.length - 1; index += 1) {
    if (flux[index] < threshold || flux[index] + 0.002 < flux[index + 1]) continue;
    if (flux[index] < flux[index - 1] * 1.08) continue;
    const time = (index + 1) * WINDOW_SECONDS;
    if (time < 0.15 || time > duration - 0.15) continue;
    if (!peaks.length || time - peaks[peaks.length - 1] >= MIN_PEAK_GAP) {
      peaks.push(Math.round(time * 1000) / 1000);
    }
    if (peaks.length >= 96) break;
  }
  return peaks;
}

async function fetchAudio(sourceUrl: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const urls = [sourceUrl];
  if (/^https?:\/\//i.test(sourceUrl)) urls.push(`/api/proxy-media?url=${encodeURIComponent(sourceUrl)}`);
  let lastError: unknown;
  for (const url of urls) {
    try {
      const response = await fetch(url, { credentials: 'same-origin', signal });
      if (!response.ok) throw new Error(`Audio source returned ${response.status}.`);
      return await readBoundedResponse(response, MAX_SOURCE_BYTES, 'The audio source', signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('The audio source could not be read.');
}

/** Decode the creator's own audio and expose measured onsets to the local or AI director. */
export async function analyzeMagicAudio(input: {
  sourceUrl: string;
  sourceStart: number;
  duration: number;
  signal?: AbortSignal;
}): Promise<MagicAudioAnalysis> {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') {
    return { peaks: [], method: 'unavailable', note: 'This browser cannot measure audio onsets.' };
  }
  input.signal?.throwIfAborted();
  let context: AudioContext | null = null;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    const bytes = await fetchAudio(input.sourceUrl, input.signal);
    input.signal?.throwIfAborted();
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) throw new Error('Web Audio is unavailable.');
    context = new AudioContextClass();
    const decoded = await Promise.race([
      context.decodeAudioData(bytes.slice(0)),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Audio analysis passed its time budget.')), DECODE_BUDGET_MS);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    timeout = null;
    const startSample = clamp(Math.floor(input.sourceStart * decoded.sampleRate), 0, decoded.length);
    const endSample = clamp(Math.ceil((input.sourceStart + input.duration) * decoded.sampleRate), startSample, decoded.length);
    const windowSize = Math.max(1, Math.floor(decoded.sampleRate * WINDOW_SECONDS));
    const energy: number[] = [];
    for (let offset = startSample; offset < endSample; offset += windowSize) {
      const end = Math.min(endSample, offset + windowSize);
      let sum = 0;
      let count = 0;
      for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
        const samples = decoded.getChannelData(channel);
        for (let index = offset; index < end; index += 1) {
          sum += samples[index] * samples[index];
          count += 1;
        }
      }
      energy.push(count ? Math.sqrt(sum / count) : 0);
    }
    return { peaks: detectAudioOnsets(energy, (endSample - startSample) / decoded.sampleRate), method: 'decoded-audio' };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return {
      peaks: [],
      method: 'unavailable',
      note: 'Audio onsets could not be measured, so cuts are using speech and picture timing.',
    };
  } finally {
    if (timeout) clearTimeout(timeout);
    await context?.close().catch(() => undefined);
  }
}
