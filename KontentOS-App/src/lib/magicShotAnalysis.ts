import type { PressDirectorObservation } from './pressDirector';

export interface FrameDifferenceSample {
  time: number;
  difference: number;
}

export interface MagicShotAnalysis {
  boundaries: number[];
  sampledFrames: number;
  frames: PressDirectorObservation[];
  method: 'video-frames' | 'unavailable';
  note?: string;
}

const SAMPLE_INTERVAL = 0.25;
const MAX_FRAME_SAMPLES = 180;
const MIN_SHOT_GAP = 0.55;
const SEEK_TIMEOUT_MS = 5_000;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function magicShotSampleTimes(duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const interval = Math.max(SAMPLE_INTERVAL, duration / MAX_FRAME_SAMPLES);
  const count = Math.max(1, Math.ceil(duration / interval));
  const last = Math.max(0, duration - 0.001);
  return Array.from({ length: count }, (_, index) =>
    Math.round(Math.min(index * interval, last) * 1000) / 1000
  );
}

function percentile(values: number[], fraction: number): number {
  if (!values.length) return 0;
  const index = clamp(Math.floor((values.length - 1) * fraction), 0, values.length - 1);
  return values[index];
}

/** Adaptive scene-cut detection; motion alone must clear a visibly higher bar than compression noise. */
export function detectShotBoundaries(
  samples: FrameDifferenceSample[],
  duration: number
): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || samples.length < 3) return [];

  const ordered = samples
    .filter((sample) => Number.isFinite(sample.time) && Number.isFinite(sample.difference))
    .sort((a, b) => a.time - b.time);
  const differences = ordered
    .map((sample) => Math.max(0, sample.difference))
    .sort((a, b) => a - b);
  const median = percentile(differences, 0.5);
  const upper = percentile(differences, 0.9);
  const threshold = clamp(Math.max(0.11, median * 3.2, upper * 0.72), 0.11, 0.34);

  const candidates: number[] = [];
  for (let index = 1; index < ordered.length - 1; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    const next = ordered[index + 1];
    if (current.difference < threshold || current.difference + 0.002 < next.difference) continue;
    if (previous.difference >= threshold && current.difference < previous.difference * 1.12) continue;
    const boundary = current.time;
    if (boundary <= MIN_SHOT_GAP || boundary >= duration - MIN_SHOT_GAP) continue;
    if (!candidates.length || boundary - candidates[candidates.length - 1] >= MIN_SHOT_GAP) {
      candidates.push(boundary);
    }
  }
  return candidates.map((time) => Math.round(time * 1000) / 1000);
}

function waitForMediaEvent(
  video: HTMLVideoElement,
  event: 'loadedmetadata' | 'loadeddata' | 'seeked',
  signal?: AbortSignal,
  timeoutMs = 15_000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(event, onReady);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('The source video could not be decoded.'));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('The shot scan was cancelled.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`The video did not reach ${event} in time.`));
    }, timeoutMs);
    video.addEventListener(event, onReady, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function frameDifference(
  context: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  previous: Uint8ClampedArray | null
): { difference: number; pixels: Uint8ClampedArray } {
  context.drawImage(video, 0, 0, context.canvas.width, context.canvas.height);
  const pixels = context.getImageData(0, 0, context.canvas.width, context.canvas.height).data;
  if (!previous) return { difference: 0, pixels };

  let total = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    total += Math.abs(pixels[index] - previous[index]);
    total += Math.abs(pixels[index + 1] - previous[index + 1]);
    total += Math.abs(pixels[index + 2] - previous[index + 2]);
  }
  return { difference: total / (pixels.length * 0.75) / 255, pixels };
}

/** Seek-samples the selected span so background-tab throttling cannot suspend the scan. */
export async function analyzeMagicShots(input: {
  sourceUrl: string;
  sourceStart: number;
  duration: number;
  signal?: AbortSignal;
}): Promise<MagicShotAnalysis> {
  if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') {
    return { boundaries: [], sampledFrames: 0, frames: [], method: 'unavailable', note: 'This browser cannot scan frames.' };
  }
  input.signal?.throwIfAborted();

  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 144;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return { boundaries: [], sampledFrames: 0, frames: [], method: 'unavailable', note: 'This browser cannot read video frames.' };
  }

  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
  if (/^https?:\/\//i.test(input.sourceUrl)) {
    const sourceOrigin = new URL(input.sourceUrl, window.location.href).origin;
    if (sourceOrigin !== window.location.origin) video.crossOrigin = 'anonymous';
  }

  const samples: FrameDifferenceSample[] = [];
  const frames: PressDirectorObservation[] = [];
  let previous: Uint8ClampedArray | null = null;
  let nextFrameSample = 0;
  let scanDuration = input.duration;
  let finished = false;
  let failure = '';
  let resolveScan: (analysis: MagicShotAnalysis) => void;
  let rejectScan: (error: unknown) => void;
  const scan = new Promise<MagicShotAnalysis>((resolve, reject) => {
    resolveScan = resolve;
    rejectScan = reject;
  });

  const finish = () => {
    if (finished) return;
    finished = true;
    video.pause();
    input.signal?.removeEventListener('abort', onAbort);
    video.removeEventListener('error', onError);
    video.removeAttribute('src');
    video.load();
    video.remove();
    const usable = samples.length >= 4;
    resolveScan({
      boundaries: detectShotBoundaries(samples, scanDuration),
      sampledFrames: samples.length,
      frames,
      method: usable ? 'video-frames' : 'unavailable',
      note: usable
        ? failure || undefined
        : failure || 'The frame scan did not get enough pictures, so phrase-timed reframes are being used.',
    });
  };
  const onAbort = () => {
    if (finished) return;
    finished = true;
    video.pause();
    video.removeEventListener('error', onError);
    video.removeAttribute('src');
    video.load();
    video.remove();
    rejectScan(new DOMException('The shot scan was cancelled.', 'AbortError'));
  };
  const onError = () => {
    failure = 'The source could not be scanned, so phrase-timed reframes are being used.';
    finish();
  };
  const capture = (mediaTime: number) => {
    if (finished) return false;
    try {
      const result = frameDifference(context, video, previous);
      previous = result.pixels;
      const localTime = clamp(mediaTime - input.sourceStart, 0, scanDuration);
      samples.push({
        time: Math.round(localTime * 1000) / 1000,
        difference: result.difference,
      });
      if (frames.length < 6 && localTime + 0.01 >= nextFrameSample) {
        let brightness = 0;
        let counted = 0;
        for (let index = 0; index < result.pixels.length; index += 32) {
          brightness += result.pixels[index] * 0.2126 + result.pixels[index + 1] * 0.7152 + result.pixels[index + 2] * 0.0722;
          counted += 1;
        }
        frames.push({
          timeSec: Math.round(localTime * 1000) / 1000,
          dataUrl: canvas.toDataURL('image/jpeg', 0.72),
          changeScore: Math.round(result.difference * 1000) / 1000,
          brightness: Math.round(brightness / Math.max(1, counted)),
        });
        nextFrameSample = scanDuration * (frames.length + 1) / 6;
      }
      return true;
    } catch {
      failure = 'The browser blocked frame reading, so phrase-timed reframes are being used.';
      finish();
      return false;
    }
  };

  document.body.appendChild(video);
  video.addEventListener('error', onError, { once: true });
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const metadataReady = waitForMediaEvent(video, 'loadedmetadata', input.signal);
    video.src = input.sourceUrl;
    await metadataReady;
    const sourceEnd = Number.isFinite(video.duration) ? video.duration : input.sourceStart + input.duration;
    const seekEnd = Math.min(input.sourceStart + input.duration, sourceEnd);
    if (!(seekEnd > input.sourceStart)) {
      failure = 'The selected span is past the end of the source, so no frame scan was possible.';
      finish();
      return await scan;
    }
    scanDuration = seekEnd - input.sourceStart;
    if (video.readyState < 2) await waitForMediaEvent(video, 'loadeddata', input.signal);

    const analysisBudget = Math.min(45_000, Math.max(12_000, scanDuration * 1000));
    const deadline = Date.now() + analysisBudget;
    const sampleTimes = magicShotSampleTimes(scanDuration);
    for (const localTime of sampleTimes) {
      input.signal?.throwIfAborted();
      if (finished) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        failure = 'The frame scan stopped early, so the edit is using the pictures it could read plus phrase timing.';
        break;
      }
      const target = input.sourceStart + localTime;
      if (Math.abs(video.currentTime - target) > 0.001) {
        const seeked = waitForMediaEvent(video, 'seeked', input.signal, Math.min(SEEK_TIMEOUT_MS, remaining));
        video.currentTime = target;
        await seeked;
      }
      input.signal?.throwIfAborted();
      if (!capture(video.currentTime)) break;
    }
    if (!failure && samples.length < sampleTimes.length) {
      failure = 'The frame scan stopped early, so the edit is using the pictures it could read plus phrase timing.';
    }
    finish();
    return await scan;
  } catch (error) {
    if (input.signal?.aborted) {
      onAbort();
      throw error;
    }
    failure = 'The frame scan was unavailable, so phrase-timed reframes are being used.';
    finish();
    return await scan;
  }
}
