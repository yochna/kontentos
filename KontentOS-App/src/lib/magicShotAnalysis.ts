export interface FrameDifferenceSample {
  time: number;
  difference: number;
}

export interface MagicShotAnalysis {
  boundaries: number[];
  sampledFrames: number;
  method: 'video-frames' | 'unavailable';
  note?: string;
}

const SAMPLE_INTERVAL = 0.25;
const MIN_SHOT_GAP = 0.55;
const PLAYBACK_RATE = 4;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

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
  event: 'loadedmetadata' | 'seeked',
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener(event, onReady);
      signal?.removeEventListener('abort', onAbort);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('The shot scan was cancelled.', 'AbortError'));
    };
    video.addEventListener(event, onReady, { once: true });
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

/**
 * Samples the selected span at four times normal speed. The scan is advisory: a blocked canvas or
 * throttled tab falls back to phrase-timed reframes rather than failing an otherwise valid render.
 */
export async function analyzeMagicShots(input: {
  sourceUrl: string;
  sourceStart: number;
  duration: number;
  signal?: AbortSignal;
}): Promise<MagicShotAnalysis> {
  if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') {
    return { boundaries: [], sampledFrames: 0, method: 'unavailable', note: 'This browser cannot scan frames.' };
  }
  input.signal?.throwIfAborted();

  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 72;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return { boundaries: [], sampledFrames: 0, method: 'unavailable', note: 'This browser cannot read video frames.' };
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
  let previous: Uint8ClampedArray | null = null;
  let nextSample = 0;
  let scanDuration = input.duration;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  let frameRequest = 0;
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
    if (timeout) clearTimeout(timeout);
    if (interval) clearInterval(interval);
    if (frameRequest) video.cancelVideoFrameCallback(frameRequest);
    input.signal?.removeEventListener('abort', onAbort);
    video.removeEventListener('error', onError);
    video.removeAttribute('src');
    video.load();
    video.remove();
    const usable = samples.length >= 4;
    resolveScan({
      boundaries: detectShotBoundaries(samples, scanDuration),
      sampledFrames: samples.length,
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
    if (timeout) clearTimeout(timeout);
    if (interval) clearInterval(interval);
    if (frameRequest) video.cancelVideoFrameCallback(frameRequest);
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
    if (finished || mediaTime + 0.01 < nextSample) return;
    try {
      const result = frameDifference(context, video, previous);
      previous = result.pixels;
      samples.push({
        time: Math.round(clamp(mediaTime - input.sourceStart, 0, scanDuration) * 1000) / 1000,
        difference: result.difference,
      });
    } catch {
      failure = 'The browser blocked frame reading, so phrase-timed reframes are being used.';
      finish();
      return;
    }
    const sampledThrough = samples.at(-1)?.time ?? 0;
    if (video.ended && sampledThrough < scanDuration - SAMPLE_INTERVAL) {
      failure = 'The source ended before the frame scan finished, so phrase timing fills the remaining pictures.';
    }
    if (sampledThrough >= scanDuration - SAMPLE_INTERVAL || video.ended) {
      finish();
      return;
    }
    while (nextSample <= mediaTime - input.sourceStart) nextSample += SAMPLE_INTERVAL;
  };
  const requestFrame = () => {
    if (finished) return;
    frameRequest = video.requestVideoFrameCallback((_, metadata) => {
      capture(metadata.mediaTime);
      requestFrame();
    });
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

    const seeked = waitForMediaEvent(video, 'seeked', input.signal);
    video.currentTime = input.sourceStart;
    await seeked;
    capture(input.sourceStart);
    if (finished) return await scan;

    video.playbackRate = PLAYBACK_RATE;
    const analysisBudget = Math.min(45_000, Math.max(12_000, scanDuration * 1000));
    timeout = setTimeout(() => {
      const sampledThrough = samples.at(-1)?.time ?? 0;
      if (sampledThrough < scanDuration - SAMPLE_INTERVAL) {
        failure = 'The frame scan stopped early, so the edit is using the pictures it could read plus phrase timing.';
      }
      finish();
    }, analysisBudget);

    if (typeof video.requestVideoFrameCallback === 'function') {
      await video.play();
      if (finished) return await scan;
      requestFrame();
    } else {
      interval = setInterval(() => capture(video.currentTime), 40);
      await video.play();
    }
    return await scan;
  } catch (error) {
    if (input.signal?.aborted) throw error;
    failure = 'The frame scan was unavailable, so phrase-timed reframes are being used.';
    finish();
    return await scan;
  }
}
