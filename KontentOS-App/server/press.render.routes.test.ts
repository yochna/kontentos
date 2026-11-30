import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ render: vi.fn() }));
const engine = vi.hoisted(() => ({ available: true }));
const director = vi.hoisted(() => ({ direct: vi.fn() }));

vi.mock('./pressDirector.js', () => ({ directPressEdit: director.direct }));
vi.mock('./magicRender.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./magicRender.js')>();
  return { ...actual, renderMagicTimeline: native.render };
});
vi.mock('./mediaCut.js', () => ({ hasCutEngine: vi.fn(() => engine.available) }));

import { attachSession, createAuthRouter, requireUser, SESSION_COOKIE } from './auth.js';
import * as db from './db.js';
import * as mediaStore from './mediaStore.js';
import * as pressStore from './pressStore.js';
import pressRouter from './routes/press.js';
import { srtTimestamp } from '../src/lib/captionFiles.js';
import { pressSteps, type PressJob } from '../src/lib/press.js';

const dataDir = path.join(os.tmpdir(), 'kontentos-vitest-db', 'press-native-render-routes');
process.env.KONTENTOS_DATA_DIR = dataDir;

let server: Server;
let base = '';
let shared: { cookie: string | null; userId: string };
const createdFiles = new Set<string>();
const PASSWORD = 'a-creator-sized-passphrase';
const SENTENCES = [
  'Why does most content flop? Stop publishing first drafts.',
  'Here is the mistake I made for two years and called it growth.',
  'I shipped forty posts and got three replies back.',
  'Actually the problem was the hook, never the idea.',
  'So we rewrote only the first line for a month.',
  'The reach doubled without changing anything else.',
  'Never judge a piece by how it felt to write it.',
  'The number that matters is how many people stayed.',
  'That is the whole lesson: the idea is not the bottleneck.',
  'The first seven seconds are the bottleneck.',
  'Fix the opening and the rest of the film gets to breathe.',
  'Publishing a draft is a decision, not a milestone.',
];

function timedCues() {
  return SENTENCES.map((text, i) => ({
    id: i + 1,
    start: srtTimestamp(i * 5),
    end: srtTimestamp((i + 1) * 5),
    text,
  }));
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(attachSession);
  app.use('/api/auth', createAuthRouter());
  app.use('/api', requireUser);
  app.use('/api/press', pressRouter);
  return app;
}

beforeAll(async () => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.GEMINI_API_KEY = '';
  process.env.MEDIA_ENDPOINT = '';
  process.env.MEDIA_BUCKET = '';
  process.env.MEDIA_ACCESS_KEY_ID = '';
  process.env.MEDIA_SECRET_ACCESS_KEY = '';
  mediaStore.resetMediaClient();
  server = buildApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  shared = await signup('press-native-shared@test.example');
});

beforeEach(() => {
  native.render.mockReset();
  engine.available = true;
  director.direct.mockReset();
  director.direct.mockResolvedValue({
    status: 'fallback', modelUsed: 'local', rationale: 'Local direction.', plan: null,
    reason: 'No AI engine is configured on this server.', createdAt: new Date().toISOString(),
  });
});

afterAll(() => {
  server.close();
  for (const file of createdFiles) fs.rmSync(file, { force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function call(method: 'GET' | 'POST', route: string, body?: unknown, cookie?: string | null) {
  return fetch(base + route, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(res: Response): Promise<any> {
  return res.json() as any;
}

async function dataOf(res: Response): Promise<any> {
  return (await json(res)).data;
}

async function signup(email: string) {
  const res = await call('POST', '/api/auth/signup', {
    email, full_name: 'Render Fixture', password: PASSWORD,
  });
  const body = await json(res);
  const raw = res.headers.getSetCookie().find((value) => value.startsWith(`${SESSION_COOKIE}=`));
  return { cookie: raw ? raw.split(';')[0] : null, userId: body.data.id as string };
}

async function seedSource(userId: string, withBytes = true) {
  const id = `vid_${crypto.randomUUID()}`;
  const fileUrl = `/uploads/${id}.mp4`;
  const source = await db.createVideo({
    id,
    user_id: userId,
    title: 'Native render source',
    file_url: fileUrl,
    file_size: 4096,
    duration: 60,
    aspect_ratio: '16:9',
    status: 'ready',
  });
  await db.saveSubtitles({
    video_id: id,
    srt_content: '',
    vtt_content: '',
    transcript_text: SENTENCES.join(' '),
    language: 'English',
    segments: timedCues(),
  }, userId);
  if (withBytes) {
    const file = path.join(process.cwd(), 'uploads', `${id}.mp4`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(4096, 0x41));
    createdFiles.add(file);
  }
  return source;
}

async function startJob(cookie: string | null, sourceId: string): Promise<PressJob> {
  const res = await call('POST', '/api/press', { videoId: sourceId, style: 'hook' }, cookie);
  expect(res.status).toBe(200);
  return dataOf(res) as Promise<PressJob>;
}

async function seedStoredJob(userId: string, source: Awaited<ReturnType<typeof seedSource>>): Promise<PressJob> {
  return pressStore.createJob({
    userId,
    styleId: 'hook',
    sourceVideoId: source.id,
    sourceTitle: source.title,
    plan: {
      span: { start: 0, end: 30 },
      duration: 30,
      targetAspect: '9:16',
      source: {
        videoId: source.id,
        fileUrl: source.file_url ?? '',
        fileSize: source.file_size ?? 0,
        duration: source.duration ?? 30,
        aspectRatio: source.aspect_ratio ?? '16:9',
      },
      shortened: false,
      look: 'bold',
      edit: 'punch',
    },
    steps: pressSteps().map((step) => step.id === 'reel' ? step : { ...step, state: 'done', detail: 'Ready' }),
  });
}

async function readUntilWritten(cookie: string | null, id: string): Promise<PressJob> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const job = await dataOf(await call('GET', `/api/press/${id}`, undefined, cookie)) as PressJob;
    if (!job.steps.some((step) => step.id !== 'reel' && (step.state === 'waiting' || step.state === 'running'))) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('the press writing never finished');
}

async function seedInterruptedOutput(userId: string, job: PressJob, status: 'processing' | 'ready', withBytes: boolean) {
  const videoId = `vid_${crypto.randomUUID()}`;
  const fileUrl = `/uploads/${videoId}.mp4`;
  const outputPath = path.join(process.cwd(), 'uploads', `${videoId}.mp4`);
  if (withBytes) fs.writeFileSync(outputPath, Buffer.alloc(2048, 4));
  createdFiles.add(outputPath);
  await db.createVideo({
    id: videoId,
    user_id: userId,
    title: 'Interrupted reel',
    file_url: fileUrl,
    file_size: withBytes ? 2048 : 0,
    duration: job.plan.duration,
    aspect_ratio: '9:16',
    status,
  });
  await pressStore.patchJob(userId, job.id, {
    steps: [{ id: 'reel', state: 'running', detail: 'Rendering on the server · 40%' }],
    renderVideoId: videoId,
  });
  return { videoId, fileUrl, outputPath };
}

function validProject(job: PressJob) {
  const half = job.plan.duration / 2;
  const clip = (index: number, start: number, duration: number) => ({
    id: `shot_${index}`,
    name: `Shot ${index + 1}`,
    type: 'video' as const,
    sourceFileId: job.sourceVideoId,
    sourceUrl: job.plan.source.fileUrl,
    speedMultiplier: 1,
    startOnTimeline: start,
    duration,
    sourceStartOffset: job.plan.span.start + start,
    keyframes: [
      { timeOffset: 0, scale: 1, position: { x: 0, y: 0 }, easing: 'easeInOut' as const },
      { timeOffset: duration, scale: 1.08, position: { x: 0.02, y: 0 }, easing: 'linear' as const },
    ],
    audioModifiers: { pitchShiftCents: 0, volume: 1, fadeInSec: 0, fadeOutSec: 0 },
    ...(index === 1 ? { transition: { type: 'flash' as const, durationSec: 0.16 } } : {}),
  });
  return {
    schemaVersion: '1.0.0' as const,
    projectMetadata: { totalDuration: job.plan.duration },
    globalAudioTracks: { bgmVolume: 0, duckingEnabled: false },
    tracks: [{
      id: 'video', name: 'Video', type: 'video' as const, isMuted: false, isLocked: false, zIndex: 10,
      clips: [clip(0, 0, half), clip(1, half, half)],
    }],
  };
}

function projectWithText(job: PressJob) {
  const project = validProject(job);
  return {
    ...project,
    tracks: [...project.tracks, {
      id: 'text', name: 'Text', type: 'text' as const, isMuted: true, isLocked: false, zIndex: 20,
      clips: [{
        id: 'caption_1', name: 'Caption', type: 'text' as const,
        startOnTimeline: 0, duration: 2, sourceStartOffset: 0, content: 'Open with the real words',
        style: {
          fontSize: 56, colorHex: '#FFFFFF', activeWordColorHex: '#FFE066', strokeColorHex: '#000000',
          strokeWidth: 4, position: 'bottom' as const, animation: 'karaoke' as const,
          words: [
            { word: 'Open', start: 0, end: 0.4 },
            { word: 'with', start: 0.4, end: 0.8 },
            { word: 'the', start: 0.8, end: 1.2 },
            { word: 'real', start: 1.2, end: 1.6 },
            { word: 'words', start: 1.6, end: 2 },
          ],
        },
      }],
    }],
  };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function directorResult() {
  return {
    status: 'engine' as const,
    modelUsed: 'test-director',
    rationale: 'Open on the promise, then land the proof.',
    plan: {
      version: 1 as const,
      rationale: 'Open on the promise, then land the proof.',
      pace: 'balanced' as const,
      hookWord: 0,
      payoffWord: 3,
      cutWords: [2],
      punchWords: [3],
      freezeWords: [],
      transitions: [{ wordIndex: 2, type: 'glitch' as const }],
      captionGroups: [[0, 3]] as Array<[number, number]>,
      sfx: [],
      opening: 'straight' as const,
      ending: 'hold' as const,
    },
    createdAt: '2026-11-30T00:00:00.000',
  };
}

async function waitForReel(cookie: string | null, id: string, state: 'running' | 'done' | 'failed', detail?: RegExp) {
  let last: PressJob | null = null;
  for (let attempt = 0; attempt < 250; attempt++) {
    last = await dataOf(await call('GET', `/api/press/${id}`, undefined, cookie)) as PressJob;
    const reel = last.steps.find((step) => step.id === 'reel');
    if (reel?.state === state && (!detail || detail.test(reel.detail))) return last;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`reel did not reach ${state}: ${last?.steps.find((step) => step.id === 'reel')?.detail}`);
}

describe('native Press render route', () => {
  it('reports progress, files the real output and rejects a second render', async () => {
    const { cookie, userId } = await signup('press-native-success@test.example');
    const source = await seedSource(userId);
    const sourceCaptions = await db.getSubtitles(source.id, userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const gate = deferred();
    native.render.mockImplementationOnce(async (input) => {
      input.onProgress?.(0.42);
      await gate.promise;
      fs.writeFileSync(input.outputPath, Buffer.alloc(2048, 7));
      input.onProgress?.(1);
      return { bytes: 2048 };
    });

    const started = await call('POST', `/api/press/${job.id}/render`, {
      project: validProject(job), detectedBoundaries: [4, 8],
    }, cookie);
    expect(started.status).toBe(202);
    const data = await dataOf(started);
    expect(data.video).toMatchObject({ status: 'processing', file_size: 0, aspect_ratio: '9:16' });
    expect(data.job.steps.find((step: any) => step.id === 'reel')).toMatchObject({
      state: 'running', detail: 'Rendering on the server · 0%',
    });
    expect(data.job.renderVideoId).toBe(data.video.id);
    expect(data.shotCount).toBeGreaterThan(1);
    expect(data.detectedShotCount).toBe(3);

    await waitForReel(cookie, job.id, 'running', /42%/);
    gate.resolve();
    const final = await waitForReel(cookie, job.id, 'done');
    expect(final.status).toBe('complete');
    expect(final.bundle).toMatchObject({
      clipVideoId: data.video.id, fileUrl: data.video.file_url, duration: job.plan.duration,
      bytes: 2048, aspectRatio: '9:16',
    });
    expect(final.steps.find((step) => step.id === 'reel')).toMatchObject({
      state: 'done', detail: '0:30 · 1 MB · 9:16',
    });
    const output = await db.getVideo(data.video.id, userId);
    expect(output).toMatchObject({ status: 'ready', file_size: 2048, duration: job.plan.duration, aspect_ratio: '9:16' });
    const outputPath = path.join(process.cwd(), 'uploads', `${data.video.id}.mp4`);
    createdFiles.add(outputPath);
    expect(fs.statSync(outputPath).size).toBe(2048);
    const filed = await db.getSubtitles(data.video.id, userId);
    expect(filed?.segments).toHaveLength(6);
    expect(filed?.segments?.[0]).toMatchObject({ start: '00:00:00,000', end: '00:00:05,000' });
    expect(await db.getSubtitles(source.id, userId)).toEqual(sourceCaptions);
    expect(native.render).toHaveBeenCalledTimes(1);

    const twice = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
    expect(twice.status).toBe(409);
    expect(native.render).toHaveBeenCalledTimes(1);
  });

  it('strips burned text when a previous Press output is used as the next source', async () => {
    const { cookie, userId } = await signup('press-native-reedit@test.example');
    const source = await seedSource(userId);
    const firstJob = await startJob(cookie, source.id);
    await readUntilWritten(cookie, firstJob.id);
    native.render.mockImplementation(async (input) => {
      fs.writeFileSync(input.outputPath, Buffer.alloc(1024, 9));
      return { bytes: 1024 };
    });

    const first = await call('POST', `/api/press/${firstJob.id}/render`, { project: projectWithText(firstJob) }, cookie);
    expect(first.status).toBe(202);
    const firstData = await dataOf(first);
    createdFiles.add(path.join(process.cwd(), 'uploads', `${firstData.video.id}.mp4`));
    await waitForReel(cookie, firstJob.id, 'done');
    expect(native.render.mock.calls[0][0].project.tracks.find((track: any) => track.type === 'text').clips).toHaveLength(1);

    const secondJob = await startJob(cookie, firstData.video.id);
    await readUntilWritten(cookie, secondJob.id);
    const second = await call('POST', `/api/press/${secondJob.id}/render`, { project: projectWithText(secondJob) }, cookie);
    expect(second.status).toBe(202);
    const secondData = await dataOf(second);
    createdFiles.add(path.join(process.cwd(), 'uploads', `${secondData.video.id}.mp4`));
    await waitForReel(cookie, secondJob.id, 'done');

    const rendered = native.render.mock.calls[1][0].project;
    expect(rendered.tracks.find((track: any) => track.type === 'text').clips).toEqual([]);
    expect(rendered.tracks.find((track: any) => track.type === 'video').clips.length).toBeGreaterThan(1);
  });

  it('settles a failed encode, marks its vault row failed and leaves no finished reel', async () => {
    const { cookie, userId } = await signup('press-native-failure@test.example');
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    native.render.mockRejectedValueOnce(new Error('The server render stopped.'));

    const started = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
    expect(started.status).toBe(202);
    const data = await dataOf(started);
    const final = await waitForReel(cookie, job.id, 'failed');
    expect(final.status).toBe('failed');
    expect(final.error).toBe('The server render stopped.');
    expect(final.steps.find((step) => step.id === 'reel')?.detail).toBe('The server render stopped.');
    expect(await db.getVideo(data.video.id, userId)).toMatchObject({ status: 'failed', file_size: 0 });
    const outputPath = path.join(process.cwd(), 'uploads', `${data.video.id}.mp4`);
    createdFiles.add(outputPath);
    expect(fs.existsSync(outputPath)).toBe(false);
  });

  it('fails an interrupted render after a restart and removes its partial output', async () => {
    const { cookie, userId } = await signup('press-native-restart@test.example');
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const { videoId, outputPath } = await seedInterruptedOutput(userId, job, 'processing', true);

    const listed = await dataOf(await call('GET', '/api/press', undefined, cookie)) as PressJob[];
    const recovered = listed.find((entry) => entry.id === job.id);
    expect(recovered?.status).toBe('failed');
    expect(recovered?.error).toMatch(/server restarted/i);
    expect(recovered?.steps.find((step) => step.id === 'reel')).toMatchObject({ state: 'failed' });
    expect(await db.getVideo(videoId, userId)).toMatchObject({ status: 'failed', file_size: 0 });
    expect(fs.existsSync(outputPath)).toBe(false);
    expect(native.render).not.toHaveBeenCalled();
  });

  it('files a finished render after a restart when its bytes survive', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const output = await seedInterruptedOutput(userId, job, 'ready', true);

    const recovered = await dataOf(await call('GET', `/api/press/${job.id}`, undefined, cookie)) as PressJob;
    expect(recovered.status).toBe('complete');
    expect(recovered.bundle).toMatchObject({
      clipVideoId: output.videoId, fileUrl: output.fileUrl, bytes: 2048, aspectRatio: '9:16',
    });
    expect(await db.getVideo(output.videoId, userId)).toMatchObject({ status: 'ready', file_size: 2048 });
    expect(await db.getSubtitles(output.videoId, userId)).not.toBeNull();
    expect(native.render).not.toHaveBeenCalled();
  });

  it('does not recover a ready render row whose bytes disappeared', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const output = await seedInterruptedOutput(userId, job, 'ready', false);

    const recovered = await dataOf(await call('GET', `/api/press/${job.id}`, undefined, cookie)) as PressJob;
    expect(recovered.status).toBe('failed');
    expect(recovered.error).toMatch(/server restarted/i);
    expect(recovered.bundle?.clipVideoId).toBe('');
    expect(await db.getVideo(output.videoId, userId)).toMatchObject({ status: 'failed', file_size: 0 });
    expect(await db.getSubtitles(output.videoId, userId)).toBeNull();
    expect(native.render).not.toHaveBeenCalled();
  });

  it('refuses to file a missing browser reel or settle it during recovery', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const output = await seedInterruptedOutput(userId, job, 'ready', false);

    const missing = await call('POST', `/api/press/${job.id}/reel`, { clipVideoId: output.videoId }, cookie);
    expect(missing.status).toBe(410);
    expect((await json(missing)).error).toMatch(/no file on this server/i);
    expect(await db.getSubtitles(output.videoId, userId)).toBeNull();

    const bytesGate = deferred();
    const bytesInside = deferred();
    const bytesSpy = vi.spyOn(mediaStore, 'hasClipBytes').mockImplementationOnce(async () => {
      bytesInside.resolve();
      await bytesGate.promise;
      return false;
    });
    const readRequest = call('GET', `/api/press/${job.id}`, undefined, cookie);
    try {
      await bytesInside.promise;
      const concurrent = await call('POST', `/api/press/${job.id}/reel`, { clipVideoId: output.videoId }, cookie);
      expect(concurrent.status).toBe(409);
      expect((await json(concurrent)).error).toMatch(/prepared, recovered, or filed/i);

      bytesGate.resolve();
      const recovered = await dataOf(await readRequest) as PressJob;
      expect(recovered.status).toBe('failed');
      expect(recovered.bundle?.clipVideoId).toBe('');
      expect(await db.getVideo(output.videoId, userId)).toMatchObject({ status: 'failed', file_size: 0 });
      expect(await db.getSubtitles(output.videoId, userId)).toBeNull();
    } finally {
      bytesGate.resolve();
      bytesSpy.mockRestore();
    }
  });

  it('refuses a new render while restart recovery owns the job, then allows a retry', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    await seedInterruptedOutput(userId, job, 'ready', false);
    const bytesGate = deferred();
    const bytesInside = deferred();
    const bytesSpy = vi.spyOn(mediaStore, 'hasClipBytes').mockImplementationOnce(async () => {
      bytesInside.resolve();
      await bytesGate.promise;
      return false;
    });
    native.render.mockImplementation(async (input) => {
      createdFiles.add(input.outputPath);
      fs.writeFileSync(input.outputPath, Buffer.alloc(1024, 6));
      return { bytes: 1024 };
    });

    const readRequest = call('GET', `/api/press/${job.id}`, undefined, cookie);
    try {
      await bytesInside.promise;
      const refused = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
      expect(refused.status).toBe(409);
      expect((await json(refused)).error).toMatch(/prepared or recovered/i);
      expect(native.render).not.toHaveBeenCalled();

      bytesGate.resolve();
      const recovered = await dataOf(await readRequest) as PressJob;
      expect(recovered.status).toBe('failed');
      expect(recovered.error).toMatch(/server restarted/i);

      const retry = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
      expect(retry.status).toBe(202);
      await waitForReel(cookie, job.id, 'done');
      expect(native.render).toHaveBeenCalledTimes(1);
    } finally {
      bytesGate.resolve();
      bytesSpy.mockRestore();
    }
  });

  it('refuses a vault row whose local file belongs to another row', async () => {
    const owner = await signup('press-native-poison-owner@test.example');
    const other = await signup('press-native-poison-other@test.example');
    const source = await seedSource(owner.userId);
    const foreign = await seedSource(other.userId);
    const job = await startJob(owner.cookie, source.id);
    await readUntilWritten(owner.cookie, job.id);
    await db.updateVideoStatus(source.id, undefined, { file_url: foreign.file_url }, owner.userId);

    const start = await call('POST', '/api/press', { videoId: source.id, style: 'hook' }, owner.cookie);
    expect(start.status).toBe(422);
    expect((await json(start)).error).toMatch(/does not own its local file/i);

    const render = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, owner.cookie);
    expect(render.status).toBe(422);
    expect((await json(render)).error).toMatch(/no longer matches its vault row/i);
    expect(native.render).not.toHaveBeenCalled();
  });

  it('checks ownership, source bytes, the encoder and the edit before creating an output', async () => {
    const owner = await signup('press-native-owner@test.example');
    const intruder = await signup('press-native-intruder@test.example');
    const source = await seedSource(owner.userId);
    const job = await startJob(owner.cookie, source.id);
    const project = validProject(job);

    const foreign = await call('POST', `/api/press/${job.id}/render`, { project }, intruder.cookie);
    expect(foreign.status).toBe(404);

    const invalid = structuredClone(project);
    const videos = invalid.tracks.find((track) => track.type === 'video')?.clips ?? [];
    videos[0].sourceStartOffset = -1;
    const refused = await call('POST', `/api/press/${job.id}/render`, { project: invalid }, owner.cookie);
    expect(refused.status).toBe(422);
    expect((await json(refused)).error).toMatch(/valid contiguous cut/i);

    engine.available = false;
    const noEncoder = await call('POST', `/api/press/${job.id}/render`, { project }, owner.cookie);
    expect(noEncoder.status).toBe(503);
    engine.available = true;

    const missing = await seedSource(owner.userId, false);
    const missingJob = await startJob(owner.cookie, missing.id);
    const noBytes = await call('POST', `/api/press/${missingJob.id}/render`, { project: validProject(missingJob) }, owner.cookie);
    expect(noBytes.status).toBe(410);
    expect((await json(noBytes)).error).toMatch(/not on this server/i);
    expect(native.render).not.toHaveBeenCalled();
  });

  it('allows two renders per creator, refuses a duplicate and releases both slots on completion', async () => {
    const { cookie, userId } = await signup('press-native-limit@test.example');
    const source = await seedSource(userId);
    const jobs = await Promise.all([startJob(cookie, source.id), startJob(cookie, source.id), startJob(cookie, source.id)]);
    await Promise.all(jobs.map((job) => readUntilWritten(cookie, job.id)));
    const gate = deferred();
    native.render.mockImplementation(async (input) => {
      await gate.promise;
      fs.writeFileSync(input.outputPath, Buffer.alloc(1024, 3));
      return { bytes: 1024 };
    });

    const first = await call('POST', `/api/press/${jobs[0].id}/render`, { project: validProject(jobs[0]) }, cookie);
    expect(first.status).toBe(202);
    const firstData = await dataOf(first);
    createdFiles.add(path.join(process.cwd(), 'uploads', `${firstData.video.id}.mp4`));

    const duplicate = await call('POST', `/api/press/${jobs[0].id}/render`, { project: validProject(jobs[0]) }, cookie);
    expect(duplicate.status).toBe(409);

    const second = await call('POST', `/api/press/${jobs[1].id}/render`, { project: validProject(jobs[1]) }, cookie);
    expect(second.status).toBe(202);
    const secondData = await dataOf(second);
    createdFiles.add(path.join(process.cwd(), 'uploads', `${secondData.video.id}.mp4`));

    const third = await call('POST', `/api/press/${jobs[2].id}/render`, { project: validProject(jobs[2]) }, cookie);
    expect(third.status).toBe(429);
    expect((await json(third)).error).toMatch(/2 renders running/i);
    expect(native.render).toHaveBeenCalledTimes(2);

    gate.resolve();
    await Promise.all([waitForReel(cookie, jobs[0].id, 'done'), waitForReel(cookie, jobs[1].id, 'done')]);
  });

  it('reserves only one render when duplicate requests arrive together', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const copySpy = vi.spyOn(mediaStore, 'ensureLocalCopy');
    native.render.mockImplementation(async (input) => {
      createdFiles.add(input.outputPath);
      fs.writeFileSync(input.outputPath, Buffer.alloc(1024, 5));
      return { bytes: 1024 };
    });

    try {
      const [first, second] = await Promise.all([
        call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie),
        call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie),
      ]);
      expect([first.status, second.status].sort()).toEqual([202, 409]);
      const accepted = first.status === 202 ? first : second;
      const data = await dataOf(accepted);
      expect(data.video).toMatchObject({ status: 'processing' });
      expect(copySpy).toHaveBeenCalledTimes(1);
      expect(native.render).toHaveBeenCalledTimes(1);
      await waitForReel(cookie, job.id, 'done');
      expect(native.render).toHaveBeenCalledTimes(1);
    } finally {
      copySpy.mockRestore();
    }
  });

  it('refuses a render whose press changes during preparation', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const sourcePath = path.join(process.cwd(), 'uploads', `${source.id}.mp4`);
    const copyGate = deferred();
    const copyInside = deferred();
    const copySpy = vi.spyOn(mediaStore, 'ensureLocalCopy').mockImplementationOnce(async () => {
      copyInside.resolve();
      await copyGate.promise;
      return sourcePath;
    });
    native.render.mockImplementation(async (input) => {
      createdFiles.add(input.outputPath);
      fs.writeFileSync(input.outputPath, Buffer.alloc(1024, 7));
      return { bytes: 1024 };
    });

    const request = call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
    try {
      await copyInside.promise;
      await pressStore.patchJob(userId, job.id, {
        steps: [{ id: 'reel', state: 'failed', detail: 'Recovered while preparing.' }],
      });
      copyGate.resolve();

      const refused = await request;
      expect(refused.status).toBe(409);
      expect((await json(refused)).error).toMatch(/changed while its render was being prepared/i);
      expect(copySpy).toHaveBeenCalledTimes(1);
      expect(native.render).not.toHaveBeenCalled();
      const current = await dataOf(await call('GET', `/api/press/${job.id}`, undefined, cookie)) as PressJob;
      expect(current.steps.find((step) => step.id === 'reel')).toMatchObject({
        state: 'failed', detail: 'Recovered while preparing.',
      });
    } finally {
      copyGate.resolve();
      copySpy.mockRestore();
    }
  });

  it('directs from bounded real observations and persists the result without rendering', async () => {
    const { cookie, userId } = await signup('press-director-success@test.example');
    const source = await seedSource(userId);
    const job = await startJob(cookie, source.id);
    await readUntilWritten(cookie, job.id);
    const result = directorResult();
    director.direct.mockResolvedValueOnce(result);
    const frame = 'data:image/jpeg;base64,' + 'A'.repeat(300);

    const response = await call('POST', `/api/press/${job.id}/director`, {
      frames: [
        { timeSec: 1, dataUrl: frame, brightness: 0.5 },
        { timeSec: 31, dataUrl: frame },
        { timeSec: 2, dataUrl: 'data:image/svg+xml;base64,AAAA' },
        null,
        { timeSec: 3, dataUrl: frame },
      ],
      detectedBoundaries: [-1, 0, 4, 30, '8', null, 31],
      audioPeaks: [0.5, 8, 30, 31, -2, '4'],
      model: 'm'.repeat(100),
    }, cookie);

    expect(response.status).toBe(200);
    const directed = await dataOf(response) as PressJob;
    expect(directed.plan.director).toEqual(result);
    expect(director.direct).toHaveBeenCalledTimes(1);
    const input = director.direct.mock.calls[0][0];
    expect(input.words.length).toBeGreaterThan(0);
    expect(input.words[0]).toMatchObject({ index: 0, start: 0 });
    expect(input.detectedBoundaries).toEqual([4]);
    expect(input.audioPeaks).toEqual([0.5, 8]);
    expect(input.frames).toEqual([
      { timeSec: 1, dataUrl: frame, brightness: 0.5 },
      { timeSec: 3, dataUrl: frame },
    ]);
    expect(input.preferredModel).toHaveLength(80);
    expect(native.render).not.toHaveBeenCalled();
    const reread = await dataOf(await call('GET', `/api/press/${job.id}`, undefined, cookie)) as PressJob;
    expect(reread.plan.director).toEqual(result);
  });

  it('keeps directing tenant-scoped and refuses a source row that does not own its file', async () => {
    const owner = shared;
    const intruder = await signup('press-director-intruder@test.example');
    const source = await seedSource(owner.userId);
    const foreign = await seedSource(intruder.userId);
    const job = await startJob(owner.cookie, source.id);
    await readUntilWritten(owner.cookie, job.id);

    const hidden = await call('POST', `/api/press/${job.id}/director`, {}, intruder.cookie);
    expect(hidden.status).toBe(404);
    expect(director.direct).not.toHaveBeenCalled();

    await db.updateVideoStatus(source.id, undefined, { file_url: foreign.file_url }, owner.userId);
    const poisoned = await call('POST', `/api/press/${job.id}/director`, {}, owner.cookie);
    expect(poisoned.status).toBe(422);
    expect((await json(poisoned)).error).toMatch(/no longer matches its vault row/i);
    expect(director.direct).not.toHaveBeenCalled();
  });

  it('holds the render lock while the director thinks and releases it afterward', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await seedStoredJob(userId, source);
    const gate = deferred();
    const inside = deferred();
    director.direct.mockImplementationOnce(async () => {
      inside.resolve();
      await gate.promise;
      return directorResult();
    });

    const request = call('POST', `/api/press/${job.id}/director`, {}, cookie);
    try {
      await inside.promise;
      const duplicate = await call('POST', `/api/press/${job.id}/director`, {}, cookie);
      expect(duplicate.status).toBe(409);
      const render = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
      expect(render.status).toBe(409);
      expect(native.render).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
    }

    expect((await request).status).toBe(200);
    expect(director.direct).toHaveBeenCalledTimes(1);
    native.render.mockImplementation(async (input) => {
      createdFiles.add(input.outputPath);
      fs.writeFileSync(input.outputPath, Buffer.alloc(1024, 8));
      return { bytes: 1024 };
    });
    const retry = await call('POST', `/api/press/${job.id}/render`, { project: validProject(job) }, cookie);
    expect(retry.status).toBe(202);
    await waitForReel(cookie, job.id, 'done');
  });

  it('does not save a director result after the reel state changes', async () => {
    const { cookie, userId } = shared;
    const source = await seedSource(userId);
    const job = await seedStoredJob(userId, source);
    const gate = deferred();
    const inside = deferred();
    director.direct.mockImplementationOnce(async () => {
      inside.resolve();
      await gate.promise;
      return directorResult();
    });

    const request = call('POST', `/api/press/${job.id}/director`, {}, cookie);
    try {
      await inside.promise;
      await pressStore.patchJob(userId, job.id, {
        steps: [{ id: 'reel', state: 'failed', detail: 'Changed while directing.' }],
      });
    } finally {
      gate.resolve();
    }

    const refused = await request;
    expect(refused.status).toBe(409);
    expect((await json(refused)).error).toMatch(/changed while the director was thinking/i);
    const current = await dataOf(await call('GET', `/api/press/${job.id}`, undefined, cookie)) as PressJob;
    expect(current.plan.director).toBeUndefined();
    expect(current.steps.find((step) => step.id === 'reel')).toMatchObject({
      state: 'failed', detail: 'Changed while directing.',
    });
    expect(native.render).not.toHaveBeenCalled();
  });
});
