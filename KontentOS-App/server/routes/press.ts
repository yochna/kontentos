import express from 'express';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'path';
import * as db from '../db.js';
import * as mediaStore from '../mediaStore.js';
import { clipIdForFile } from '../mediaAccess.js';
import * as store from '../pressStore.js';
import { hasCutEngine } from '../mediaCut.js';
import { newMagicRenderId, renderMagicTimeline, sanitizeMagicProject } from '../magicRender.js';
import { composeReel, probeSource, type EditReport } from '../reelComposer.js';
import { locateSubject } from '../subjectFrame.js';
import { cleanTweaks, describeTweaks, parseInstruction, understandInstruction } from '../reelTweaks.js';
import { directPressEdit } from '../pressDirector.js';
import { pressDirectorWords, type PressDirectorObservation } from '../../src/lib/pressDirector.js';
import { buildRepurposeJob, findMoments, scoreMoment, type Moment, type TranscriptSegment } from '../repurposeEngine.js';
import { generateDeck } from './staticCardAi.js';
import { deckFromTranscript } from '../transcriptDeck.js';
import { safeMessage } from '../errorText.js';
import { spanCaptions, spanCues, spanVtt, srtTimestamp, type CaptionCue } from '../../src/lib/captionFiles.js';
import {
  PRESS_STYLES,
  pressOutputIds,
  pressSteps,
  pressStyle,
  pressTimecode,
  type PressStep,
  type PressStepId,
  type PressStepState,
  type PressStyle,
  type PressJob,
} from '../../src/lib/press.js';

const router = express.Router();

const startPressLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'That is a lot of presses. Give the engine a few minutes before starting another.' },
});

const renderPressLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'The server has enough renders running. Wait a few minutes before trying another.' },
});

const directorPressLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'The AI director needs a few minutes before another pass.' },
});

const MAGIC_FONT_PATH = path.join(process.cwd(), 'public', 'fonts', 'font.ttf');
const MAX_MAGIC_RENDERS = 2;

interface RunningMagicRender {
  videoId: string;
  userId: string;
  startedAt: number;
  fraction: number;
}

const magicRenders = new Map<string, RunningMagicRender>();

const text = (value: unknown, limit: number): string =>
  String(value ?? '')
    .trim()
    .slice(0, limit);

const round = (seconds: number): number => Math.round(seconds * 100) / 100;

function magicRenderCount(userId: string): number {
  let count = 0;
  for (const render of magicRenders.values()) if (render.userId === userId) count += 1;
  return count;
}

function sourceFileMatchesRow(source: { id: string; file_url?: string }): boolean {
  const fileName = mediaStore.clipFileName(source.file_url);
  return !!fileName && clipIdForFile(fileName) === source.id;
}

const mutatingMagicRenders = new Set<string>();
const reconcilingRenders = new Set<string>();
const INTERRUPTED_RENDER_DETAIL = 'The server restarted before this reel finished. Press it again to render from the same take.';

async function discardMagicRender(videoId: string, userId: string): Promise<void> {
  const fileUrl = `/uploads/${videoId}.mp4`;
  const localPath = mediaStore.localClipPath(fileUrl);
  await mediaStore.removeBucketClip(fileUrl).catch(() => undefined);
  if (localPath) await fs.promises.rm(localPath, { force: true }).catch(() => undefined);
  await db.updateVideoStatus(videoId, 'failed', { file_size: 0 }, userId).catch(() => undefined);
}

function renderStillMatches(job: PressJob | null, renderVideoId: string): job is PressJob {
  return Boolean(
    job
    && job.renderVideoId === renderVideoId
    && job.steps.find((step) => step.id === 'reel')?.state === 'running'
    && !magicRenders.has(job.id)
  );
}

async function reconcileInterruptedRender(job: PressJob): Promise<PressJob> {
  const reel = job.steps.find((step) => step.id === 'reel');
  if (!job.renderVideoId || reel?.state !== 'running' || magicRenders.has(job.id) || mutatingMagicRenders.has(job.id) || reconcilingRenders.has(job.id)) return job;
  const renderVideoId = job.renderVideoId;
  reconcilingRenders.add(job.id);
  try {
    const rendered = await db.getVideo(renderVideoId, job.userId);
    if (
      rendered?.status === 'ready'
      && sourceFileMatchesRow(rendered)
      && await mediaStore.hasClipBytes(rendered.file_url)
      && renderStillMatches(await store.getJob(job.userId, job.id), renderVideoId)
    ) {
      try {
        const filed = await fileEncodedReel(job, rendered, job.userId);
        if (filed) return filed;
      } catch (err) {
        console.error('[press] could not recover a finished render:', err);
      }
    }
    await discardMagicRender(renderVideoId, job.userId);
    const current = await store.getJob(job.userId, job.id);
    if (!renderStillMatches(current, renderVideoId)) return current ?? job;
    return await store.patchJob(job.userId, job.id, {
      steps: [{ id: 'reel', state: 'failed', detail: INTERRUPTED_RENDER_DETAIL }],
    }) ?? job;
  } finally {
    reconcilingRenders.delete(job.id);
  }
}

function setStep(steps: PressStep[], id: PressStepId, state: PressStepState, detail: string): PressStep[] {
  return steps.map((step) => (step.id === id ? { ...step, state, detail } : step));
}

router.get('/', async (req, res) => {
  try {
    const jobs = await store.listJobs(req.userId);
    res.json({ success: true, data: await Promise.all(jobs.map(reconcileInterruptedRender)) });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to list presses.') });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const job = await store.getJob(req.userId, req.params.id);
    if (!job) return res.status(404).json({ error: 'Press not found.' });
    res.json({ success: true, data: await reconcileInterruptedRender(job) });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to read the press.') });
  }
});

router.post('/', startPressLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const style = pressStyle(body.style);
    if (!style) {
      return res.status(422).json({
        error: `Unknown press style “${text(body.style, 40)}”. The bench offers ${PRESS_STYLES.map((s) => s.id).join(', ')}.`,
      });
    }

    const videoId = text(body.videoId, 100);
    const source = await db.getVideo(videoId, req.userId);
    if (!source) return res.status(404).json({ error: 'That cut is not in your vault.' });
    if (source.status === 'processing' || source.status === 'uploading') {
      return res.status(409).json({ error: `“${source.title}” is still arriving. Wait for it to finish, then press.` });
    }
    if (source.media_available === false || !String(source.file_url || '').startsWith('/uploads/')) {
      return res.status(410).json({
        error: `“${source.title}” has no file on this server to cut from. Re-upload it from the Intake station before pressing.`,
      });
    }
    if (!sourceFileMatchesRow(source)) {
      return res.status(422).json({ error: 'That clip row does not own its local file. Re-upload it before pressing.' });
    }

    const subtitles = await db.getSubtitles(videoId, req.userId);
    const cues = (subtitles?.segments || []) as CaptionCue[];
    if (cues.length < 2) {
      return res.status(422).json({
        error: `“${source.title}” has no caption cues, so there is no moment in it to find. Transcribe it on the Intake station, or paste its script, and press again.`,
      });
    }

    const transcript =
      text(subtitles?.transcript_text, 400_000) ||
      cues.map((cue) => String(cue.text || '').trim()).filter(Boolean).join(' ');

    const sourceSeconds = Number(source.duration) || 0;
    // Magic Click edits the whole take by default: creators upload the reel they filmed and want it
    // edited, not trimmed to an excerpt. Long recordings, or an explicit ask, get the best moment.
    const whole = wholeTakeSpan(cues, sourceSeconds, body.length ?? (body.auto === true ? 'full' : 'best'));
    const { moments, timecodesExact } = whole
      ? { moments: [whole as Moment], timecodesExact: true }
      : findMoments(cues as TranscriptSegment[], transcript, 1, {
          minSeconds: style.minSeconds,
          maxSeconds: style.maxSeconds,
        });
    const moment = moments[0];
    if (!moment || !timecodesExact || !(moment.end > moment.start)) {
      return res.status(422).json({
        error: 'Nothing in those cues reads as one complete thought at that length. A longer take, or a script with sentences in it, gives the press something to find.',
      });
    }

    // The span is fitted to the film that exists, not to the cues: a transcript does not know how
    // long the upload turned out to be.
    const start = round(moment.start);
    const shortened = sourceSeconds > 0 && moment.end > sourceSeconds;
    const end = round(shortened ? sourceSeconds : moment.end);
    if (sourceSeconds > 0 && start >= sourceSeconds) {
      return res.status(422).json({
        error: `The moment the press found starts at ${pressTimecode(start)}, but “${source.title}” only runs for ${pressTimecode(
          sourceSeconds
        )} — those cues do not match this file. Re-transcribe it before pressing.`,
      });
    }
    const duration = round(end - start);
    if (duration < 1) {
      return res.status(422).json({ error: 'The moment the press found is under a second of film. Pick a longer take.' });
    }

    const job = await store.createJob({
      userId: req.userId,
      styleId: style.id,
      sourceVideoId: videoId,
      sourceTitle: source.title,
      plan: {
        span: { start, end },
        duration,
        targetAspect: '9:16',
        source: {
          videoId,
          fileUrl: source.file_url,
          fileSize: Number(source.file_size) || 0,
          duration: sourceSeconds,
          aspectRatio: source.aspect_ratio,
        },
        shortened,
        look: style.look,
        edit: style.edit.id,
      },
      steps: setStep(pressSteps(), 'reel', 'waiting', 'Waiting for the reel encoder…'),
    });

    const writing = {
      tone: text(body.tone, 120) || style.tone,
      brandVoice: text(body.context, 4000),
      model: typeof body.model === 'string' ? body.model : undefined,
    };
    // The writing runs on its own clock; the response does not wait for an engine that may be saturated.
    void writePress(job.id, req.userId, style, cues, { start, end }, writing).catch((err) => {
      console.error('[press] the writing stopped mid-sentence:', err);
    });

    // A creator's prompt: the edit they described becomes the reel's starting tweaks.
    const prompt = text(body.prompt, 1500);
    let promptChanges: string[] = [];
    if (prompt) {
      const understood = await understandInstruction(prompt);
      promptChanges = describeTweaks(understood.tweaks);
      if (promptChanges.length) {
        await store.patchJob(req.userId, job.id, {
          remix: { tweaks: understood.tweaks as Record<string, unknown>, edits: [{ instruction: prompt, changes: promptChanges, at: new Date().toISOString() }] },
        });
      }
    }

    // Magic Click: the server composes the reel itself, so one click is the whole job.
    if (body.auto === true) {
      const started = await startComposedRender(req.userId, job.id, {
        music: body.music !== false,
        cleanup: body.cleanup !== false,
        accent: /^#[0-9a-fA-F]{6}$/.test(String(body.accent || '')) ? String(body.accent) : undefined,
      }).catch((err) => ({ error: safeMessage(err, 'The reel could not be started.'), status: 500 } as { error: string; status: number; job?: PressJob }));
      if (started.error) {
        const failed = await store.patchJob(req.userId, job.id, { steps: [{ id: 'reel', state: 'failed', detail: started.error }] });
        return res.json({ success: true, data: failed ?? job });
      }
      return res.json({ success: true, data: started.job ?? job, changes: promptChanges });
    }

    res.json({ success: true, data: job, changes: promptChanges });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to start the press.') });
  }
});

async function writePress(
  jobId: string,
  userId: string,
  style: PressStyle,
  cues: CaptionCue[],
  span: { start: number; end: number },
  writing: { tone: string; brandVoice: string; model?: string }
): Promise<void> {
  // Spoken inside the span, in span time — the same numbers the caption files are written from, so
  // the words on the cards and the words in the reel cannot disagree about what was said.
  const spoken = spanCues(cues, span.start, span.end);
  const excerpt = spoken.map((cue) => cue.text).join(' ');

  const captioned = await store.patchJob(userId, jobId, {
    steps: [
      {
        id: 'captions',
        state: spoken.length ? 'done' : 'failed',
        detail: spoken.length
          ? `${spoken.length} cues · ${pressTimecode(0)}–${pressTimecode(span.end - span.start)}`
          : 'That span holds no speech, so there is nothing to caption.',
      },
    ],
    bundle: {
      srt: spanCaptions(cues, span.start, span.end),
      vtt: spanVtt(cues, span.start, span.end),
    },
  });
  if (!captioned) return;

  await store.patchJob(userId, jobId, {
    steps: [{ id: 'copy', state: 'running', detail: 'Writing the hook and the post…' }],
  });

  const moment: Moment = { index: 0, start: span.start, end: span.end, excerpt, score: scoreMoment(excerpt) };
  const copy = await buildRepurposeJob({
    // The span's own cues, not the take's: the copy describes the reel being pressed, and the
    // moment handed to it is the one the browser is about to cut.
    transcript: excerpt,
    segments: spoken,
    clipCount: 1,
    tone: writing.tone,
    brandVoice: writing.brandVoice,
    temperature: 0.7,
    model: writing.model,
    moments: [moment],
  });
  const clip = copy.clips[0];
  await store.patchJob(userId, jobId, {
    steps: [
      {
        id: 'copy',
        state: clip?.title ? 'done' : 'failed',
        detail: clip?.title
          ? copy.engineSource === 'engine'
            ? `Written by ${copy.engineModel}`
            : 'Written from the transcript — no engine answered'
          : 'Nothing came back for this span.',
      },
    ],
    bundle: {
      engineModel: copy.engineModel,
      engineSource: copy.engineSource,
      title: clip?.title || '',
      hook: clip?.hook || '',
      caption: copy.engineSource === 'engine' ? clip?.caption || '' : pressLocalCaption(excerpt),
    },
  });

  await store.patchJob(userId, jobId, {
    steps: [{ id: 'deck', state: 'running', detail: `Writing ${style.slides} cards…` }],
  });

  const engineDeck = await generateDeck({
    prompt: excerpt.slice(0, 6000),
    slideCount: style.slides,
    tone: writing.tone,
    context: writing.brandVoice,
    model: writing.model,
  });
  // No engine answered: cut the cards from the creator's own sentences rather than ship a bundle
  // with no carousel. The step says plainly which of the two it got, and the cards stay editable.
  const deck = engineDeck ?? deckFromTranscript(excerpt, style.slides);
  const fromTranscript = !engineDeck && !!deck;
  await store.patchJob(userId, jobId, {
    steps: [
      {
        id: 'deck',
        state: deck ? 'done' : 'failed',
        detail: deck
          ? fromTranscript
            ? `${deck.slides.length} cards · built from the transcript, no engine answered`
            : `${deck.slides.length} cards · ${deck.modelUsed}`
          : 'No copy engine answered, and this span holds too little speech to build cards from.',
      },
    ],
    bundle: {
      deck: deck ? { slides: deck.slides, socialCaption: deck.socialCaption, modelUsed: deck.modelUsed } : null,
    },
  });
}

const CAPTION_STOP = new Set(('about after again also because been before being could does doing every from have here into just like more most much only other really should some than that their them then there these they thing things this those through very want were what when where which while with would your yours youre dont cant wont thats heres').split(' '));

/**
 * Post copy for a press when no engine answered: the creator's strongest lines, a call to action and
 * hashtags from the words they actually used — ready to post, not a note about drafting.
 */
export function pressLocalCaption(excerpt: string): string {
  const sentences = excerpt.split(/(?<=[.!?])\s+/).map((line) => line.trim()).filter((line) => line.split(/\s+/).length >= 3);
  const lead = sentences.slice(0, 3).join(' ');
  const counts = new Map<string, number>();
  for (const raw of excerpt.toLowerCase().match(/[a-z][a-z']{4,}/g) || []) {
    const word = raw.replace(/'/g, '');
    if (CAPTION_STOP.has(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  const tags = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 4)
    .map(([word]) => `#${word}`);
  return [lead, 'Save this for later and follow for more.', [...tags, '#reels'].join(' ')].filter(Boolean).join('\n\n');
}

const MAX_HEADLINE = 220;
const MAX_SUPPORT = 600;

// The creator fixing a card: a misheard name, a clumsy line. Same cards, same count — only the words move.
router.put('/:id/deck', async (req, res) => {
  try {
    const job = await store.getJob(req.userId, req.params.id);
    if (!job) return res.status(404).json({ error: 'Press not found.' });
    const deck = job.bundle?.deck;
    if (!deck) return res.status(409).json({ error: 'This press has no carousel to edit.' });

    const incoming = req.body?.slides;
    if (!Array.isArray(incoming) || incoming.length !== deck.slides.length) {
      return res.status(400).json({ error: `Send all ${deck.slides.length} cards, in order.` });
    }

    const slides = [];
    for (let i = 0; i < incoming.length; i += 1) {
      const headline = String(incoming[i]?.headline ?? '').trim();
      const supportingText = String(incoming[i]?.supportingText ?? '').trim();
      if (!headline) return res.status(400).json({ error: `Card ${i + 1} needs a headline.` });
      if (headline.length > MAX_HEADLINE || supportingText.length > MAX_SUPPORT) {
        return res.status(400).json({
          error: `Card ${i + 1} is too long: keep the headline under ${MAX_HEADLINE} characters and the text under ${MAX_SUPPORT}.`,
        });
      }
      slides.push({ id: i + 1, headline, supportingText });
    }

    const updated = await store.patchJob(req.userId, job.id, {
      bundle: { deck: { ...deck, slides, edited: true } },
    });
    if (!updated) return res.status(404).json({ error: 'Press not found.' });
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to save the carousel.') });
  }
});

interface ComposedCaptions {
  srt: string;
  vtt: string;
  cues: { start: number; end: number; text: string }[];
}

async function fileEncodedReel(
  job: PressJob,
  clip: Awaited<ReturnType<typeof db.getVideo>>,
  userId: string,
  composed?: ComposedCaptions
): Promise<PressJob | null> {
  if (!clip) return null;
  // Rebuild from source cues because the writing task may not have filed the bundle yet.
  const subtitles = await db.getSubtitles(job.sourceVideoId, userId);
  const cues = (subtitles?.segments || []) as CaptionCue[];
  const span = job.plan.span;
  // A composed reel had its pauses cut, so its caption files are re-timed to the finished cut.
  const rebased = composed ? composed.cues : spanCues(cues, span.start, span.end);
  const srt = composed ? composed.srt : spanCaptions(cues, span.start, span.end);
  const vtt = composed ? composed.vtt : spanVtt(cues, span.start, span.end);

  const filed = await db.saveSubtitles(
    {
      video_id: clip.id,
      srt_content: srt,
      vtt_content: vtt,
      transcript_text: rebased.map((cue) => cue.text).join(' '),
      language: subtitles?.language || 'English',
      segments: rebased.map((cue, i) => ({
        id: i + 1,
        start: srtTimestamp(cue.start),
        end: srtTimestamp(cue.end),
        text: cue.text,
      })),
    },
    userId
  );

  const titled = await db.updateVideoStatus(
    clip.id,
    undefined,
    {
      title: job.bundle?.title || `${job.sourceTitle} · ${pressStyle(job.styleId)?.label || 'press'}`,
      aspect_ratio: job.plan.targetAspect,
    },
    userId
  );
  if (!titled) return null;

  const seconds = Number(titled.duration) || job.plan.duration;
  const bytes = Number(titled.file_size) || 0;
  const steps: NonNullable<store.PressProgress['steps']> = [
    {
      id: 'reel',
      state: 'done',
      detail: [
        pressTimecode(seconds),
        bytes ? `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB` : '',
        job.plan.targetAspect,
      ].filter(Boolean).join(' · '),
    },
  ];
  if (!filed && rebased.length) {
    steps.push({
      id: 'captions',
      state: 'failed',
      detail: 'The reel is in your vault, but its caption track could not be filed against it.',
    });
  }

  return store.patchJob(userId, job.id, {
    steps,
    bundle: {
      clipVideoId: clip.id,
      fileUrl: titled.file_url,
      duration: round(seconds),
      bytes,
      aspectRatio: job.plan.targetAspect,
      srt,
      vtt,
    },
  });
}

// Read encoded metadata from the vault, not the browser's settlement payload.
router.post('/:id/reel', async (req, res) => {
  try {
    const job = await store.getJob(req.userId, req.params.id);
    if (!job) return res.status(404).json({ error: 'Press not found.' });
    if (job.bundle?.clipVideoId) return res.status(409).json({ error: 'This press already has its reel.' });
    if (magicRenders.has(job.id)) return res.status(409).json({ error: 'The server is already rendering this press.' });
    if (mutatingMagicRenders.has(job.id) || reconcilingRenders.has(job.id)) {
      return res.status(409).json({ error: 'This press is already being prepared, recovered, or filed. Try again in a moment.' });
    }
    mutatingMagicRenders.add(job.id);
    try {
      const failure = text(req.body?.error, 400);
      if (failure) {
        const updated = await store.patchJob(req.userId, job.id, {
          steps: [{ id: 'reel', state: 'failed', detail: failure }],
        });
        return res.json({ success: true, data: updated ?? job });
      }

      const clipVideoId = text(req.body?.clipVideoId, 100);
      const clip = await db.getVideo(clipVideoId, req.userId);
      if (!clip) {
        const error = 'The encoded file never landed in your vault.';
        const updated = await store.patchJob(req.userId, job.id, {
          steps: [{ id: 'reel', state: 'failed', detail: error }],
        });
        return res.status(404).json({ error, data: updated ?? job });
      }
      // Reject the source before saving a rebased track: its original captions must stay intact.
      if (clip.id === job.sourceVideoId) {
        return res.status(422).json({ error: 'Upload the encoded reel, not the source video.' });
      }
      if (clip.status !== 'ready') {
        return res.status(409).json({ error: 'The encoded reel is not ready. Wait for its upload to finish.' });
      }
      if (clip.media_available === false || !String(clip.file_url || '').startsWith('/uploads/')) {
        return res.status(410).json({ error: 'The encoded reel has no file on this server. Upload it again.' });
      }
      if (!sourceFileMatchesRow(clip)) {
        return res.status(422).json({ error: 'That reel row does not own its local file. Upload it again before filing it.' });
      }
      if (!await mediaStore.hasClipBytes(clip.file_url)) {
        return res.status(410).json({ error: 'The encoded reel has no file on this server. Upload it again.' });
      }

      const updated = await fileEncodedReel(job, clip, req.userId);
      if (!updated) return res.status(500).json({ error: 'The reel is in your vault, but the press could not be updated.' });
      res.json({ success: true, data: updated });
    } finally {
      mutatingMagicRenders.delete(job.id);
    }
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to file the press reel.') });
  }
});

async function runMagicRender(input: {
  job: PressJob;
  project: NonNullable<ReturnType<typeof sanitizeMagicProject>>;
  videoId: string;
  fileUrl: string;
  outPath: string;
  srcPath: string;
}): Promise<void> {
  let progressQueue: Promise<void> = Promise.resolve();
  let lastReported = -1;
  let lastPatchAt = 0;
  try {
    const rendered = await renderMagicTimeline({
      sourcePath: input.srcPath,
      outputPath: input.outPath,
      fontPath: MAGIC_FONT_PATH,
      project: input.project,
      onProgress: (fraction) => {
        const live = magicRenders.get(input.job.id);
        if (!live) return;
        live.fraction = fraction;
        const now = Date.now();
        if (fraction >= 0.99 || fraction - lastReported < 0.03 || now - lastPatchAt < 2_000) return;
        lastReported = fraction;
        lastPatchAt = now;
        progressQueue = progressQueue.then(async () => {
          await store.patchJob(input.job.userId, input.job.id, {
            steps: [{ id: 'reel', state: 'running', detail: `Rendering on the server · ${Math.round(fraction * 100)}%` }],
          });
        }).catch((err) => {
          console.error('[press] could not report render progress:', err);
        });
      },
    });
    await progressQueue;
    await mediaStore.persistClip(input.outPath, input.fileUrl);
    const ready = await db.updateVideoStatus(
      input.videoId,
      'ready',
      { file_size: rendered.bytes, duration: input.job.plan.duration, aspect_ratio: '9:16' },
      input.job.userId
    );
    if (!ready) throw new Error('The reel rendered, but its vault record could not be updated.');
    const filed = await fileEncodedReel(input.job, ready, input.job.userId);
    if (!filed) throw new Error('The reel rendered, but the press could not be updated.');
  } catch (err) {
    await progressQueue;
    const message = safeMessage(err, 'The server could not encode this reel. Try again or use the browser encoder.');
    console.error('[press] server render failed:', err);
    await discardMagicRender(input.videoId, input.job.userId);
    await store.patchJob(input.job.userId, input.job.id, {
      steps: [{ id: 'reel', state: 'failed', detail: message }],
    }).catch(() => undefined);
  } finally {
    magicRenders.delete(input.job.id);
  }
}

/** Brand accent from the creator's workspace kit, when one is set. */
async function brandAccent(userId: string): Promise<string | undefined> {
  try {
    const { getWorkspace } = await import('../workspaceStore.js');
    const kit = (await getWorkspace(userId))?.brandKit as { palette?: unknown } | null | undefined;
    const palette = Array.isArray(kit?.palette) ? kit!.palette : [];
    return palette.map((entry) => String(entry).trim()).find((entry) => /^#[0-9a-fA-F]{6}$/.test(entry));
  } catch {
    return undefined;
  }
}

const HOOK_WAIT_MS = 30_000;

/** The copy engine writes the hook title; give it a moment so the reel can open on it. */
async function waitForHook(userId: string, jobId: string): Promise<string> {
  const deadline = Date.now() + HOOK_WAIT_MS;
  while (Date.now() < deadline) {
    const current = await store.getJob(userId, jobId);
    const copy = current?.steps.find((step) => step.id === 'copy');
    if (!current || (copy && copy.state !== 'running' && copy.state !== 'waiting')) {
      return current?.bundle?.title || current?.bundle?.hook || '';
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return '';
}

/** First sentence of the span, trimmed to a headline, for when no engine wrote a hook. */
function fallbackHook(cues: { text: string }[]): string {
  const first = cues.map((cue) => cue.text).join(' ').split(/(?<=[.!?])\s+/)[0] || '';
  const words = first.replace(/[.!?]+$/, '').split(/\s+/).filter(Boolean);
  return words.length >= 3 ? words.slice(0, 9).join(' ') : '';
}

/** Longest take Magic Click edits whole; longer recordings get their best moment. */
export const WHOLE_TAKE_MAX_SECONDS = 150;

const cueSeconds = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const m = /^(\d+):(\d+):(\d+)(?:[,.](\d+))?$/.exec(String(value ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(`0.${m[4]}`) : 0);
};

/** The span that covers everything said in a take, or null when the best moment should be used. */
export function wholeTakeSpan(cues: { start: unknown; end: unknown }[], sourceSeconds: number, length: unknown): { start: number; end: number } | null {
  if (length === 'best') return null;
  const times = cues
    .map((c) => ({ start: cueSeconds(c.start), end: cueSeconds(c.end) }))
    .filter((c): c is { start: number; end: number } => c.start !== null && c.end !== null && c.end > c.start);
  if (!times.length) return null;
  const first = Math.min(...times.map((t) => t.start));
  const last = Math.max(...times.map((t) => t.end));
  const start = Math.max(0, first - 0.15);
  const end = sourceSeconds > 0 ? Math.min(sourceSeconds, last + 0.4) : last + 0.4;
  if (end - start > WHOLE_TAKE_MAX_SECONDS || end - start < 2) return null;
  return { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 };
}

/** What the edit did, as short facts for the result screen. */
export function describeEdit(r: EditReport): string[] {
  const out: string[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many} cut`;
  if (r.retakes) out.push(n(r.retakes, 'retake', 'retakes'));
  if (r.fillers) out.push(n(r.fillers, 'filler word', 'filler words'));
  if (r.stutters) out.push(n(r.stutters, 'stutter', 'stutters'));
  if (r.pauses) out.push(n(r.pauses, 'pause', 'pauses'));
  if (r.reframed) out.push('Reframed on speaker');
  if (r.stickers) out.push(`${r.stickers} sticker${r.stickers === 1 ? '' : 's'} added`);
  if (r.callouts) out.push(`${r.callouts} number callout${r.callouts === 1 ? '' : 's'} added`);
  if (r.cta) out.push(`Ends with “${r.cta}”`);
  return out;
}

/** Speaker positions already found, so an AI edit re-frames the same way without asking again. */
const subjectCache = new Map<string, number | null>();

async function speakerPosition(srcPath: string, sourceVideoId: string, span: { start: number; end: number }): Promise<number | null> {
  const key = `${sourceVideoId}:${span.start}:${span.end}`;
  if (subjectCache.has(key)) return subjectCache.get(key) ?? null;
  const probed = await probeSource(srcPath).catch(() => null);
  if (!probed || probed.width / Math.max(1, probed.height) <= 1.15) return null;
  const x = await locateSubject(srcPath, span);
  if (subjectCache.size > 500) subjectCache.clear();
  subjectCache.set(key, x);
  return x;
}

interface ComposeOptions {
  music: boolean;
  /** False keeps retakes, fillers and stutters in. */
  cleanup?: boolean;
  accent?: string;
  /** Re-render a press that already has a reel (an AI edit). */
  remix?: boolean;
}

/**
 * Magic Click's server path: no browser direction needed. Picks up the press, waits briefly for the
 * hook, composes the finished reel natively and files it like any other render.
 */
async function startComposedRender(userId: string, jobId: string, options: ComposeOptions): Promise<{ error?: string; status?: number; job?: PressJob }> {
  const job = await store.getJob(userId, jobId);
  if (!job) return { error: 'Press not found.', status: 404 };
  if (job.bundle?.clipVideoId && !options.remix) return { error: 'This press already has its reel.', status: 409 };
  if (magicRenders.has(job.id) || mutatingMagicRenders.has(job.id) || reconcilingRenders.has(job.id)) {
    return { error: 'The server is already rendering this press.', status: 409 };
  }
  if (!hasCutEngine()) return { error: 'This server has no reel encoder installed.', status: 503 };
  if (magicRenderCount(userId) >= MAX_MAGIC_RENDERS) {
    return { error: `You already have ${MAX_MAGIC_RENDERS} renders running. Let one finish before starting another.`, status: 429 };
  }
  const style = pressStyle(job.styleId);
  if (!style) return { error: 'This press uses an edit style that is no longer available.', status: 422 };
  const source = await db.getVideo(job.sourceVideoId, userId);
  if (!source || source.status !== 'ready' || source.media_available === false || !sourceFileMatchesRow(source)) {
    return { error: 'The source recording is not available on this server. Re-upload it and try again.', status: 410 };
  }
  const srcPath = await mediaStore.ensureLocalCopy(source.file_url);
  if (!srcPath) return { error: 'The source file is not on this server, so the reel cannot be rendered here.', status: 410 };
  // A creator who turned music off at the start keeps it off through later AI edits.
  const startTweaks: Record<string, unknown> = {};
  if (!options.remix && !options.music && job.plan.tweaks?.music === undefined) startTweaks.music = false;
  if (!options.remix && options.cleanup === false && (job.plan.tweaks as { cleanup?: boolean } | undefined)?.cleanup === undefined) startTweaks.cleanup = false;
  if (Object.keys(startTweaks).length) {
    await store.patchJob(userId, job.id, { remix: { tweaks: { ...(job.plan.tweaks ?? {}), ...startTweaks }, edits: job.plan.edits ?? [] } });
  }

  const videoId = newMagicRenderId();
  const fileUrl = `/uploads/${videoId}.mp4`;
  const outPath = mediaStore.localClipPath(fileUrl);
  if (!outPath) return { error: 'The reel could not be started.', status: 500 };
  if (magicRenders.has(job.id)) return { error: 'The server is already rendering this press.', status: 409 };
  magicRenders.set(job.id, { videoId, userId, startedAt: Date.now(), fraction: 0 });
  try {
    await db.createVideo({
      id: videoId,
      user_id: userId,
      title: `${job.sourceTitle} · ${style.label}`.slice(0, 200),
      file_url: fileUrl,
      duration: job.plan.duration,
      file_size: 0,
      aspect_ratio: '9:16',
      status: 'processing',
    });
    const running = await store.patchJob(userId, job.id, {
      steps: [{ id: 'reel', state: 'running', detail: options.remix ? 'Applying your edits…' : 'Finding the pauses and planning the cuts…' }],
      renderVideoId: videoId,
    });
    if (!running) throw new Error('Press not found.');
    void runComposedRender({ job: running, videoId, fileUrl, outPath, srcPath, styleId: style.id, options }).catch((err) => {
      console.error('[press] composed render crashed:', err);
    });
    return { job: running };
  } catch (err) {
    magicRenders.delete(job.id);
    await db.updateVideoStatus(videoId, 'failed', { file_size: 0 }, userId).catch(() => undefined);
    throw err;
  }
}

async function runComposedRender(input: {
  job: PressJob;
  videoId: string;
  fileUrl: string;
  outPath: string;
  srcPath: string;
  styleId: string;
  options: ComposeOptions;
}): Promise<void> {
  const { job } = input;
  let progressQueue: Promise<void> = Promise.resolve();
  let lastPatchAt = 0;
  const report = (detail: string) => {
    progressQueue = progressQueue
      .then(async () => {
        await store.patchJob(job.userId, job.id, { steps: [{ id: 'reel', state: 'running', detail }] });
      })
      .catch((err) => console.error('[press] could not report render progress:', err));
  };
  try {
    const subtitles = await db.getSubtitles(job.sourceVideoId, job.userId);
    const cues = spanCues((subtitles?.segments || []) as CaptionCue[], job.plan.span.start, job.plan.span.end);
    const sourceIsPressOutput = pressOutputIds(await store.listJobs(job.userId)).has(job.sourceVideoId);
    report('Writing the hook title…');
    const hook = (await waitForHook(job.userId, job.id)) || fallbackHook(cues);
    const accent = input.options.accent || await brandAccent(job.userId);
    report('Finding the speaker in the frame…');
    const subjectX = sourceIsPressOutput ? null : await speakerPosition(input.srcPath, job.sourceVideoId, job.plan.span).catch(() => null);
    report('Cutting retakes, ums and dead air, then burning captions · 0%');
    const result = await composeReel({
      sourcePath: input.srcPath,
      outputPath: input.outPath,
      span: job.plan.span,
      // A reel cut from an earlier reel already carries burned captions.
      cues: sourceIsPressOutput ? [] : cues,
      styleId: input.styleId,
      accent,
      hook: sourceIsPressOutput ? '' : hook,
      music: input.options.music,
      tweaks: (job.plan.tweaks ?? {}) as import('../reelTweaks.js').ReelTweaks,
      cleanup: !sourceIsPressOutput,
      subjectX,
      onProgress: (fraction) => {
        const live = magicRenders.get(job.id);
        if (live) live.fraction = fraction;
        const now = Date.now();
        if (fraction >= 0.99 || now - lastPatchAt < 2_000) return;
        lastPatchAt = now;
        report(`Rendering the finished reel · ${Math.round(fraction * 100)}%`);
      },
    });
    await progressQueue;
    await mediaStore.persistClip(input.outPath, input.fileUrl);
    const ready = await db.updateVideoStatus(
      input.videoId,
      'ready',
      { file_size: result.bytes, duration: result.duration, aspect_ratio: '9:16' },
      job.userId
    );
    if (!ready) throw new Error('The reel rendered, but its vault record could not be updated.');
    const latest = (await store.getJob(job.userId, job.id)) ?? job;
    const filed = await fileEncodedReel(latest, ready, job.userId, { srt: result.srt, vtt: result.vtt, cues: result.cues });
    if (!filed) throw new Error('The reel rendered, but the press could not be updated.');
    const edits = describeEdit(result.report);
    const trimmed = result.removedSeconds >= 0.5 ? [`${result.removedSeconds.toFixed(1)}s removed`] : [];
    await store.patchJob(job.userId, job.id, {
      steps: [{
        id: 'reel',
        state: 'done',
        detail: [pressTimecode(result.duration), `${result.shots} shots`, ...trimmed, ...edits, `${result.width}×${result.height}`].join(' · '),
      }],
    });
  } catch (err) {
    await progressQueue;
    const message = safeMessage(err, 'The server could not render this reel. Try again.');
    console.error('[press] composed render failed:', err);
    await discardMagicRender(input.videoId, job.userId);
    await store.patchJob(job.userId, job.id, {
      steps: [{ id: 'reel', state: 'failed', detail: message }],
    }).catch(() => undefined);
  } finally {
    magicRenders.delete(job.id);
  }
}

const remixLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'That is a lot of edits in a row. Give the renderer a few minutes.' },
});

// AI edit: understand what the creator wants changed and re-render the reel with it.
router.post('/:id/remix', remixLimiter, async (req, res) => {
  try {
    const job = await store.getJob(req.userId, req.params.id);
    if (!job) return res.status(404).json({ error: 'Press not found.' });
    const instruction = text(req.body?.instruction, 600);
    const direct = cleanTweaks(req.body?.tweaks);
    let tweaks = direct;
    let engine: 'gemini' | 'local' | 'direct' = 'direct';
    if (instruction) {
      const understood = await understandInstruction(instruction);
      tweaks = { ...understood.tweaks, ...direct };
      engine = understood.engine;
    }
    const changes = describeTweaks(tweaks);
    if (!changes.length) {
      return res.status(422).json({
        error: 'Not sure what to change. Try something like “bigger captions at the top”, “more zooms”, “faster”, “no music” or “black and white”.',
      });
    }
    const merged = { ...(job.plan.tweaks ?? {}), ...tweaks };
    const edits = [...(job.plan.edits ?? []), { instruction: instruction || changes.join(', '), changes, at: new Date().toISOString() }].slice(-20);
    const saved = await store.patchJob(req.userId, job.id, { remix: { tweaks: merged, edits } });
    if (!saved) return res.status(404).json({ error: 'Press not found.' });
    const started = await startComposedRender(req.userId, job.id, {
      music: req.body?.music !== false,
      remix: true,
    });
    if (started.error) return res.status(started.status || 500).json({ error: started.error });
    res.status(202).json({ success: true, data: started.job, changes, engine });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'The edit could not be applied.') });
  }
});

// Preview what a prompt will do before the reel is made.
// Live read-back while typing uses the phrase parser only, so it is instant and costs nothing.
const understandLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 400, standardHeaders: true, legacyHeaders: false });

router.post('/understand', understandLimiter, async (req, res) => {
  try {
    const prompt = text(req.body?.prompt, 1500);
    if (!prompt) return res.status(400).json({ error: 'Write what you want the edit to do.' });
    const understood = req.body?.quick === true
      ? { tweaks: parseInstruction(prompt), engine: 'local' as const }
      : await understandInstruction(prompt);
    res.json({ success: true, data: { tweaks: understood.tweaks, changes: describeTweaks(understood.tweaks), engine: understood.engine } });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'The prompt could not be read.') });
  }
});

// Magic Click: (re)start the server-composed reel for a press.
router.post('/:id/compose', renderPressLimiter, async (req, res) => {
  try {
    const result = await startComposedRender(req.userId, req.params.id, {
      music: req.body?.music !== false,
      accent: /^#[0-9a-fA-F]{6}$/.test(String(req.body?.accent || '')) ? String(req.body.accent) : undefined,
    });
    if (result.error) return res.status(result.status || 500).json({ error: result.error });
    res.status(202).json({ success: true, data: result.job });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to start the reel.') });
  }
});

router.post('/:id/director', directorPressLimiter, async (req, res) => {
  try {
    const stored = await store.getJob(req.userId, req.params.id);
    if (!stored) return res.status(404).json({ error: 'Press not found.' });
    const job = await reconcileInterruptedRender(stored);
    if (job.bundle?.clipVideoId) return res.status(409).json({ error: 'This press already has its reel.' });
    if (magicRenders.has(job.id)) return res.status(409).json({ error: 'The server is already rendering this press.' });
    if (mutatingMagicRenders.has(job.id) || reconcilingRenders.has(job.id)) {
      return res.status(409).json({ error: 'This press is already being prepared or recovered. Try again in a moment.' });
    }
    mutatingMagicRenders.add(job.id);
    try {
      const style = pressStyle(job.styleId);
      if (!style) return res.status(422).json({ error: 'This press uses an edit style that is no longer available.' });
      const source = await db.getVideo(job.sourceVideoId, req.userId);
      if (!source) return res.status(404).json({ error: 'The recording this press came from is not in your vault.' });
      if (source.status !== 'ready') return res.status(409).json({ error: 'The source recording is not ready to direct.' });
      if (source.media_available === false || !String(source.file_url || '').startsWith('/uploads/')) {
        return res.status(410).json({ error: 'The source recording has no file on this server. Re-upload it before pressing.' });
      }
      if (!sourceFileMatchesRow(source)) {
        return res.status(422).json({ error: 'The source recording no longer matches its vault row. Re-upload it before pressing.' });
      }
      if (Number(source.duration) > 0 && job.plan.span.end > Number(source.duration) + 0.1) {
        return res.status(422).json({ error: 'The source recording is shorter than this press span. Re-upload or transcribe it again.' });
      }
      const subtitles = await db.getSubtitles(job.sourceVideoId, req.userId);
      const cues = spanCues(subtitles?.segments || [], job.plan.span.start, job.plan.span.end);
      const words = pressDirectorWords(cues);
      if (!words.length) return res.status(422).json({ error: 'This press has no timed words for the director to use.' });
      if (words.length > 1_200) return res.status(422).json({ error: 'This span has too much speech for one directed pass. Choose a shorter take.' });

      const times = (value: unknown): number[] => Array.isArray(value)
        ? value.filter((entry): entry is number =>
            typeof entry === 'number' && Number.isFinite(entry) && entry > 0 && entry < job.plan.duration
          ).slice(0, 80)
        : [];
      const frames: PressDirectorObservation[] = Array.isArray(req.body?.frames)
        ? req.body.frames.slice(0, 6).flatMap((value: unknown) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
            const frame = value as Record<string, unknown>;
            const timeSec = Number(frame.timeSec);
            const dataUrl = String(frame.dataUrl || '').slice(0, 950_000);
            if (!Number.isFinite(timeSec) || timeSec < 0 || timeSec > job.plan.duration || !/^data:image\/(?:jpeg|jpg|png|webp);base64,/.test(dataUrl)) return [];
            return [{
              timeSec,
              dataUrl,
              ...(Number.isFinite(Number(frame.changeScore)) ? { changeScore: Number(frame.changeScore) } : {}),
              ...(Number.isFinite(Number(frame.brightness)) ? { brightness: Number(frame.brightness) } : {}),
            }];
          })
        : [];
      const result = await directPressEdit({
        words,
        style,
        duration: job.plan.duration,
        detectedBoundaries: times(req.body?.detectedBoundaries),
        audioPeaks: times(req.body?.audioPeaks),
        frames,
        preferredModel: text(req.body?.model, 80) || undefined,
      });

      const current = await store.getJob(req.userId, job.id);
      if (!current) return res.status(404).json({ error: 'Press not found.' });
      if (current.bundle?.clipVideoId) return res.status(409).json({ error: 'This press already has its reel.' });
      if (current.renderVideoId !== job.renderVideoId || current.steps.find((step) => step.id === 'reel')?.state !== job.steps.find((step) => step.id === 'reel')?.state) {
        return res.status(409).json({ error: 'This press changed while the director was thinking. Read it again and retry.' });
      }
      const updated = await store.patchJob(req.userId, job.id, { director: result });
      if (!updated) return res.status(404).json({ error: 'Press not found.' });
      res.json({ success: true, data: updated });
    } finally {
      mutatingMagicRenders.delete(job.id);
    }
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to direct this press.') });
  }
});

router.post('/:id/render', renderPressLimiter, async (req, res) => {
  try {
    const job = await store.getJob(req.userId, req.params.id);
    if (!job) return res.status(404).json({ error: 'Press not found.' });
    if (job.bundle?.clipVideoId) return res.status(409).json({ error: 'This press already has its reel.' });
    if (magicRenders.has(job.id)) return res.status(409).json({ error: 'The server is already rendering this press.' });
    if (mutatingMagicRenders.has(job.id) || reconcilingRenders.has(job.id)) {
      return res.status(409).json({ error: 'This press is already being prepared or recovered. Try again in a moment.' });
    }
    mutatingMagicRenders.add(job.id);
    try {
      const style = pressStyle(job.styleId);
      if (!style) return res.status(422).json({ error: 'This press uses an edit style that is no longer available.' });
      const source = await db.getVideo(job.sourceVideoId, req.userId);
      if (!source) return res.status(404).json({ error: 'The recording this press came from is not in your vault.' });
      if (source.status !== 'ready') return res.status(409).json({ error: 'The source recording is not ready to render.' });
      if (source.media_available === false || !mediaStore.localClipPath(source.file_url)) {
        return res.status(410).json({ error: 'The source recording has no file on this server. Re-upload it before rendering.' });
      }
      if (!sourceFileMatchesRow(source)) {
        return res.status(422).json({ error: 'The source recording no longer matches its vault row. Re-upload it before rendering.' });
      }
      if (Number(source.duration) > 0 && job.plan.span.end > Number(source.duration) + 0.1) {
        return res.status(422).json({ error: 'The source recording is shorter than this press span. Re-upload or transcribe it again.' });
      }
      if (!hasCutEngine()) {
        return res.status(503).json({ error: 'This server has no reel encoder installed. The browser encoder is still available.' });
      }

      const project = sanitizeMagicProject({
        project: req.body?.project,
        duration: job.plan.duration,
        sourceVideoId: source.id,
        sourceUrl: source.file_url,
        sourceSpan: job.plan.span,
        look: style.look,
      });
      if (!project) {
        return res.status(422).json({ error: 'That edit plan is not a valid contiguous cut from this press. Prepare the reel again.' });
      }
      const sourceIsPressOutput = pressOutputIds(await store.listJobs(req.userId)).has(source.id);
      const renderProject = sourceIsPressOutput
        ? {
            ...project,
            tracks: project.tracks.map((track) => track.type === 'text' ? { ...track, clips: [] } : track),
          }
        : project;
      const srcPath = await mediaStore.ensureLocalCopy(source.file_url);
      if (!srcPath) {
        return res.status(410).json({ error: 'The source file is not on this server, so the reel cannot be rendered here.' });
      }

      const current = await store.getJob(req.userId, job.id);
      if (!current) return res.status(404).json({ error: 'Press not found.' });
      if (current.bundle?.clipVideoId) return res.status(409).json({ error: 'This press already has its reel.' });
      const currentReel = current.steps.find((step) => step.id === 'reel');
      const originalReel = job.steps.find((step) => step.id === 'reel');
      if (current.renderVideoId !== job.renderVideoId || currentReel?.state !== originalReel?.state || current.updatedAt !== job.updatedAt) {
        return res.status(409).json({ error: 'This press changed while its render was being prepared. Read it again and retry.' });
      }

      const videoId = newMagicRenderId();
      const fileUrl = `/uploads/${videoId}.mp4`;
      const outPath = mediaStore.localClipPath(fileUrl);
      if (!outPath) return res.status(500).json({ error: 'The reel could not be started.' });
      const detectedBoundaries = Array.isArray(req.body?.detectedBoundaries)
        ? req.body.detectedBoundaries.filter((value: unknown) =>
            typeof value === 'number' && Number.isFinite(value) && value > 0 && value < job.plan.duration
          ).slice(0, 80)
        : [];

      // Reserve without yielding after the final persisted-state check.
      if (magicRenders.has(job.id)) return res.status(409).json({ error: 'The server is already rendering this press.' });
      if (reconcilingRenders.has(job.id)) {
        return res.status(409).json({ error: 'This press is recovering its previous render. Try again in a moment.' });
      }
      if (magicRenderCount(req.userId) >= MAX_MAGIC_RENDERS) {
        return res.status(429).json({ error: `You already have ${MAX_MAGIC_RENDERS} renders running. Let one finish before asking for another.` });
      }
      magicRenders.set(job.id, { videoId, userId: req.userId, startedAt: Date.now(), fraction: 0 });
      let row: Awaited<ReturnType<typeof db.createVideo>>;
      try {
        row = await db.createVideo({
          id: videoId,
          user_id: req.userId,
          title: `${job.sourceTitle} · ${style.label}`.slice(0, 200),
          file_url: fileUrl,
          duration: job.plan.duration,
          file_size: 0,
          aspect_ratio: '9:16',
          status: 'processing',
        });
      } catch (err) {
        magicRenders.delete(job.id);
        throw err;
      }

      let running: PressJob | null;
      try {
        running = await store.patchJob(req.userId, job.id, {
          steps: [{ id: 'reel', state: 'running', detail: 'Rendering on the server · 0%' }],
          renderVideoId: videoId,
        });
      } catch (err) {
        magicRenders.delete(job.id);
        await db.updateVideoStatus(videoId, 'failed', { file_size: 0 }, req.userId).catch(() => undefined);
        throw err;
      }
      if (!running) {
        magicRenders.delete(job.id);
        await db.updateVideoStatus(videoId, 'failed', { file_size: 0 }, req.userId).catch(() => undefined);
        return res.status(404).json({ error: 'Press not found.' });
      }

      void runMagicRender({ job, project: renderProject, videoId, fileUrl, outPath, srcPath });
      res.status(202).json({
        success: true,
        data: {
          video: row,
          job: running,
          shotCount: project.tracks.find((track) => track.type === 'video')?.clips.length ?? 0,
          detectedShotCount: detectedBoundaries.length + 1,
        },
      });
    } finally {
      mutatingMagicRenders.delete(job.id);
    }
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to start the server render.') });
  }
});

export default router;
