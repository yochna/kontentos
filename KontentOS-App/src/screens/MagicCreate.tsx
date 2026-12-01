import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PromptComposer from './PromptComposer';
import { lookForPrompt } from '@/lib/promptBuilder';
import type React from 'react';
import { Icon } from '@/lib/icons';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import { navigate, useNavPayload } from '@/lib/nav';
import { TOUR_SAMPLE_KEY } from '@/lib/tour';
import { selectCut } from '@/lib/bench';
import { readBrandKit } from '@/lib/brandKit';
import { notify } from '@/components/ui/toast';
import PressDeck from '@/components/PressDeck';
import { makeZip, type ZipEntry } from '@/lib/zip';
import { VIDEO_ACCEPT, uploadFileError } from '@/lib/uploadFile';
import { PRESS_STYLES, pressTimecode, type PressJob, type PressStyleId } from '@/lib/press';
import type { Video } from '@/lib/types';
import './magic.css';

/**
 * Magic Click — the product in one screen.
 *
 * Drop a clip, pick a look, press once. The server finds the strongest moment, cuts the dead air,
 * frames it vertical, burns word-by-word captions, lays music under it and writes the hook, the
 * carousel and the post copy. The creator lands on a finished bundle with a Publish button.
 */

const SAMPLE_CLIP_URL = '/broll/tech_system.mp4';
const SAMPLE_SCRIPT =
  'Most creators film one clip and post it once. That is the mistake. One clip can feed a reel, a carousel and your captions. ' +
  'Here is the trick. Upload the take, pick a style and press one button. ' +
  'In a minute you get a vertical reel, four swipeable cards and caption files. ' +
  'No timeline, no switching tools, no starting from a blank page. Film once. Publish everywhere.';

const POLL_MS = 1500;

interface LookCard {
  id: PressStyleId;
  name: string;
  vibe: string;
  bullets: string[];
  preview: 'bold' | 'box' | 'clean' | 'editorial' | 'minimal' | 'product';
}

const LOOKS: LookCard[] = [
  { id: 'hook', name: 'Viral Hook', vibe: 'Talking head that stops the scroll', bullets: ['Jump cuts, dead air out', 'Punch-in zooms', 'Bold word-pop captions'], preview: 'bold' },
  { id: 'montage', name: 'High Energy', vibe: 'Fast, punchy, beat-driven', bullets: ['Flash cuts + whooshes', 'Highlight-box captions', 'Upbeat music bed'], preview: 'box' },
  { id: 'explainer', name: 'Clean Explainer', vibe: 'Teach something, clearly', bullets: ['Tight phrase cuts', 'Clean sentence captions', 'Soft lo-fi bed'], preview: 'clean' },
  { id: 'story', name: 'Cinematic Story', vibe: 'Moody, premium, aesthetic', bullets: ['Teal-orange grade', 'Serif-accent captions', 'Cinematic score'], preview: 'editorial' },
  { id: 'documentary', name: 'Documentary', vibe: 'Calm, observational', bullets: ['Natural pacing', 'Minimal subtitles', 'Ambient bed'], preview: 'minimal' },
  { id: 'product', name: 'Product Demo', vibe: 'Show it, sell it', bullets: ['Proof-beat zooms', 'Brand-colour highlights', 'Warm grade'], preview: 'product' },
];

type Stage = 'upload' | 'words' | 'moment' | 'reel' | 'writing';
const STAGES: { id: Stage; label: string; icon: string }[] = [
  { id: 'upload', label: 'Uploading your clip', icon: 'cloud_upload' },
  { id: 'words', label: 'Transcribing every word', icon: 'graphic_eq' },
  { id: 'moment', label: 'Planning the edit', icon: 'target' },
  { id: 'reel', label: 'Cutting retakes, framing & captioning', icon: 'movie_edit' },
  { id: 'writing', label: 'Writing hook, carousel & caption', icon: 'edit_note' },
];

type Phase =
  | { kind: 'pick' }
  | { kind: 'working'; stage: Stage; detail: string; pct?: number }
  | { kind: 'script'; video: Video; reason: string }
  | { kind: 'done' }
  | { kind: 'failed'; message: string };

function saveText(text: string, name: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The parts of a finished reel's detail line that say what the edit did. */
const EDIT_FACT = /cut$|^Reframed|added$|^Ends with/;
const factIcon = (part: string) =>
  /^Reframed/.test(part) ? 'crop_portrait' : /sticker/.test(part) ? 'add_reaction' : /callout/.test(part) ? 'pin' : /^Ends with/.test(part) ? 'campaign' : 'content_cut';

/** The reel's opening beat, with its hook title, as a 9:16 cover image. */
async function captureCover(url: string, at = 1.1): Promise<Blob | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    const fail = () => resolve(null);
    const timer = window.setTimeout(fail, 15_000);
    video.onerror = () => { window.clearTimeout(timer); fail(); };
    video.onloadeddata = () => { video.currentTime = Math.min(at, Math.max(0, (video.duration || 2) - 0.1)); };
    video.onseeked = () => {
      window.clearTimeout(timer);
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1080;
      canvas.height = video.videoHeight || 1920;
      const ctx = canvas.getContext('2d');
      if (!ctx) return fail();
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.92);
    };
  });
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'reel';

function splitCaption(caption: string): { body: string; tags: string[] } {
  const tags = Array.from(new Set((caption.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.trim())));
  const body = caption.replace(/(\s*#[\p{L}\p{N}_]+)+\s*$/u, '').trim();
  return { body, tags };
}

export default function MagicCreate() {
  const store = useStore();
  const [videoId, setVideoId] = useState<string>('');
  const [file, setFile] = useState<File | null>(null);
  const [localPreview, setLocalPreview] = useState<string>('');
  const [pickedLook, setLook] = useState<PressStyleId>('hook');
  const [lookChosen, setLookChosen] = useState(false);
  const [showLooks, setShowLooks] = useState(false);
  const [music, setMusic] = useState(true);
  const [length, setLength] = useState<'full' | 'best'>('full');
  const [cleanup, setCleanup] = useState(true);
  const [prompt, setPrompt] = useState('');
  // With a prompt, the look is only a base for what the prompt leaves out: picked from the prompt
  // unless the creator chose one themselves.
  const directing = prompt.trim().length > 0;
  const look: PressStyleId = directing && !lookChosen ? (lookForPrompt(prompt) as PressStyleId) : pickedLook;
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' });
  const [job, setJob] = useState<PressJob | null>(null);
  const [script, setScript] = useState('');
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<number | null>(null);
  const [editing, setEditing] = useState<null | { detail: string; pct?: number; changes: string[] }>(null);
  const editingRef = useRef(false);
  const payload = useNavPayload<{ videoId?: string }>('create');
  useEffect(() => {
    if (payload?.videoId) {
      setFile(null);
      setVideoId(payload.videoId);
    }
  }, [payload]);
  const accent = useMemo(() => {
    const palette = readBrandKit().palette ?? [];
    return palette.map((c) => c.trim()).find((c) => /^#[0-9a-fA-F]{6}$/.test(c));
  }, []);

  const library = useMemo(
    () => {
      const seen = new Set<string>();
      return store.videos
        .filter((v) => v.status === 'ready' && v.media_available !== false && !/·/.test(v.title))
        .filter((v) => (seen.has(v.title) ? false : (seen.add(v.title), true)))
        .slice(0, 4);
    },
    [store.videos]
  );
  const picked = store.videos.find((v) => v.id === videoId) ?? null;

  useEffect(() => () => {
    if (pollRef.current) window.clearTimeout(pollRef.current);
    if (localPreview) URL.revokeObjectURL(localPreview);
  }, [localPreview]);

  // Resume the latest Magic Click when the screen reopens mid-render.
  useEffect(() => {
    let cancelled = false;
    api.getPresses().then((jobs) => {
      if (cancelled || !jobs.length) return;
      const latest = [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (latest.status === 'running' && latest.renderVideoId) {
        setJob(latest);
        setVideoId(latest.sourceVideoId);
        setLook(latest.styleId);
        setPhase({ kind: 'working', stage: 'reel', detail: latest.steps.find((s) => s.id === 'reel')?.detail || '' });
        poll(latest.id);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseFile = (next: File | undefined | null) => {
    if (!next) return;
    const problem = uploadFileError(next);
    if (problem) {
      notify.bad(problem);
      return;
    }
    if (localPreview) URL.revokeObjectURL(localPreview);
    setFile(next);
    setVideoId('');
    setLocalPreview(URL.createObjectURL(next));
  };

  const poll = useCallback((id: string) => {
    if (pollRef.current) window.clearTimeout(pollRef.current);
    const tick = async () => {
      try {
        const current = await api.getPress(id);
        if (!current) throw new Error('This Magic Click disappeared.');
        setJob(current);
        const reel = current.steps.find((s) => s.id === 'reel');
        const writing = current.steps.filter((s) => s.id !== 'reel');
        if (editingRef.current) {
          if (reel?.state === 'failed') {
            editingRef.current = false;
            setEditing(null);
            notify.bad(reel.detail || 'That edit could not be rendered.');
            return;
          }
          if (reel?.state === 'done') {
            editingRef.current = false;
            setEditing(null);
            void store.refresh?.();
            notify.ok('Edit applied. Your reel is updated.');
            return;
          }
          const pct = /(\d+)%/.exec(reel?.detail || '');
          setEditing((prev) => ({ changes: prev?.changes ?? [], detail: reel?.detail || 'Re-editing…', pct: pct ? Number(pct[1]) : undefined }));
          misses = 0;
          pollRef.current = window.setTimeout(tick, POLL_MS);
          return;
        }
        if (reel?.state === 'failed') {
          setPhase({ kind: 'failed', message: reel.detail || 'The reel could not be rendered.' });
          return;
        }
        if (reel?.state === 'done' && writing.every((s) => s.state === 'done' || s.state === 'failed')) {
          setPhase({ kind: 'done' });
          void store.refresh?.();
          notify.ok('Your reel, carousel and caption are ready.');
          return;
        }
        if (reel?.state === 'done') {
          setPhase({ kind: 'working', stage: 'writing', detail: writing.find((s) => s.state === 'running')?.detail || 'Finishing the copy…' });
        } else {
          const pct = /(\d+)%/.exec(reel?.detail || '');
          setPhase({ kind: 'working', stage: 'reel', detail: reel?.detail || 'Rendering…', pct: pct ? Number(pct[1]) : undefined });
        }
        misses = 0;
      } catch (err) {
        // A free server can pause or restart for a moment; keep asking for about two minutes.
        misses += 1;
        if (misses > 80) {
          setPhase({ kind: 'failed', message: err instanceof Error ? err.message : 'Lost track of the render.' });
          return;
        }
      }
      pollRef.current = window.setTimeout(tick, POLL_MS);
    };
    let misses = 0;
    void tick();
  }, [store]);

  const press = useCallback(async (video: Video) => {
    setPhase({ kind: 'working', stage: 'moment', detail: length === 'full' ? 'Reading the whole take for retakes and fillers' : 'Finding the best 20–60 seconds' });
    try {
      const started = await api.startPress({ videoId: video.id, style: look, auto: true, music, accent, length, cleanup, prompt: prompt.trim() || undefined });
      setJob(started);
      selectCut(video.id);
      poll(started.id);
    } catch (err) {
      setPhase({ kind: 'failed', message: err instanceof Error ? err.message : 'Magic Click could not start.' });
    }
  }, [look, music, accent, length, cleanup, prompt, poll]);

  const ensureWords = useCallback(async (video: Video): Promise<boolean> => {
    const existing = await api.getSubtitles(video.id).catch(() => null);
    if (Array.isArray(existing?.segments) && existing.segments.length >= 2) return true;
    setPhase({ kind: 'working', stage: 'words', detail: 'Listening to the audio and timing every word' });
    try {
      const res = await api.transcribeVideo({ videoId: video.id, forceRefresh: false, signal: AbortSignal.timeout(120_000) });
      if (res?.persisted !== false && (res?.segments?.length ?? 0) >= 2) return true;
      setPhase({ kind: 'script', video, reason: `We could not hear clear speech in this clip.${res?.attempts?.length ? ` (Speech engine: ${res.attempts[res.attempts.length - 1]})` : ''}` });
    } catch (err) {
      setPhase({
        kind: 'script',
        video,
        reason: err instanceof Error && /key|engine|configured/i.test(err.message)
          ? 'Automatic transcription needs an AI key on this workspace.'
          : 'Automatic transcription did not answer.',
      });
    }
    return false;
  }, []);

  const go = useCallback(async () => {
    setJob(null);
    try {
      let video = picked;
      if (!video) {
        if (!file) {
          notify.info('Drop a clip first, or try the sample.');
          return;
        }
        setPhase({ kind: 'working', stage: 'upload', detail: file.name, pct: 0 });
        video = await store.uploadVideo(
          file,
          (pct) => setPhase({ kind: 'working', stage: 'upload', detail: file.name, pct: Math.round(pct) }),
          { transcribe: false }
        );
        if (!video) throw new Error('The upload ended without a clip.');
        setVideoId(video.id);
        setFile(null);
      }
      if (!(await ensureWords(video))) return;
      await press(video);
    } catch (err) {
      setPhase({ kind: 'failed', message: err instanceof Error ? err.message : 'Something went wrong.' });
    }
  }, [picked, file, store, ensureWords, press]);

  const useScript = useCallback(async () => {
    if (phase.kind !== 'script') return;
    const ok = await store.saveScript(phase.video.id, script);
    if (!ok) {
      notify.bad('Paste at least a couple of sentences.');
      return;
    }
    await press(phase.video);
  }, [phase, script, store, press]);

  const trySample = useCallback(async () => {
    try {
      setJob(null);
      setPhase({ kind: 'working', stage: 'upload', detail: 'Loading the sample clip', pct: 10 });
      const res = await fetch(SAMPLE_CLIP_URL);
      if (!res.ok) throw new Error('The sample footage could not be loaded.');
      const sample = new File([await res.blob()], 'Sample - film once, publish everywhere.mp4', { type: 'video/mp4' });
      const video = await store.uploadVideo(sample, (pct) => setPhase({ kind: 'working', stage: 'upload', detail: 'Sample clip', pct: Math.round(pct) }), { transcribe: false });
      if (!video) throw new Error('The sample could not be uploaded.');
      if (!(await store.saveScript(video.id, SAMPLE_SCRIPT))) throw new Error('The sample script could not be saved.');
      setVideoId(video.id);
      await press(video);
    } catch (err) {
      setPhase({ kind: 'failed', message: err instanceof Error ? err.message : 'The sample could not run.' });
    }
  }, [store, press]);

  // The tour's last step asks for the sample run.
  const sampleRef = useRef(trySample);
  sampleRef.current = trySample;
  useEffect(() => {
    const run = () => {
      try {
        if (sessionStorage.getItem(TOUR_SAMPLE_KEY) !== '1') return;
        sessionStorage.removeItem(TOUR_SAMPLE_KEY);
      } catch {
        return;
      }
      void sampleRef.current();
    };
    run();
    window.addEventListener('kt:try-sample', run);
    return () => window.removeEventListener('kt:try-sample', run);
  }, []);

  const retryReel = useCallback(async () => {
    if (!job) return go();
    try {
      setPhase({ kind: 'working', stage: 'reel', detail: 'Starting the render again' });
      const restarted = await api.composePress(job.id, { music, accent });
      setJob(restarted);
      poll(restarted.id);
    } catch (err) {
      notify.bad(err instanceof Error ? err.message : 'Could not restart.');
      setPhase({ kind: 'pick' });
    }
  }, [job, go, music, accent, poll]);

  const remix = useCallback(async (input: { instruction?: string; tweaks?: Record<string, unknown> }) => {
    if (!job || editingRef.current) return;
    try {
      const { job: next, changes } = await api.remixPress(job.id, input);
      setJob(next);
      editingRef.current = true;
      setEditing({ detail: 'Applying your edits…', changes });
      poll(next.id);
    } catch (err) {
      notify.bad(err instanceof Error ? err.message : 'That edit could not start.');
    }
  }, [job, poll]);

  const reset = () => {
    if (pollRef.current) window.clearTimeout(pollRef.current);
    setPhase({ kind: 'pick' });
    setJob(null);
  };

  const working = phase.kind === 'working';
  const ready = Boolean(picked || file);

  const lookCard = LOOKS.find((l) => l.id === look);

  return (
    <div className="mc-root">
      {phase.kind === 'done' && job?.bundle ? (
        <Result job={job} editing={editing} onRemix={remix} onNew={reset} onRestyle={(id) => { setLook(id); setLookChosen(true); reset(); }} />
      ) : working || phase.kind === 'failed' || phase.kind === 'script' ? (
        <div className="mc-wrap">
          <section className="mc-stage-panel">
            {phase.kind === 'working' && <ProgressView phase={phase} preview={localPreview || picked?.file_url || ''} look={look} />}
            {phase.kind === 'script' && (
              <div className="mc-script">
                <div className="mc-script-head">
                  <Icon name="record_voice_over" size={22} />
                  <div>
                    <h3>Tell us what you say in the clip</h3>
                    <p>{phase.reason} Paste your script and we’ll time the captions to it.</p>
                  </div>
                </div>
                <textarea
                  className="mc-textarea"
                  rows={6}
                  value={script}
                  onChange={(e) => setScript(e.target.value)}
                  placeholder="Paste the words spoken in this clip…"
                  autoFocus
                />
                <div className="mc-row">
                  <button type="button" className="mc-btn mc-btn-ghost" onClick={reset}>Back</button>
                  <button type="button" className="mc-btn mc-btn-magic" onClick={useScript} disabled={script.trim().length < 20}>
                    <Icon name="auto_awesome" size={18} fill={1} /> Continue
                  </button>
                </div>
              </div>
            )}
            {phase.kind === 'failed' && (
              <div className="mc-failed">
                <Icon name="error" size={28} />
                <h3>That didn’t finish</h3>
                <p>{phase.message}</p>
                <div className="mc-row">
                  <button type="button" className="mc-btn mc-btn-ghost" onClick={reset}>Start over</button>
                  {job && <button type="button" className="mc-btn mc-btn-magic" onClick={retryReel}><Icon name="refresh" size={18} /> Try again</button>}
                </div>
              </div>
            )}
          </section>
        </div>
      ) : (
        <>
          <section className="mc-hero">
            <p className="mc-kicker"><i aria-hidden /> Magic Click</p>
            <h1 className="mc-title">
              Drop a clip.
              <br />
              <span>Get a reel worth posting.</span>
            </h1>
            <p className="mc-sub">
              Upload your raw take and get a reel that is ready to post: retakes and ums cut, reframed to 9:16, animated captions, zooms, stickers, transitions, music and an ending call to action. The cover, carousel and caption come with it.
            </p>

            <div
              data-tour="press-take"
              className={`mc-dropbar ${dragging ? 'is-drag' : ''} ${ready ? 'has-file' : ''}`}
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDragging(false); chooseFile(e.dataTransfer.files?.[0]); }}
            >
              {ready ? (
                <div className="mc-dropbar__file">
                  <video src={localPreview || picked?.file_url} muted playsInline preload="metadata" />
                  <div className="min-w-0">
                    <strong>{file?.name || picked?.title}</strong>
                    <span>{picked?.duration ? pressTimecode(picked.duration) : file ? `${(file.size / 1048576).toFixed(1)} MB` : ''}</span>
                  </div>
                  <button type="button" className="mc-dropbar__x" aria-label="Remove clip" onClick={() => { setFile(null); setVideoId(''); }}>
                    <Icon name="close" size={16} />
                  </button>
                </div>
              ) : (
                <button type="button" className="mc-dropbar__pick" onClick={() => inputRef.current?.click()}>
                  <Icon name="upload" size={19} />
                  <span>Drop a video here, or <u>browse</u></span>
                </button>
              )}
              <button type="button" className="mc-btn mc-btn-magic mc-dropbar__go" onClick={go} disabled={!ready}>
                Generate reel
              </button>
            </div>
            <PromptComposer prompt={prompt} onChange={setPrompt} />
            <input ref={inputRef} type="file" accept={VIDEO_ACCEPT} className="sr-only" onChange={(e) => { chooseFile(e.target.files?.[0]); e.target.value = ''; }} />

            <div className="mc-under">
              {library.length > 0 && (
                <div className="mc-recent">
                  <span>Recent</span>
                  {library.map((v) => (
                    <button type="button" key={v.id} className={`mc-chip ${videoId === v.id ? 'is-on' : ''}`} onClick={() => { setFile(null); setVideoId(v.id); }}>
                      {v.title.slice(0, 26)}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" className="mc-link" onClick={trySample}>
                <Icon name="play_circle" size={16} /> Try the sample clip
              </button>
            </div>

            <ul className="mc-proof" aria-label="What Magic Click does">
              <li><Icon name="content_cut" size={16} /> Cuts retakes &amp; ums</li>
              <li><Icon name="crop_portrait" size={16} /> Reframes to 9:16</li>
              <li><Icon name="add_reaction" size={16} /> Stickers &amp; CTA</li>
              <li><Icon name="zoom_in" size={16} /> Punch-in zooms</li>
              <li><Icon name="closed_caption" size={16} /> Word captions</li>
              <li><Icon name="music_note" size={16} /> Music &amp; SFX</li>
              <li><Icon name="view_carousel" size={16} /> Carousel</li>
              <li><Icon name="notes" size={16} /> Caption &amp; hashtags</li>
            </ul>
          </section>

          <section className="mc-looks-section" aria-labelledby="mc-looks-title" data-tour="press-style">
            <div className="mc-looks-head">
              <div>
                {directing ? (
                  <>
                    <h2 id="mc-looks-title">Your prompt is directing the edit</h2>
                    <p>
                      Base look: <strong className="text-ink">{lookCard?.name}</strong>{lookChosen ? '' : ' (picked from your prompt)'}. It only fills in what your prompt leaves out.{' '}
                      <button type="button" className="mc-link-inline" onClick={() => setShowLooks((v) => !v)}>{showLooks ? 'Hide looks' : 'Change'}</button>
                    </p>
                  </>
                ) : (
                  <>
                    <h2 id="mc-looks-title">Choose a look</h2>
                    <p>Every example below was edited by Magic Click. Hover to play. Or skip this and direct the edit with a prompt above.</p>
                  </>
                )}
              </div>
              <div className="mc-opts">
                <div className="mc-seg" role="radiogroup" aria-label="Reel length">
                  <button type="button" role="radio" aria-checked={length === 'full'} className={length === 'full' ? 'is-on' : ''} onClick={() => setLength('full')} title="Edit everything you filmed (up to 2½ minutes)">Whole video</button>
                  <button type="button" role="radio" aria-checked={length === 'best'} className={length === 'best' ? 'is-on' : ''} onClick={() => setLength('best')} title="Cut the strongest 20–60 seconds">Best moment</button>
                </div>
                <label className="mc-toggle">
                  <input type="checkbox" checked={cleanup} onChange={(e) => setCleanup(e.target.checked)} />
                  <span className="mc-switch" aria-hidden />
                  Cut retakes &amp; ums
                </label>
                <label className="mc-toggle">
                  <input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} />
                  <span className="mc-switch" aria-hidden />
                  Music
                </label>
              </div>
            </div>
            {(!directing || showLooks) && (
              <div className="mc-looks" role="radiogroup" aria-label="Edit style">
                {LOOKS.map((item) => (
                  <LookTile key={item.id} item={item} selected={look === item.id} onSelect={() => { setLook(item.id); setLookChosen(true); }} />
                ))}
              </div>
            )}
          </section>


          <div className="mc-float" role="region" aria-label="Generate" data-tour="press-go">
            <span className="mc-float__item">
              <Icon name={ready ? 'movie' : 'upload'} size={17} />
              <span>{ready ? (file?.name || picked?.title || 'Clip ready') : 'No clip yet'}</span>
            </span>
            <span className="mc-float__sep" aria-hidden />
            <span className="mc-float__item">
              <Icon name={directing ? 'tune' : 'style'} size={17} />
              <span>{directing ? 'Your prompt' : lookCard?.name}{music ? ' + music' : ''}</span>
            </span>
            <button type="button" className="mc-btn mc-btn-magic" onClick={ready ? go : () => inputRef.current?.click()}>
              {ready ? 'Generate reel' : 'Upload a clip'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function LookTile({ item, selected, onSelect }: { item: LookCard; selected: boolean; onSelect: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const play = () => { void ref.current?.play().catch(() => undefined); };
  const stop = () => {
    if (!ref.current || selected) return;
    ref.current.pause();
    ref.current.currentTime = 0;
  };
  useEffect(() => {
    if (selected) play();
    else stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`mc-look ${selected ? 'is-on' : ''}`}
      onClick={onSelect}
      onMouseEnter={play}
      onMouseLeave={stop}
      onFocus={play}
      onBlur={stop}
    >
      <div className="mc-look__media">
        <video ref={ref} src={`/looks/${item.id}.mp4`} poster={`/looks/${item.id}.jpg`} muted loop playsInline preload="none" />
        {selected && <span className="mc-look__check"><Icon name="check" size={15} /></span>}
      </div>
      <div className="mc-look__body">
        <strong>{item.name}</strong>
        <span>{item.vibe}</span>
      </div>
    </button>
  );
}

function ProgressView({ phase, preview, look }: { phase: Extract<Phase, { kind: 'working' }>; preview: string; look: PressStyleId }) {
  const at = STAGES.findIndex((s) => s.id === phase.stage);
  const card = LOOKS.find((l) => l.id === look);
  return (
    <div className="mc-progress">
      <div className="mc-phone mc-phone-working">
        {preview ? <video src={preview} muted autoPlay loop playsInline className="mc-phone-media" /> : <div className="mc-phone-media mc-shimmer" />}
        <div className="mc-scan" aria-hidden />
        <div className="mc-phone-badge"><Icon name="auto_awesome" size={14} fill={1} /> {card?.name}</div>
      </div>
      <div className="mc-stages">
        <h2>Making your reel…</h2>
        <ol>
          {STAGES.map((stage, index) => {
            const state = index < at ? 'done' : index === at ? 'active' : 'todo';
            return (
              <li key={stage.id} className={`mc-stage is-${state}`}>
                <span className="mc-stage-dot">
                  {state === 'done' ? <Icon name="check" size={16} /> : state === 'active' ? <span className="mc-spinner" /> : <Icon name={stage.icon} size={16} />}
                </span>
                <div>
                  <strong>{stage.label}</strong>
                  {state === 'active' && phase.detail && <span>{phase.detail}</span>}
                  {state === 'active' && typeof phase.pct === 'number' && (
                    <div className="mc-bar"><i style={{ width: `${Math.max(4, Math.min(100, phase.pct))}%` }} /></div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <p className="mc-hint">You can leave this screen — the render keeps going on the server.</p>
      </div>
    </div>
  );
}

function Result({
  job,
  editing,
  onRemix,
  onNew,
  onRestyle,
}: {
  job: PressJob;
  editing: null | { detail: string; pct?: number; changes: string[] };
  onRemix: (input: { instruction?: string; tweaks?: Record<string, unknown> }) => void;
  onNew: () => void;
  onRestyle: (id: PressStyleId) => void;
}) {
  const store = useStore();
  const bundle = job.bundle!;
  const [tab, setTab] = useState<'caption' | 'carousel' | 'files'>('caption');
  const { body, tags } = splitCaption(bundle.caption || '');
  const [caption, setCaption] = useState(body);
  const [hashtags, setHashtags] = useState(tags.join(' '));
  const styleName = LOOKS.find((l) => l.id === job.styleId)?.name || 'Reel';
  const base = slug(bundle.title || job.sourceTitle);
  const reelDetail = job.steps.find((s) => s.id === 'reel')?.detail;
  const [deck, setDeck] = useState(bundle.deck);

  const [zipping, setZipping] = useState(false);
  const downloadAll = async () => {
    if (zipping) return;
    setZipping(true);
    try {
      const enc = new TextEncoder();
      const files: ZipEntry[] = [];
      const res = await fetch(bundle.fileUrl);
      if (res.ok) files.push({ name: `${base}.mp4`, data: new Uint8Array(await res.arrayBuffer()) });
      const cover = await captureCover(bundle.fileUrl);
      if (cover) files.push({ name: `${base}-cover.jpg`, data: new Uint8Array(await cover.arrayBuffer()) });
      if (bundle.srt) files.push({ name: `${base}.srt`, data: enc.encode(bundle.srt) });
      if (bundle.vtt) files.push({ name: `${base}.vtt`, data: enc.encode(bundle.vtt) });
      files.push({ name: `${base}-caption.txt`, data: enc.encode(`${bundle.hook ? `${bundle.hook}\n\n` : ''}${caption}\n\n${hashtags}`.trim()) });
      if (deck?.slides.length) {
        const slides = deck.slides.map((sl, i) => `${i + 1}. ${sl.headline}\n${sl.supportingText}`).join('\n\n');
        files.push({ name: `${base}-carousel.txt`, data: enc.encode(slides) });
      }
      const url = URL.createObjectURL(makeZip(files));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}-kontentos.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      notify.ok(res.ok ? `Saved ${files.length} files.` : 'Saved without the video file — download it separately.');
    } catch (err) {
      notify.bad(err instanceof Error ? err.message : 'The zip could not be built.');
    } finally {
      setZipping(false);
    }
  };

  const downloadCover = async () => {
    const cover = await captureCover(bundle.fileUrl);
    if (!cover) { notify.bad('The cover could not be captured. Try again once the reel has loaded.'); return; }
    const url = URL.createObjectURL(cover);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}-cover.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify.ok(`${what} copied.`);
    } catch {
      notify.bad('Copy failed — select the text instead.');
    }
  };

  const publish = () => {
    const video = store.videos.find((v) => v.id === bundle.clipVideoId);
    store.setActiveDraft({
      id: `draft_${Date.now()}`,
      title: bundle.title || job.sourceTitle,
      sourceVideo: {
        id: bundle.clipVideoId,
        title: bundle.title || job.sourceTitle,
        file_url: bundle.fileUrl,
        duration: bundle.duration,
        thumbnail_url: video?.thumbnail_url,
      },
      publishing: {
        caption: caption.trim(),
        hashtags: hashtags.split(/\s+/).map((t) => t.trim()).filter(Boolean).map((t) => (t.startsWith('#') ? t : `#${t}`)),
        platforms: ['instagram'],
      },
      step: 'publish',
      updatedAt: new Date().toISOString(),
    });
    selectCut(bundle.clipVideoId);
    navigate('publish-schedule');
  };

  return (
    <div className="mc-wrap mc-result">
      <header className="mc-result-head">
        <div>
          <span className="mc-pill mc-pill-ok"><Icon name="check_circle" size={14} fill={1} /> Ready to publish</span>
          <h1 className="mc-result-title">{bundle.title || job.sourceTitle}</h1>
          <p className="mc-sub">{styleName}{reelDetail ? ` · ${reelDetail.split(' · ').filter((part) => !EDIT_FACT.test(part)).join(' · ')}` : ''}</p>
          {reelDetail && reelDetail.split(' · ').some((part) => EDIT_FACT.test(part)) && (
            <ul className="mc-edits" aria-label="What the edit did">
              {reelDetail.split(' · ').filter((part) => EDIT_FACT.test(part)).map((part) => (
                <li key={part}><Icon name={factIcon(part)} size={14} /> {part}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="mc-row">
          <button type="button" className="mc-btn mc-btn-ghost" onClick={onNew}><Icon name="add" size={18} /> New</button>
          <button type="button" className="mc-btn mc-btn-magic" onClick={publish}><Icon name="send" size={18} /> Publish</button>
        </div>
      </header>

      <div className="mc-result-grid">
        <div className="mc-player">
          <Burst />
          <video aria-hidden src={bundle.fileUrl} autoPlay muted loop playsInline className="mc-player__ambient" tabIndex={-1} />
          <div className={`mc-phone ${editing ? 'is-editing' : ''}`}>
            <video key={bundle.fileUrl} src={bundle.fileUrl} controls autoPlay muted loop playsInline className="mc-phone-media mc-reveal" />
            {editing && (
              <div className="mc-editing" role="status">
                <span className="mc-spinner" />
                <strong>Re-editing your reel</strong>
                {editing.changes.length > 0 && <span className="mc-editing__changes">{editing.changes.join(' · ')}</span>}
                {typeof editing.pct === 'number' && <div className="mc-bar w-40"><i style={{ width: `${Math.max(4, editing.pct)}%` }} /></div>}
              </div>
            )}
          </div>
        </div>

        <div className="mc-panel mc-result-panel">
          <AiEditPanel job={job} busy={!!editing} onRemix={onRemix} />

          <div className="mc-tabs" role="tablist">
            {([
              ['caption', 'Caption', 'notes'],
              ['carousel', `Carousel${deck ? ` · ${deck.slides.length}` : ''}`, 'view_carousel'],
              ['files', 'Downloads', 'download'],
            ] as const).map(([id, label, icon]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={`mc-tab ${tab === id ? 'is-on' : ''}`} onClick={() => setTab(id)}>
                <Icon name={icon} size={16} /> {label}
              </button>
            ))}
          </div>

          {tab === 'caption' && (
            <div className="mc-fields">
              {bundle.hook && (
                <div className="mc-field">
                  <div className="mc-field-head"><span>Hook</span><button type="button" onClick={() => copy(bundle.hook, 'Hook')}><Icon name="content_copy" size={14} /></button></div>
                  <p className="mc-hook">{bundle.hook}</p>
                </div>
              )}
              <div className="mc-field">
                <div className="mc-field-head"><span>Caption</span><button type="button" onClick={() => copy(`${caption}\n\n${hashtags}`.trim(), 'Caption')}><Icon name="content_copy" size={14} /></button></div>
                <textarea className="mc-textarea" rows={7} value={caption} onChange={(e) => setCaption(e.target.value)} />
              </div>
              <div className="mc-field">
                <div className="mc-field-head"><span>Hashtags</span><button type="button" onClick={() => copy(hashtags, 'Hashtags')}><Icon name="content_copy" size={14} /></button></div>
                <input className="mc-input" value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#creator #reels" />
              </div>
              {bundle.engineSource === 'local' && (
                <p className="mc-hint">Written from your transcript. Add an AI key in Settings for sharper hooks and copy.</p>
              )}
            </div>
          )}

          {tab === 'carousel' && (
            deck ? (
              <div className="mc-deck">
                <PressDeck
                  deck={deck}
                  title={bundle.title || job.sourceTitle}
                  onSaveSlides={async (slides) => {
                    const saved = await api.savePressDeck(job.id, slides);
                    if (saved.bundle?.deck) setDeck(saved.bundle.deck);
                  }}
                />
              </div>
            ) : (
              <p className="mc-hint">No carousel came back for this clip.</p>
            )
          )}

          {tab === 'files' && (
            <div className="mc-files">
              <button type="button" className="mc-file mc-file--all" onClick={downloadAll} disabled={zipping}>
                <Icon name={zipping ? 'hourglass_top' : 'folder_zip'} size={20} />
                <div><strong>{zipping ? 'Packing…' : 'Download everything'}</strong><span>Reel, cover image, caption files, post copy and carousel text in one .zip</span></div>
                <Icon name="download" size={18} />
              </button>
              <a className="mc-file" href={bundle.fileUrl} download={`${base}.mp4`}>
                <Icon name="movie" size={20} /><div><strong>Reel · MP4</strong><span>Vertical 9:16 · {pressTimecode(bundle.duration)} · {Math.max(1, Math.round(bundle.bytes / 1048576))} MB</span></div><Icon name="download" size={18} />
              </a>
              <button type="button" className="mc-file" onClick={downloadCover}>
                <Icon name="image" size={20} /><div><strong>Cover · JPG</strong><span>The opening frame with your hook, 9:16</span></div><Icon name="download" size={18} />
              </button>
              {bundle.srt && (
                <button type="button" className="mc-file" onClick={() => saveText(bundle.srt, `${base}.srt`, 'application/x-subrip')}>
                  <Icon name="subtitles" size={20} /><div><strong>Captions · SRT</strong><span>Timed to the finished cut</span></div><Icon name="download" size={18} />
                </button>
              )}
              {bundle.vtt && (
                <button type="button" className="mc-file" onClick={() => saveText(bundle.vtt, `${base}.vtt`, 'text/vtt')}>
                  <Icon name="closed_caption" size={20} /><div><strong>Captions · VTT</strong><span>For web players</span></div><Icon name="download" size={18} />
                </button>
              )}
              <button type="button" className="mc-file" onClick={() => saveText(`${caption}\n\n${hashtags}`.trim(), `${base}-caption.txt`, 'text/plain')}>
                <Icon name="description" size={20} /><div><strong>Caption · TXT</strong><span>Post copy and hashtags</span></div><Icon name="download" size={18} />
              </button>
            </div>
          )}

          <div className="mc-after">
            <span className="mc-label">Not quite it?</span>
            <div className="mc-chips">
              <button type="button" className="mc-chip" onClick={() => { selectCut(bundle.clipVideoId); navigate('smart-editor', { videoId: bundle.clipVideoId }); }}>
                <Icon name="tune" size={14} /> Fine-tune in Editor
              </button>
              {LOOKS.filter((l) => l.id !== job.styleId).slice(0, 3).map((l) => (
                <button type="button" key={l.id} className="mc-chip" onClick={() => onRestyle(l.id)}>
                  <Icon name="auto_awesome" size={14} /> Try {l.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const EDIT_SUGGESTIONS: { label: string; instruction: string }[] = [
  { label: 'Bigger captions', instruction: 'bigger captions' },
  { label: 'Captions on top', instruction: 'captions at the top' },
  { label: 'More zooms', instruction: 'more zooms' },
  { label: 'Faster pace', instruction: 'faster' },
  { label: 'Box highlights', instruction: 'box captions' },
  { label: 'Cinematic look', instruction: 'cinematic moody look' },
  { label: 'Black & white', instruction: 'black and white' },
  { label: 'Golden hour', instruction: 'golden hour filter' },
  { label: 'Moody', instruction: 'moody filter' },
  { label: 'Teal & orange', instruction: 'teal and orange filter' },
  { label: 'Vintage', instruction: 'vintage filter' },
  { label: 'Film', instruction: 'film filter' },
  { label: 'Noir', instruction: 'noir filter' },
  { label: 'Lo-fi music', instruction: 'lofi music' },
  { label: 'No music', instruction: 'no music' },
  { label: 'More impact', instruction: 'add shake and sound effects and flash transitions' },
  { label: 'Bouncy captions', instruction: 'bounce animation' },
  { label: 'Word by word', instruction: 'typewriter captions word by word' },
  { label: 'Comic font', instruction: 'Bangers comic font' },
  { label: 'Handwritten font', instruction: 'handwritten marker font' },
  { label: 'Film grain', instruction: 'film grain and vignette' },
  { label: 'Cinema bars', instruction: 'cinema bars' },
  { label: 'Glitch cuts', instruction: 'glitch transitions' },
  { label: 'Keep my ums', instruction: 'keep the ums and retakes' },
];

function AiEditPanel({
  job,
  busy,
  onRemix,
}: {
  job: PressJob;
  busy: boolean;
  onRemix: (input: { instruction?: string }) => void;
}) {
  const [text, setText] = useState('');
  const edits = job.plan.edits ?? [];
  const submit = (instruction: string) => {
    const value = instruction.trim();
    if (!value || busy) return;
    onRemix({ instruction: value });
    setText('');
  };
  return (
    <section className="mc-ai" aria-label="Edit with AI">
      <div className="mc-ai__head">
        <span className="mc-ai__badge"><Icon name="auto_awesome" size={15} fill={1} /></span>
        <div>
          <strong>Edit with AI</strong>
          <span>Say what to change. The reel is re-cut from your original take.</span>
        </div>
      </div>
      <form
        className="mc-ai__box"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. bigger captions at the top, more zooms, lo-fi music"
          aria-label="Describe your edit"
          disabled={busy}
        />
        <button type="submit" className="mc-btn mc-btn-magic" disabled={busy || !text.trim()}>
          {busy ? 'Editing…' : 'Apply'}
        </button>
      </form>
      <div className="mc-ai__chips">
        {EDIT_SUGGESTIONS.map((s) => (
          <button key={s.label} type="button" className="mc-chip" disabled={busy} onClick={() => submit(s.instruction)}>
            {s.label}
          </button>
        ))}
      </div>
      {edits.length > 0 && (
        <ol className="mc-ai__log">
          {edits.slice(-3).reverse().map((e) => (
            <li key={e.at}>
              <Icon name="history" size={14} />
              <span>{e.changes.join(', ')}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** A short celebratory burst when a reel lands. Solid squares, no gradients; skipped for reduced motion. */
function Burst() {
  const colours = ['var(--accent)', '#ffffff', '#FFE14D', '#3BE58A', '#8B5CF6'];
  const pieces = Array.from({ length: 22 }, (_, i) => {
    const angle = (i / 22) * Math.PI * 2;
    const dist = 120 + ((i * 37) % 90);
    return {
      dx: `${Math.round(Math.cos(angle) * dist)}px`,
      dy: `${Math.round(Math.sin(angle) * dist - 40)}px`,
      rot: `${(i * 67) % 360}deg`,
      delay: `${(i % 5) * 0.03}s`,
      colour: colours[i % colours.length],
    };
  });
  return (
    <div className="mc-burst" aria-hidden>
      {pieces.map((p, i) => (
        <i
          key={i}
          style={{ background: p.colour, animationDelay: p.delay, ['--dx' as string]: p.dx, ['--dy' as string]: p.dy, ['--rot' as string]: p.rot } as React.CSSProperties}
        />
      ))}
    </div>
  );
}
