import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Icon } from '@/lib/icons';
import { Badge, Button, Card, PageHeader, PageShell, StatusPill } from '@/components/ui';
import { EmptyState } from '@/components/ui/empty';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { notify } from '@/components/ui/toast';
import { OfflinePlate, useMediaSource } from '@/components/OfflinePlate';
import PressDeck from '@/components/PressDeck';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import { navigate, useNavPayload } from '@/lib/nav';
import { fmtBytes, selectCut, useSelectedCutId } from '@/lib/bench';
import { copyVoice, readBrandKit } from '@/lib/brandKit';
import { copyModel, copyModelLabel } from '@/lib/prefs';
import { checkCut, type CutProgress, type CutRequest } from '@/lib/browserCut';
import { prepareMagicReel, renderPreparedMagicReel } from '@/lib/magicEdit';
import {
  PRESS_STYLES,
  deckByline,
  plainHighlights,
  pressOutputIds,
  pressStyle,
  preferredPressSource,
  pressTimecode,
  type PressBundle,
  type PressJob,
  type PressStep,
} from '@/lib/press';
import { makeZip, type ZipEntry } from '@/lib/zip';
import { canBurn } from '@/lib/burnCaptions';
import { TOUR_SAMPLE_KEY } from '@/lib/tour';
import { spanCues } from '@/lib/captionFiles';
import { pressDirectorByline } from '@/lib/pressDirector';
import { Switch } from '@/components/ui/switch';

/**
 * The Press — the one button this app is pitched on.
 *
 * Every part of it already existed behind its own screen: Intake takes the footage, the transcript
 * gives it words, the Studio finds a short, the Card station draws a deck. Walking those screens in
 * order is work, not a demo. Here the creator picks a clip and a style and clicks once; the server
 * chooses the span and writes everything it can reach, this tab directs the real edit, and the
 * server encodes it. The browser exporter remains a fallback when native rendering cannot start.
 *
 * So the screen owns one sequence with a frame scan and an encode in the middle of it, and every
 * step says what it actually did. Nothing here claims a file that is not in the vault.
 */

/** The writing is two engine calls deep; a press that stopped answering has to be re-read, not awaited forever. */
const POLL_MS = 1_200;
const MAX_POLLS = 600;
const SERVER_WAIT_MS = 11 * 60_000;
const DIRECTOR_RECOVERY_MS = 40_000;

const STEP_ICONS: Record<PressStep['id'], string> = {
  reel: 'movie',
  captions: 'subtitles',
  deck: 'photo_size_select_actual',
  copy: 'edit_note',
};

/** A running reel belongs to the server; a waiting reel still needs this tab to direct and start it. */
function isWriting(job: PressJob): boolean {
  return job.steps.some((step) =>
    step.id === 'reel' ? step.state === 'running' : step.state === 'running' || step.state === 'waiting'
  );
}

function waitForServerReel(
  id: string,
  signal: AbortSignal,
  onRead: (job: PressJob) => void
): Promise<PressJob> {
  const deadline = Date.now() + SERVER_WAIT_MS;
  return (async () => {
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const fresh = await api.getPress(id, signal);
      if (!fresh) throw new Error('This press could not be read while the server was rendering.');
      onRead(fresh);
      const reel = fresh.steps.find((step) => step.id === 'reel');
      if (reel?.state === 'done' || reel?.state === 'failed') return fresh;
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve();
        }, POLL_MS);
        const abort = () => {
          window.clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          reject(new DOMException('The render wait was cancelled.', 'AbortError'));
        };
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    throw new Error('The server render has not answered within eleven minutes. Reopen this press to check it.');
  })();
}

const fileBase = (title: string) =>
  (title || 'kontentos-press').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'kontentos-press';

/** The job's own plan, in the shape the browser encoder reads. Every field came off the creator's record. */
function cutRequestFor(pressed: PressJob): CutRequest {
  return {
    fileUrl: pressed.plan.source.fileUrl,
    fileSize: pressed.plan.source.fileSize,
    sourceSeconds: pressed.plan.source.duration,
    start: pressed.plan.span.start,
    duration: pressed.plan.duration,
    targetAspect: pressed.plan.targetAspect,
    sourceAspect: pressed.plan.source.aspectRatio,
  };
}

/**
 * The sample take: a short silent clip that ships with the app, plus a script written about this
 * very product. It exists so anyone can watch a whole press run without owning a video first. The
 * script is the "transcript" and is labelled as a sample; nothing here pretends the footage says it.
 */
const SAMPLE_CLIP_URL = '/broll/tech_system.mp4';
const SAMPLE_SCRIPT =
  'Most creators film one clip and post it once. That is the mistake. One clip can feed a reel, a carousel and your captions. ' +
  'Here is the trick. Upload the take, pick a style and press one button. ' +
  'In a minute you get a vertical reel, four swipeable cards and caption files. ' +
  'No timeline, no switching tools, no starting from a blank page. Film once. Publish everywhere.';

function saveTextFile(text: string, fileName: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The words a creator pastes beside the reel, in the order the post reads. Empty when there are none. */
function postCopyText(bundle: PressBundle): string {
  const deckCaption = bundle.deck?.socialCaption?.trim() ?? '';
  return [
    bundle.hook && `HOOK\n${bundle.hook}`,
    bundle.caption && `CAPTION\n${bundle.caption}`,
    deckCaption && `CAROUSEL CAPTION\n${deckCaption}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The carousel as plain words, one block per card — what survives when the PDF could not be drawn. */
function carouselText(deck: NonNullable<PressBundle['deck']>): string {
  return deck.slides
    .map((slide, i) =>
      [`${i + 1}/${deck.slides.length}`, plainHighlights(slide.headline), plainHighlights(slide.supportingText)]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n');
}

async function copyField(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify.ok(`${label} copied.`);
  } catch {
    notify.bad('The browser blocked the clipboard. Select the text and copy it yourself.');
  }
}

export default function Press() {
  const { videos, uploadVideo, transcripts, saveScript, refresh } = useStore();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [scriptText, setScriptText] = useState('');
  const [savingScript, setSavingScript] = useState(false);
  const [cueCheck, setCueCheck] = useState<{ videoId: string; state: 'ready' | 'none' | 'error' } | null>(null);
  const [cueRead, setCueRead] = useState(0);

  const [videoId, setVideoId] = useState('');
  const [styleId, setStyleId] = useState<string>('hook');
  const [job, setJob] = useState<PressJob | null>(null);
  const [presses, setPresses] = useState<PressJob[]>([]);
  const [pressesLoaded, setPressesLoaded] = useState(false);
  const [intakePct, setIntakePct] = useState<number | null>(null);
  const [pressing, setPressing] = useState(false);
  const [renderMode, setRenderMode] = useState<'server' | 'browser' | null>(null);
  // On by default: most people watch a short with the sound off. A ref carries it into the encoder,
  // which is memoized and must not be rebuilt every time the switch moves.
  const [burnCaptions, setBurnCaptions] = useState(true);
  const burnRef = useRef(true);
  const [aiDirector, setAiDirector] = useState(false);
  const aiDirectorRef = useRef(false);
  const [burnedIn, setBurnedIn] = useState<string | null>(null);
  const [encode, setEncode] = useState<CutProgress | null>(null);
  const [reelPct, setReelPct] = useState<number | null>(null);
  const [polling, setPolling] = useState(false);
  const [note, setNote] = useState<{ kind: 'info' | 'bad'; text: string } | null>(null);

  const deckPdfRef = useRef<(() => Promise<Blob>) | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const awaitingResults = useRef(false);
  const [bundling, setBundling] = useState(false);

  const pollRef = useRef<number | null>(null);
  const readVersion = useRef(0);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  // A clip is pressable when the server can read its file and knows its length; anything else is a
  // 409 or a 410 the creator would only get to read after clicking.
  const sources = useMemo(() => videos.filter((v) => v.status === 'ready' && v.media_available !== false), [videos]);
  const video = sources.find((v) => v.id === videoId) ?? null;
  const style = pressStyle(styleId) ?? PRESS_STYLES[0];
  // Press history is the provenance record for generated vault clips; Video rows predate it.
  const generatedOutputIds = useMemo(() => pressOutputIds(job ? [job, ...presses] : presses), [job, presses]);
  const generatedSourceJob = video
    ? [job, ...presses].find((pressed): pressed is PressJob => pressed?.bundle?.clipVideoId === video.id) ?? null
    : null;

  useEffect(() => {
    if (!job) return;
    setPresses((current) => current.some((pressed) => pressed.id === job.id && pressed.updatedAt === job.updatedAt)
      ? current
      : [job, ...current.filter((pressed) => pressed.id !== job.id)]);
  }, [job]);

  const navPayload = useNavPayload<{ videoId?: string }>('press');
  useEffect(() => {
    const target = navPayload?.videoId;
    if (target && sources.some((v) => v.id === target)) setVideoId(target);
  }, [navPayload, sources]);

  // The rail owns which cut is lit. Only follow an actual change, so a refresh never undoes a pick
  // the creator just made in this station.
  const litCutId = useSelectedCutId();
  const followed = useRef<string | null>(null);
  const railReady = useRef(false);
  const [sampling, setSampling] = useState(false);
  // Once a press exists the take and style fold into one line so the results are on screen, not
  // below two tall setup cards. "Change" opens them again.
  const [changeSetup, setChangeSetup] = useState(false);
  const setupInteracted = useRef(false);
  // The take a sample just created: once its transcript is ready, the press runs by itself.
  const autoPress = useRef<string | null>(null);
  useEffect(() => {
    if (!pressesLoaded) return;
    if (!railReady.current) {
      railReady.current = true;
      followed.current = litCutId;
      return;
    }
    if (!litCutId || litCutId === followed.current) return;
    followed.current = litCutId;
    if (sources.some((v) => v.id === litCutId)) setVideoId(litCutId);
  }, [litCutId, pressesLoaded, sources]);

  useEffect(() => {
    if (!pressesLoaded || sources.length === 0) return;
    if (sources.some((source) => source.id === videoId)) return;
    const preferred = preferredPressSource(sources, generatedOutputIds, job?.sourceVideoId);
    if (preferred) setVideoId(preferred.id);
  }, [generatedOutputIds, job?.sourceVideoId, pressesLoaded, sources, videoId]);

  const stopPolling = useCallback(() => {
    readVersion.current += 1;
    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    setPolling(false);
  }, []);

  const poll = useCallback((id: string) => {
    stopPolling();
    const version = readVersion.current;
    let attempts = 0;
    setPolling(true);
    const read = async () => {
      pollRef.current = null;
      attempts += 1;
      try {
        const fresh = await api.getPress(id);
        if (version !== readVersion.current) return;
        // Two reads can be in flight at once (the encode's own settle, and this loop), and the slower
        // one must not overwrite the newer: a press only ever moves forward, so the later stamp wins.
        if (fresh) setJob((current) => (current && current.id === fresh.id && current.updatedAt > fresh.updatedAt ? current : fresh));
        if (!fresh || !isWriting(fresh)) {
          setPolling(false);
          return;
        }
      } catch {
        if (version !== readVersion.current) return;
      }
      if (attempts < MAX_POLLS) pollRef.current = window.setTimeout(read, POLL_MS);
      else setPolling(false);
    };
    pollRef.current = window.setTimeout(read, POLL_MS);
  }, [stopPolling]);

  // Coming back re-attaches to the last press, including a reel the server is still rendering.
  useEffect(() => {
    mountedRef.current = true;
    const version = readVersion.current;
    void (async () => {
      try {
        const history = await api.getPresses();
        if (version !== readVersion.current) return;
        setPresses(history);
        setPressesLoaded(true);
        if (history.length === 0 || setupInteracted.current) return;
        const newest = history[0];
        setJob(newest);
        if (pressStyle(newest.styleId)) setStyleId(newest.styleId);
        followed.current = newest.sourceVideoId;
        selectCut(newest.sourceVideoId);
        setVideoId(newest.sourceVideoId);
        if (isWriting(newest)) poll(newest.id);
      } catch {
        if (version === readVersion.current) {
          setPressesLoaded(true);
          setNote({ kind: 'bad', text: 'Previous presses could not be loaded.' });
        }
      }
    })();
    return () => {
      mountedRef.current = false;
      stopPolling();
      abortRef.current?.abort();
    };
  }, [poll, stopPolling]);

  /** Prepare one real edit, prefer the server encoder, and keep the browser path as a fallback. */
  const encodeReel = useCallback(
    async (pressed: PressJob) => {
      stopPolling();
      setPressing(true);
      setRenderMode(null);
      const controller = new AbortController();
      abortRef.current = controller;
      let serverRenderStarted = false;

      const restoreSource = () => {
        followed.current = pressed.sourceVideoId;
        selectCut(pressed.sourceVideoId);
        setVideoId(pressed.sourceVideoId);
      };
      const finishNative = async (final: PressJob, shotCount: number, detectedShotCount: number, burnWords: boolean) => {
        if (controller.signal.aborted) return;
        setEncode(null);
        setJob(final);
        if (final.steps.find((step) => step.id === 'reel')?.state !== 'done') {
          notify.bad(final.error || 'The server could not encode this reel.');
          return;
        }
        try {
          await refresh();
        } catch {
          notify.info('The reel is ready, but the vault list could not refresh. Reopen the Vault to see it.');
        }
        restoreSource();
        setBurnedIn(
          `${shotCount} directed shots · ${detectedShotCount} detected source ${detectedShotCount === 1 ? 'shot' : 'shots'}` +
          ` · rendered on the server${burnWords ? ' · captions and styled titles burned in' : ''}`
        );
        notify.ok(`The reel is in your vault — ${fmtBytes(final.bundle?.bytes || 0)}${burnWords ? ', captions burned in' : ''}.`);
      };

      try {
        // Cues drive the edit even when their burn-in is off: phrase boundaries are real cut points.
        let cues: ReturnType<typeof spanCues> = [];
        let burnNote: string | null = null;
        try {
          const track = await api.getSubtitles(pressed.sourceVideoId, controller.signal);
          cues = track ? spanCues(track.segments, pressed.plan.span.start, pressed.plan.span.end) : [];
          if (cues.length === 0) burnNote = 'This span has no speech to burn in, so the reel has no captions in its frames.';
          else if (!canBurn(cues)) {
            burnNote =
              'Captions were not burned in: this transcript uses a script the burn-in font cannot draw yet. The .srt and .vtt carry the words.';
          }
        } catch {
          if (controller.signal.aborted) return;
          burnNote = 'The transcript could not be read, so the captions were not burned in.';
        }
        const recipe = pressStyle(pressed.styleId);
        if (!recipe) throw new Error('This press uses an edit style that is no longer available.');
        const burnWords = burnRef.current && !generatedOutputIds.has(pressed.sourceVideoId) && cues.length > 0 && canBurn(cues);
        setBurnedIn(null);
        const prepared = await prepareMagicReel({
          plan: pressed.plan,
          style: recipe,
          cues,
          burnCaptions: burnWords,
          brand: readBrandKit(),
          title: pressed.sourceTitle,
          signal: controller.signal,
          onProgress: setEncode,
          onDirector: aiDirectorRef.current || pressed.plan.director
            ? async ({ frames, boundaries, audioPeaks }) => {
                const remember = (next: PressJob) => setJob((current) =>
                  current && current.id === next.id && current.updatedAt > next.updatedAt ? current : next
                );
                const fallbackNote = (message: string) => setNote((current) => current
                  ? { ...current, text: `${current.text} ${message}` }
                  : { kind: 'info', text: message });
                if (pressed.plan.director) {
                  const saved = pressed.plan.director;
                  if (saved.status === 'fallback') fallbackNote(saved.reason || 'The AI director was unavailable; local edit direction is being used.');
                  return saved.plan;
                }
                const deadline = Date.now() + DIRECTOR_RECOVERY_MS;
                const directorController = new AbortController();
                const abortDirector = () => directorController.abort();
                controller.signal.addEventListener('abort', abortDirector, { once: true });
                const directorTimeout = window.setTimeout(abortDirector, DIRECTOR_RECOVERY_MS);
                try {
                  const directed = await api.directPress(pressed.id, {
                    frames,
                    detectedBoundaries: boundaries,
                    audioPeaks,
                    model: copyModel(),
                  }, directorController.signal);
                  if (controller.signal.aborted) return null;
                  remember(directed);
                  const result = directed.plan.director;
                  if (result?.status === 'fallback') fallbackNote(result.reason || 'The AI director was unavailable; local edit direction is being used.');
                  return result?.plan ?? null;
                } catch (err) {
                  if (controller.signal.aborted) return null;
                  const status = (err as Error & { status?: number }).status;
                  if (status !== undefined && status !== 409 && status !== 429 && status < 500) throw err;
                  if (status !== undefined) {
                    fallbackNote(`${err instanceof Error ? err.message : 'The AI director is unavailable.'} Local edit direction will be used.`);
                    return null;
                  }

                  do {
                    let fresh: PressJob | null;
                    try {
                      fresh = await api.getPress(pressed.id, controller.signal);
                    } catch {
                      if (controller.signal.aborted) return null;
                      throw new Error('The AI director response could not be confirmed. Reopen this press before trying another encode.');
                    }
                    if (!fresh) throw new Error('This press could not be read while the AI director was finishing.');
                    remember(fresh);
                    const recovered = fresh.plan.director;
                    if (recovered) {
                      if (recovered.status === 'fallback') fallbackNote(recovered.reason || 'The AI director was unavailable; local edit direction is being used.');
                      return recovered.plan;
                    }
                    const reel = fresh.steps.find((step) => step.id === 'reel');
                    if (fresh.bundle?.clipVideoId || reel?.state === 'running') return null;
                    if (Date.now() >= deadline) break;
                    await new Promise<void>((resolve) => window.setTimeout(resolve, Math.min(POLL_MS, deadline - Date.now())));
                    controller.signal.throwIfAborted();
                  } while (Date.now() < deadline);
                  fallbackNote('The AI director did not answer in time. Local edit direction will be used.');
                  return null;
                } finally {
                  window.clearTimeout(directorTimeout);
                  controller.signal.removeEventListener('abort', abortDirector);
                }
              }
            : undefined,
        });
        controller.signal.throwIfAborted();
        if (prepared.analysisNote) {
          setNote((current) => current
            ? { ...current, text: `${current.text} ${prepared.analysisNote}` }
            : { kind: 'info', text: prepared.analysisNote! });
        }

        let native: Awaited<ReturnType<typeof api.renderPress>> | null = null;
        setRenderMode('server');
        setEncode({ stage: 'preparing', fraction: 0.05, message: 'Handing the directed edit to the server…' });
        try {
          native = await api.renderPress(pressed.id, {
            project: prepared.project,
            detectedBoundaries: prepared.analysis.boundaries,
          });
        } catch (err) {
          if (controller.signal.aborted) return;
          const status = (err as Error & { status?: number }).status;
          let fresh: PressJob | null = null;
          try {
            fresh = await api.getPress(pressed.id, controller.signal);
          } catch {
            if (status === undefined) {
              serverRenderStarted = true;
              throw new Error('The server render could not be confirmed. Reopen this press before trying another encode.');
            }
          }
          const reelState = fresh?.steps.find((step) => step.id === 'reel')?.state;
          if (status === undefined && reelState !== 'failed') {
            serverRenderStarted = true;
            throw new Error('The server render could not be confirmed. Reopen this press before trying another encode.');
          }
          if (fresh && (reelState === 'running' || reelState === 'done')) {
            serverRenderStarted = true;
            setJob(fresh);
            const final = reelState === 'running'
              ? await waitForServerReel(pressed.id, controller.signal, (next) => {
                  setJob(next);
                  const detail = next.steps.find((step) => step.id === 'reel')?.detail || 'Rendering on the server…';
                  const percent = detail.match(/(\d{1,3})%/);
                  setEncode({ stage: 'encoding', fraction: percent ? Number(percent[1]) / 100 : null, message: detail });
                })
              : fresh;
            await finishNative(final, prepared.shotCount, prepared.detectedShotCount, burnWords);
            return;
          }
          const message = err instanceof Error ? err.message : 'The server encoder is unavailable.';
          setNote({ kind: 'info', text: `${message} Rendering in this tab instead.` });
        }

        if (native) {
          serverRenderStarted = true;
          setJob(native.job);
          const final = await waitForServerReel(pressed.id, controller.signal, (next) => {
            setJob(next);
            const detail = next.steps.find((step) => step.id === 'reel')?.detail || 'Rendering on the server…';
            const percent = detail.match(/(\d{1,3})%/);
            setEncode({ stage: 'encoding', fraction: percent ? Number(percent[1]) / 100 : null, message: detail });
          });
          await finishNative(final, native.shotCount, native.detectedShotCount, burnWords);
          return;
        }

        setRenderMode('browser');
        poll(pressed.id);
        const blocked = await checkCut(cutRequestFor(pressed));
        if (controller.signal.aborted) return;
        if (blocked) {
          setNote({ kind: 'bad', text: blocked.message });
          setJob(await api.settlePressReel(pressed.id, { error: blocked.message }));
          notify.bad(blocked.message);
          return;
        }
        const { blob, captionsBurned, shotCount, detectedShotCount } = await renderPreparedMagicReel(prepared, {
          signal: controller.signal,
          onProgress: setEncode,
        });
        controller.signal.throwIfAborted();
        setEncode(null);
        setReelPct(0);
        if (captionsBurned) setBurnedIn('Captions and styled titles are burned into this video.');
        else if (burnNote) notify.info(burnNote);
        setBurnedIn((current) =>
          `${shotCount} directed shots · ${detectedShotCount} detected source ${detectedShotCount === 1 ? 'shot' : 'shots'}${current ? ` · ${current}` : ''}`
        );
        const clip = await uploadVideo(
          new File([blob], 'kontentos_press.mp4', { type: 'video/mp4' }),
          setReelPct,
          { transcribe: false }
        );
        if (!clip) {
          if (controller.signal.aborted) return;
          const message = 'The reel was cut, but the upload did not land. Nothing was filed against your vault.';
          setNote({ kind: 'bad', text: message });
          setJob(await api.settlePressReel(pressed.id, { error: message }));
          notify.bad(message);
          return;
        }
        const settled = await api.settlePressReel(pressed.id, { clipVideoId: clip.id });
        if (controller.signal.aborted) return;
        setReelPct(null);
        setJob(settled);
        if (settled.steps.find((step) => step.id === 'reel')?.state === 'done') {
          restoreSource();
          notify.ok(`The reel is in your vault — ${fmtBytes(clip.file_size)}${captionsBurned ? ', captions burned in' : ''}.`);
        } else {
          notify.bad(settled.error || 'The reel could not be filed against this press.');
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : 'The reel could not be encoded.';
        setNote({ kind: 'bad', text: serverRenderStarted
          ? `${message} The server may still be finishing; reopen this press to read its result.`
          : message });
        notify.bad(message);
        if (!serverRenderStarted) {
          try {
            setJob(await api.settlePressReel(pressed.id, { error: message }));
          } catch {
            // A waiting reel is still retryable when the failure itself could not be filed.
          }
        }
      } finally {
        if (!controller.signal.aborted) {
          setPressing(false);
          setRenderMode(null);
          setEncode(null);
          setReelPct(null);
          abortRef.current = null;
          poll(pressed.id);
        }
      }
    },
    [generatedOutputIds, poll, stopPolling, refresh, uploadVideo]
  );

  // Stacked layouts (phones, narrow windows) put the results a long scroll below the button, so a
  // press the creator just started brings its own results into view once the reel lands. The
  // two-column layout already shows them beside the setup, so it is left where it is.
  const reelLanded = job?.steps.find((step) => step.id === 'reel')?.state === 'done';
  useEffect(() => {
    if (!reelLanded || !awaitingResults.current) return;
    awaitingResults.current = false;
    if (window.matchMedia('(min-width: 1280px)').matches) return;
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [reelLanded]);

  async function pressIt() {
    if (!video || pressing || (generatedSourceJob && burnCaptions)) return;
    setupInteracted.current = true;
    setChangeSetup(false);
    awaitingResults.current = true;
    stopPolling();
    setNote(null);
    setPressing(true);
    try {
      // The style owns the register; only the voice brief and the chosen engine come from the room.
      const started = await api.startPress({
        videoId: video.id,
        style: style.id,
        context: copyVoice(),
        model: copyModel(),
      });
      if (!mountedRef.current) return;
      setJob(started);
      if (started.plan.shortened) {
        setNote({
          kind: 'info',
          text: `“${started.sourceTitle}” ends before the ${style.label.toLowerCase()} span does, so the reel runs to the last frame of the take.`,
        });
      }
      await encodeReel(started);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The press would not start.';
      setNote({ kind: 'bad', text: message });
      notify.bad(message);
      setPressing(false);
    }
  }

  async function handleIntake(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || pressing) return;
    setupInteracted.current = true;
    stopPolling();
    setNote(null);
    setIntakePct(10);
    try {
      const uploaded = await uploadVideo(file, setIntakePct);
      if (uploaded) {
        followed.current = uploaded.id;
        selectCut(uploaded.id);
        setVideoId(uploaded.id);
        setJob(null);
        notify.ok('Taken in. The transcript is being read now — the press needs it to find a moment.');
      }
    } catch (err) {
      notify.bad(err instanceof Error ? err.message : 'That upload did not go through.');
    } finally {
      setIntakePct(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  const bundle = job?.bundle ?? null;
  const deck = bundle?.deck ?? null;
  const reelUrl = bundle?.clipVideoId ? bundle.fileUrl : '';
  const reelMedia = useMediaSource(reelUrl || undefined, true);
  const knownTranscript = video ? transcripts[video.id] : undefined;
  const transcriptState = knownTranscript ?? (cueCheck?.videoId === videoId ? cueCheck.state : 'checking');
  const reelStep = job?.steps.find((step) => step.id === 'reel') ?? null;
  // The folded line must tell the truth about what "Press another" will do, so the full setup stays
  // open whenever the chosen take or style is not the one the shown press was made from.
  const showSetup =
    !job ||
    job.status === 'failed' ||
    changeSetup ||
    !video ||
    job.sourceVideoId !== video.id ||
    job.styleId !== style.id;
  const canPress = Boolean(video) && !pressing && intakePct === null && !savingScript && transcriptState === 'ready' && !(generatedSourceJob && burnCaptions);

  useEffect(() => {
    if (!videoId || knownTranscript) return;
    let cancelled = false;
    setCueCheck(null);
    void api.getSubtitles(videoId, AbortSignal.timeout(15_000)).then((track) => {
      if (!cancelled) setCueCheck({ videoId, state: track && track.segments.length >= 2 ? 'ready' : 'none' });
    }).catch(() => {
      if (!cancelled) setCueCheck({ videoId, state: 'error' });
    });
    return () => { cancelled = true; };
  }, [videoId, knownTranscript, cueRead]);

  useEffect(() => setScriptText(''), [videoId]);

  /**
   * One file with everything the press made: the reel, both caption files, the post copy and the
   * carousel. Each piece is read from where it actually lives (the vault, the press record, the
   * rendered deck) and anything that could not be read is named in the message rather than quietly
   * left out of a zip that looks complete.
   */
  async function downloadBundle() {
    if (!job || !bundle || bundling) return;
    setBundling(true);
    const base = fileBase(bundle.title || job.sourceTitle);
    const files: ZipEntry[] = [];
    const left: string[] = [];
    const encoder = new TextEncoder();
    const addText = (name: string, content: string) => files.push({ name, data: encoder.encode(content) });

    try {
      if (bundle.clipVideoId && reelUrl) {
        try {
          const res = await fetch(reelUrl);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          files.push({ name: `${base}.mp4`, data: new Uint8Array(await res.arrayBuffer()) });
        } catch {
          left.push('the reel');
        }
      } else {
        left.push('the reel');
      }

      if (bundle.srt.trim()) addText(`${base}.srt`, bundle.srt);
      else left.push('the .srt');
      if (bundle.vtt.trim()) addText(`${base}.vtt`, bundle.vtt);
      else left.push('the .vtt');

      const copy = postCopyText(bundle);
      if (copy) addText('post-copy.txt', copy);
      else left.push('the post copy');

      if (bundle.deck) {
        addText('carousel.txt', carouselText(bundle.deck));
        try {
          const render = deckPdfRef.current;
          if (!render) throw new Error('The carousel is still preparing.');
          files.push({ name: `${base}-carousel.pdf`, data: new Uint8Array(await (await render()).arrayBuffer()) });
        } catch (err) {
          left.push(`the carousel PDF (${err instanceof Error ? err.message : 'it could not be drawn'})`);
        }
      } else {
        left.push('the carousel');
      }

      if (files.length === 0) {
        notify.bad('Nothing from this press could be read, so there is no bundle to save.');
        return;
      }
      saveBlob(makeZip(files), `${base}-press.zip`);
      if (left.length) notify.bad(`Bundle saved without ${left.join(', ')}.`);
      else notify.ok(`Bundle saved: ${files.length} files.`);
    } catch (err) {
      notify.bad(err instanceof Error ? err.message : 'The bundle could not be built.');
    } finally {
      setBundling(false);
    }
  }

  async function trySample() {
    if (sampling || pressing || intakePct !== null) return;
    setupInteracted.current = true;
    stopPolling();
    setNote(null);
    setSampling(true);
    setIntakePct(10);
    try {
      const res = await fetch(SAMPLE_CLIP_URL);
      if (!res.ok) throw new Error('The sample footage could not be loaded.');
      const file = new File([await res.blob()], 'Sample take - film once, publish everywhere.mp4', { type: 'video/mp4' });
      const uploaded = await uploadVideo(file, setIntakePct, { transcribe: false });
      if (!uploaded) throw new Error('The sample could not be taken in.');
      const saved = await saveScript(uploaded.id, SAMPLE_SCRIPT);
      if (!saved) throw new Error('The sample script could not be saved.');
      followed.current = uploaded.id;
      selectCut(uploaded.id);
      setVideoId(uploaded.id);
      setJob(null);
      autoPress.current = uploaded.id;
      notify.ok('Sample ready: pressing it now.');
    } catch (err) {
      notify.bad(err instanceof Error ? err.message : 'The sample could not be set up.');
    } finally {
      setSampling(false);
      setIntakePct(null);
    }
  }

  // The walkthrough's last step asks for the sample. This screen loads lazily, so the request waits
  // in session storage until it mounts, and is also announced for when it is already open.
  const trySampleRef = useRef<() => void>(() => {});
  trySampleRef.current = () => void trySample();
  useEffect(() => {
    const run = () => {
      try {
        if (sessionStorage.getItem(TOUR_SAMPLE_KEY) !== '1') return;
        sessionStorage.removeItem(TOUR_SAMPLE_KEY);
      } catch {
        return;
      }
      trySampleRef.current();
    };
    run();
    window.addEventListener('kt:try-sample', run);
    return () => window.removeEventListener('kt:try-sample', run);
  }, []);

  useEffect(() => {
    if (autoPress.current && video?.id === autoPress.current && canPress) {
      autoPress.current = null;
      void pressIt();
    }
    // pressIt reads the latest state each render; only the readiness of this one take matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id, canPress]);

  async function saveScriptNow() {
    if (!video || !scriptText.trim()) return;
    setSavingScript(true);
    const saved = await saveScript(video.id, scriptText);
    setSavingScript(false);
    if (saved) notify.ok('Script saved. Its caption timings are approximate.');
    else notify.bad('The script could not be saved. Try again.');
  }

  return (
    <PageShell>
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleIntake}
        accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
        className="hidden"
      />

      <PageHeader
        eyebrow="In · Export"
        icon="print"
        title="One click out: the reel, the cards and the caption files"
        description="Pick a take and an edit style. The press finds the span, directs real shot changes, renders the reel and writes the copy, deck and caption files — one button instead of four screens."
        actions={
          <>
            {job && job.status === 'running' && (
              <StatusPill tone="tertiary" pulse>
                {pressing
                  ? renderMode === 'server'
                    ? 'Rendering on the server…'
                    : renderMode === 'browser'
                      ? 'Encoding in this tab…'
                      : 'Directing the reel…'
                  : reelStep?.state === 'running'
                    ? 'Rendering on the server…'
                    : reelStep?.state === 'waiting'
                      ? 'Reel ready to render'
                      : polling
                        ? 'The engine is still writing…'
                        : 'Reel waiting to render'}
              </StatusPill>
            )}
            {job && job.status === 'complete' && (
              <StatusPill tone={job.steps.some((step) => step.state === 'failed') ? 'warning' : 'success'}>
                {job.steps.some((step) => step.state === 'failed') ? 'Reel ready · bundle incomplete' : 'Pressed'}
              </StatusPill>
            )}
            {job && job.status === 'failed' && <StatusPill tone="danger">Press failed</StatusPill>}
            <Badge tone="neutral">{copyModelLabel()}</Badge>
          </>
        }
        className="mb-6"
      />

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_400px] gap-6">
        <div className="space-y-5 min-w-0">
          {showSetup ? (
            <>
              {/* Step 1 — the take */}
              <Card data-tour="press-take" className="p-5">
                <div className="flex items-center justify-between mb-3 gap-3">
                  <StepLabel n={1} title="Pick the take" />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="upload"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={intakePct !== null || pressing}
                  >
                    {intakePct !== null ? (sampling ? 'Setting up the sample…' : `Uploading ${intakePct}%…`) : '+ Ingest clip'}
                  </Button>
                </div>

                {sources.length === 0 ? (
                  <EmptyState
                    compact
                    icon="smart_display"
                    title="Nothing on the bench to press"
                    body="The press cuts from a take that is already uploaded and already transcribed. Bring one in and the button becomes live."
                    action={
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button size="sm" icon="upload" onClick={() => fileInputRef.current?.click()} disabled={sampling}>
                          Ingest a clip
                        </Button>
                        <Button size="sm" variant="secondary" icon="auto_awesome" onClick={() => void trySample()} disabled={sampling}>
                          {sampling ? 'Setting up the sample…' : 'Try with a sample clip'}
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <>
                    <Select
                      value={videoId}
                      onValueChange={(next) => {
                        setupInteracted.current = true;
                        setVideoId(next);
                      }}
                      disabled={pressing || savingScript || intakePct !== null}
                    >
                      <SelectTrigger aria-label="Take to press">
                        <span className="truncate">
                          {video ? `${video.title}${generatedSourceJob ? ' · Edited reel' : ''} · ${pressTimecode(video.duration || 0)}` : 'Choose a take'}
                        </span>
                      </SelectTrigger>
                      <SelectContent>
                        {sources.map((v) => (
                          <SelectItem key={v.id} value={v.id}>
                            {v.title}{generatedOutputIds.has(v.id) ? ' · Edited reel' : ''} · {pressTimecode(v.duration || 0)}
                            {v.file_size ? ` · ${fmtBytes(v.file_size)}` : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                      {transcriptState === 'checking' && <span>Checking saved cues…</span>}
                      {transcriptState === 'error' && (
                        <>
                          <span className="text-danger-ink">Saved cues could not be checked.</span>
                          <Button size="sm" variant="ghost" onClick={() => setCueRead((value) => value + 1)}>Retry cue check</Button>
                        </>
                      )}
                      {transcriptState === 'working' && <span>Reading its audio — the press needs the cues.</span>}
                      {transcriptState === 'none' && (
                        <span className="text-danger-ink">No speech transcript came back. Paste the spoken words below to continue here.</span>
                      )}
                      {transcriptState === 'ready' && <span>Cues on file.</span>}
                      {video && video.file_size && video.file_size > 400 * 1024 * 1024 && (
                        <span>
                          {fmtBytes(video.file_size)} uses the server encoder; the browser fallback cannot hold a take this large.
                        </span>
                      )}
                    </div>
                    {generatedSourceJob && (
                      <p className="mt-3 rounded-btn border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] leading-relaxed text-ink-muted">
                        This is an edited reel from a previous Press. You can re-edit it, but turn off caption burn below so new text is not laid over text already in the frames.
                      </p>
                    )}
                    {transcriptState === 'none' && (
                      <div className="mt-3 space-y-2">
                        <label htmlFor="press-script" className="block text-[12px] text-ink-muted">
                          Spoken script — timing will be approximate; review the captions before posting.
                        </label>
                        <textarea
                          id="press-script"
                          value={scriptText}
                          onChange={(event) => setScriptText(event.target.value)}
                          disabled={savingScript}
                          rows={4}
                          className="kt-focus w-full rounded-btn border border-line bg-surface-2 p-3 text-[13px] text-ink"
                        />
                        <Button size="sm" variant="secondary" disabled={savingScript || scriptText.trim().length < 3} onClick={() => void saveScriptNow()}>
                          {savingScript ? 'Saving script…' : 'Use this script'}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </Card>

              {/* Step 2 — the style */}
              <Card data-tour="press-style" className="p-5">
                <StepLabel n={2} title="Pick the style" />
                <p className="mb-3 text-[12.5px] text-ink-muted">
                  Each style changes the edit itself: shot pace, detected scene cuts, reframing, transitions, caption treatment,
                  grade and bookends — as well as the span, deck size and copy register.
                </p>
                <ToggleGroup
                  variant="none"
                  value={styleId}
                  onValueChange={(next) => {
                    if (!next) return;
                    setupInteracted.current = true;
                    setStyleId(next);
                  }}
                  aria-label="Press style"
                  disabled={pressing}
                  className="flex-col items-stretch gap-2"
                >
                  {PRESS_STYLES.map((option) => (
                    <ToggleGroupItem
                      key={option.id}
                      value={option.id}
                      variant="none"
                      className="flex h-auto w-full items-start gap-3 whitespace-normal rounded-card border border-line bg-surface-2/50 p-3 text-left data-[state=on]:border-primary data-[state=on]:bg-primary-soft"
                    >
                      <Icon name={option.icon} size={18} className="mt-0.5 shrink-0 text-ink-muted" />
                      <span className="min-w-0">
                        <span className="block text-[13.5px] font-semibold text-ink">{option.label}</span>
                        <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-muted">{option.note}</span>
                        <span className="mt-1.5 block font-mono text-[11px] text-ink-dim">
                          {option.minSeconds}–{option.maxSeconds}s span · {option.slides} cards · {option.tone}
                        </span>
                      </span>
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Card>
            </>
          ) : (
            <Card data-tour="press-take" className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-dim">Setup</p>
                  <p className="mt-1 truncate text-[13.5px] font-semibold text-ink">{video?.title}</p>
                  <p className="mt-0.5 text-[12px] text-ink-muted">
                    {style.label} · {style.minSeconds}–{style.maxSeconds}s · {style.slides} cards
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pressing}
                  onClick={() => {
                    setupInteracted.current = true;
                    setChangeSetup(true);
                  }}
                >
                  Change
                </Button>
              </div>
            </Card>
          )}

          {/* Step 3 — the one button */}
          <Card data-tour="press-go" className="p-5">
            <StepLabel n={3} title="Press it" />
            <label className="mb-3 flex cursor-pointer items-start gap-3" htmlFor="press-ai-director">
              <Switch
                id="press-ai-director"
                checked={aiDirector}
                onCheckedChange={(on) => {
                  setAiDirector(on);
                  aiDirectorRef.current = on;
                }}
                disabled={pressing}
              />
              <span className="min-w-0 text-[12.5px] text-ink">
                <span className="font-semibold">Let AI direct the edit</span>
                <span className="block text-[11.5px] text-ink-muted">
                  Uses the take’s real words, sampled frames, detected cuts and measured sound peaks to choose shot rhythm, punches, freezes, caption groups and accents. If it cannot answer, the press says so and uses local direction.
                </span>
              </span>
            </label>
            <label className="mb-3 flex cursor-pointer items-start gap-3" htmlFor="press-burn-captions">
              <Switch
                id="press-burn-captions"
                checked={burnCaptions}
                onCheckedChange={(on) => {
                  setBurnCaptions(on);
                  burnRef.current = on;
                }}
                disabled={pressing}
              />
              <span className="min-w-0 text-[12.5px] text-ink">
                <span className="font-semibold">Burn captions and styled titles into the reel</span>
                <span className="block text-[11.5px] text-ink-muted">
                  {generatedSourceJob
                    ? 'This take is already an edited reel. Turn this off to re-edit without stacking another caption layer.'
                    : 'Word highlights and title cards appear in the frames. Works for Latin-script speech; the .srt and .vtt are always included.'}
                </span>
              </span>
            </label>
            {generatedSourceJob && burnCaptions && (
              <p className="mb-3 rounded-btn border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] text-ink-muted">
                Turn off caption burn to re-edit this reel.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                icon={pressing ? 'progress_activity' : 'print'}
                iconSpin={pressing}
                onClick={() => void pressIt()}
                disabled={!canPress}
              >
                {pressing ? 'Pressing…' : job ? 'Press another' : 'Press it'}
              </Button>
              <span className="text-[12px] text-ink-muted">
                {video
                  ? `Directs ${style.minSeconds}–${style.maxSeconds}s of “${video.title}” into a 9:16 edit, then ${style.slides} cards and two caption files.`
                  : 'Choose a take first.'}
              </span>
            </div>

            {note && (
              <p
                className={`mt-3 rounded-btn border px-3 py-2 text-[12.5px] ${
                  note.kind === 'bad'
                    ? 'border-danger/30 bg-danger/10 text-danger-ink'
                    : 'border-line bg-surface-2 text-ink-muted'
                }`}
              >
                {note.text}
              </p>
            )}

            {job && (
              <ul className="mt-4 space-y-2" aria-label="What this press did">
                {job.steps.map((step) => (
                  <li key={step.id} className="flex items-start gap-2.5">
                    <span
                      className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                        step.state === 'done'
                          ? 'border-success/40 bg-success/12 text-success-ink'
                          : step.state === 'failed'
                            ? 'border-danger/40 bg-danger/10 text-danger-ink'
                            : step.state === 'running'
                              ? 'border-tertiary/40 bg-tertiary-soft text-danger-ink'
                              : 'border-line bg-surface-2 text-ink-dim'
                      }`}
                    >
                      <Icon
                        name={step.state === 'done' ? 'check' : step.state === 'failed' ? 'close' : STEP_ICONS[step.id]}
                        size={13}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-[12.5px] font-semibold text-ink">{step.label}</span>
                        <span className="text-[11.5px] text-ink-muted">{step.detail}</span>
                      </span>
                      {step.id === 'reel' && encode && (
                        <span className="mt-1.5 block max-w-[420px]">
                          <Progress
                            value={encode.fraction === null ? 0 : Math.round(encode.fraction * 100)}
                            live
                            label={renderMode === 'server' ? 'Server encode' : renderMode === 'browser' ? 'Browser encode' : 'Directing the edit'}
                          />
                          <span className="mt-1 block text-[11px] text-ink-dim">{encode.message}</span>
                        </span>
                      )}
                      {step.id === 'reel' && reelPct !== null && (
                        <span className="mt-1.5 block max-w-[420px]">
                          <Progress value={reelPct} live label="Uploading the reel" />
                          <span className="mt-1 block text-[11px] text-ink-dim">Uploading the reel — {reelPct}%</span>
                        </span>
                      )}
                      {step.id === 'reel' &&
                        !pressing &&
                        !bundle?.clipVideoId &&
                        (step.state === 'waiting' || step.state === 'failed') && (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon="refresh"
                            className="mt-2"
                            onClick={() => {
                              setNote(null);
                              void encodeReel(job);
                            }}
                          >
                            {step.state === 'failed' ? 'Try the encode again' : 'Render the reel'}
                          </Button>
                        )}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {job && (
              <div className="mt-4 border-t border-line pt-3 text-[12px] leading-relaxed text-ink-muted">
                <p>
                  Directing {Math.max(0, job.plan.span.end - job.plan.span.start).toFixed(1)}s of footage for {job.plan.targetAspect}
                  {pressStyle(job.styleId)?.label ? ` with the ${pressStyle(job.styleId)?.label} edit` : ''}.
                </p>
                <p className="mt-1 text-[11px] text-ink-dim">{pressDirectorByline(job.plan.director)}.</p>
                {job.plan.director?.plan?.rationale && (
                  <p className="mt-1 text-[11.5px] text-ink-muted">{job.plan.director.plan.rationale}</p>
                )}
              </div>
            )}
          </Card>
        </div>

        {/* Results */}
        <div ref={resultsRef} className="scroll-mt-24 space-y-5">
          {!job && (
            <Card data-tour="press-results" className="p-5">
              <EmptyState
                compact
                icon="print"
                title="Nothing pressed yet"
                body="The four panels the press fills appear here: the reel, its caption files, the carousel and the post copy."
              />
            </Card>
          )}

          {job && reelStep?.state === 'done' && bundle && (
            <Card data-tour="press-results" className="p-4">
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">Everything, together</h3>
              <p className="mb-3 text-[12px] text-ink-muted">
                The reel, the .srt and .vtt, the post copy and the carousel PDF in one zip.
              </p>
              <Button
                size="sm"
                icon={bundling ? 'progress_activity' : 'download'}
                iconSpin={bundling}
                disabled={bundling || isWriting(job)}
                onClick={() => void downloadBundle()}
              >
                {bundling ? 'Building the bundle…' : isWriting(job) ? 'Waiting for the writing to finish…' : 'Download the bundle'}
              </Button>
            </Card>
          )}

          {job && reelStep?.state === 'done' && bundle && (
            <Card className="p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ink">Reel</h3>
                <Badge tone="primary">9:16</Badge>
              </div>
              {reelMedia.offline ? (
                <OfflinePlate />
              ) : (
                <video
                  src={reelUrl}
                  controls
                  playsInline
                  onError={reelMedia.onError}
                  onLoadedData={reelMedia.onLoadedData}
                  className="mx-auto aspect-[9/16] h-[min(440px,62vh)] max-w-full rounded-card bg-black object-contain"
                />
              )}
              <p className="mt-2 text-[12px] text-ink-muted">
                {bundle.title || `${job.sourceTitle} · ${style.label}`} · {pressTimecode(bundle.duration)} ·{' '}
                {fmtBytes(bundle.bytes)}
              </p>
              <p className="mt-1 text-[11px] text-ink-dim">
                Directed from your take and filed in your vault. Span {pressTimecode(bundle.span.start)}–
                {pressTimecode(bundle.span.end)} of “{job.sourceTitle}”.
              </p>
              {burnedIn && <p className="mt-2 text-[11.5px] text-ink-muted">{burnedIn}</p>}
              <a href={reelUrl} download={`${fileBase(bundle.title || job.sourceTitle)}.mp4`} className="kt-focus mt-3 inline-block rounded-btn border border-line px-3 py-2 text-[12px] font-semibold text-ink">
                Download reel
              </a>
            </Card>
          )}

          {job && (!reelStep || reelStep.state === 'waiting' || reelStep.state === 'running') && (
            <Card className="p-4">
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">Reel</h3>
              {pressing ? (
                <>
                  <p className="text-[12.5px] font-semibold text-ink">
                    {renderMode === 'server'
                      ? 'The server is encoding your directed edit.'
                      : renderMode === 'browser'
                        ? 'Rendering your directed edit in this tab.'
                        : 'Scanning the take and directing real shot changes.'}
                  </p>
                  <p className="mt-1 text-[12px] text-ink-muted">
                    {renderMode === 'browser'
                      ? 'Keep this tab open and in front while the browser encoder finishes. '
                      : renderMode === 'server'
                        ? 'You can leave this tab; reopen the press to read the result when it lands. '
                        : 'The edit stays on the take’s own timeline. '}
                    {bundle && (bundle.srt || deck)
                      ? 'The captions and carousel are already done below.'
                      : 'The captions and carousel are being written at the same time.'}
                  </p>
                  {encode && (
                    <div className="mt-3">
                      <Progress
                        value={encode.fraction === null ? 0 : Math.round(encode.fraction * 100)}
                        live
                        label="Making the video"
                      />
                      <span className="mt-1 block text-[11px] text-ink-dim">{encode.message}</span>
                    </div>
                  )}
                </>
              ) : reelStep?.state === 'running' ? (
                <>
                  <p className="text-[12.5px] font-semibold text-ink">The server is still rendering this reel.</p>
                  <p className="mt-1 text-[12px] text-ink-muted">
                    You can leave this tab and come back. This press reattaches to the server’s progress and result.
                  </p>
                </>
              ) : (
                <p className="text-[12px] text-ink-muted">
                  The span and edit style are saved. Use “Render the reel” beside the step above; the server encodes it,
                  with the browser used only if native rendering cannot start.
                </p>
              )}
            </Card>
          )}

          {job && bundle && (bundle.srt || bundle.vtt) && (
            <Card className="p-4">
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">Caption files</h3>
              <p className="mb-3 text-[12px] text-ink-muted">
                Timed to the reel itself, not to the middle of the take — {job.steps.find((s) => s.id === 'captions')?.detail}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon="download"
                  disabled={!bundle.srt.trim()}
                  onClick={() => saveTextFile(bundle.srt, `${fileBase(bundle.title || job.sourceTitle)}.srt`, 'text/plain')}
                >
                  .srt
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon="download"
                  disabled={!bundle.vtt.trim()}
                  onClick={() => saveTextFile(bundle.vtt, `${fileBase(bundle.title || job.sourceTitle)}.vtt`, 'text/vtt')}
                >
                  .vtt
                </Button>
              </div>
            </Card>
          )}

          {job && (
            <Card className="p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ink">Carousel deck</h3>
                {deck && <Badge tone="secondary">{deck.slides.length} cards</Badge>}
              </div>
              {deck ? (
                <>
                  <PressDeck
                    deck={deck}
                    title={bundle?.title || job.sourceTitle}
                    exportPdfRef={deckPdfRef}
                    onSaveSlides={async (slides) => {
                      setJob(await api.savePressDeck(job.id, slides));
                    }}
                  />
                  <p className="mt-2 text-[11px] text-ink-dim">{deckByline(deck)}</p>
                </>
              ) : (
                <p className="text-[12px] text-ink-muted">
                  {job.steps.find((s) => s.id === 'deck')?.detail || 'The deck has not been written yet.'}
                </p>
              )}
              {deck?.socialCaption && (
                <div className="mt-3 border-t border-line pt-3">
                  <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-ink-muted">
                    {deck.socialCaption}
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="content_copy"
                    className="mt-2"
                    onClick={() => void copyField(deck.socialCaption, 'Deck caption')}
                  >
                    Copy deck caption
                  </Button>
                </div>
              )}
            </Card>
          )}

          {job && bundle && (bundle.caption || bundle.hook) && (
            <Card className="p-4">
              <h3 className="mb-2 text-[13px] font-semibold text-ink">Post copy</h3>
              {bundle.hook && (
                <p className="rounded-btn bg-primary-soft px-3 py-2 text-[12.5px] font-semibold text-primary">
                  {bundle.hook}
                </p>
              )}
              {bundle.caption && (
                <p className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-muted">{bundle.caption}</p>
              )}
              <p className="mt-2 text-[11px] text-ink-dim">
                {bundle.engineSource === 'engine'
                  ? `Written by ${bundle.engineModel}`
                  : 'Built from the transcript — no engine answered.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon="content_copy"
                  disabled={!bundle.caption}
                  onClick={() => void copyField(bundle.caption || bundle.hook, 'Caption')}
                >
                  Copy caption
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon="video_library"
                  disabled={!bundle.clipVideoId}
                  onClick={() => {
                    if (bundle.clipVideoId) selectCut(bundle.clipVideoId);
                    navigate('content-library');
                  }}
                >
                  Open in Vault
                </Button>
              </div>
            </Card>
          )}

          {job && job.status === 'failed' && (
            <Card className="p-4 border-danger/30">
              <h3 className="mb-1.5 text-[13px] font-semibold text-danger-ink">This press stopped</h3>
              <p className="text-[12px] leading-relaxed text-ink-muted">
                {job.error || reelStep?.detail || 'The reel could not be encoded.'}
              </p>
              <p className="mt-2 text-[11.5px] text-ink-dim">
                Whatever the engines finished is still above, and the reel step can be retried from this tab.
              </p>
            </Card>
          )}

          {job && isWriting(job) && !polling && !pressing && (
            <Card className="p-4">
              <p className="mb-2 text-[12px] text-ink-muted">The writing steps have not all answered yet, and this tab stopped reading them.</p>
              <Button size="sm" variant="secondary" icon="refresh" onClick={() => poll(job.id)}>
                Read the press again
              </Button>
            </Card>
          )}
        </div>
      </div>
    </PageShell>
  );
}

function StepLabel({ n, title }: { n: number; title: string }) {
  return (
    <div className="flex items-center gap-2 mb-2">
      <span className="grid place-items-center w-6 h-6 rounded-full bg-ink text-app text-[12px] font-bold tabular-nums shrink-0">
        {n}
      </span>
      <h2 className="font-semibold text-ink text-[15px]">{title}</h2>
    </div>
  );
}
