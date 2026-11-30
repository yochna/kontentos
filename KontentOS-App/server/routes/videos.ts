import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as db from '../db.js';
import * as mediaStore from '../mediaStore.js';
import { clipIdForFile } from '../mediaAccess.js';
import { safeMessage } from '../errorText.js';

const router = express.Router();

/** The states a clip row may carry — the same four the bench draws badges for. */
const VIDEO_STATUSES: string[] = ['uploading', 'processing', 'ready', 'failed'];

/**
 * Render's free disk is wiped on redeploy while the Mongo row survives, so a clip can be a record
 * of a file that no longer exists. The player would show a black rectangle; this says why instead.
 *
 * The probe is a promise, not existsSync: a bench load asks it for every clip in the library, and a
 * synchronous stat per row holds the one thread that is also serving everybody else.
 */
async function mediaExists(fileUrl?: string): Promise<boolean> {
  if (!fileUrl) return false;
  // Remote or in-browser sources (https, data:, blob:) are not files this server can stat.
  if (!fileUrl.startsWith('/uploads/')) return true;
  // The store, not the folder: with a bucket configured the bytes are in the object and the local
  // copy is only a cache that the next redeploy takes away.
  return mediaStore.hasClipBytes(fileUrl);
}

// Every query below is filtered by req.userId, which the auth gate has already verified.

// List all videos
router.get('/', async (req, res) => {
  try {
    const videos = await db.listVideos(req.userId);
    res.json({
      success: true,
      data: await Promise.all(
        videos.map(async (v) => ({ ...v, media_available: await mediaExists(v.file_url) }))
      ),
    });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to list videos') });
  }
});

// Create or register a video asset in library
router.post('/', async (req, res) => {
  try {
    // Field-by-field, not `{...req.body}`: a caller must not be able to plant arbitrary keys on
    // the stored row, and every value has to be the type the player and the ledger assume.
    const body = req.body || {};
    const asText = (value: unknown, limit: number, fallback = '') =>
      typeof value === 'string' && value.length <= limit ? value.trim() : fallback;
    const asNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
    const requestedId = asText(body.id, 200);
    const fileUrl = asText(body.file_url, 2000);
    if (fileUrl.startsWith('/uploads/')) {
      const fileName = mediaStore.clipFileName(fileUrl);
      if (!requestedId || !fileName || clipIdForFile(fileName) !== requestedId) {
        return res.status(400).json({ error: 'A local clip URL must use the id of the vault row that owns it.' });
      }
    }
    const video = await db.createVideo({
      id: requestedId || undefined,
      user_id: req.userId,
      title: asText(body.title, 200, 'Untitled recording'),
      description: asText(body.description, 4000),
      file_url: fileUrl,
      thumbnail_url: asText(body.thumbnail_url, 2000),
      duration: asNumber(body.duration),
      file_size: asNumber(body.file_size),
      aspect_ratio: asText(body.aspect_ratio, 10, '9:16'),
      status: 'uploading',
    });
    res.json({ success: true, data: video });
  } catch (err: any) {
    res.status(500).json({ error: 'Could not add that clip to your library. Please try again.' });
  }
});

// Get video by ID
router.get('/:id', async (req, res) => {
  try {
    const video = await db.getVideo(req.params.id, req.userId);
    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }
    const subtitles = await db.getSubtitles(video.id, req.userId);
    const caption = await db.getCaption(video.id, 'instagram', req.userId);

    res.json({
      success: true,
      data: {
        ...video,
        media_available: await mediaExists(video.file_url),
        subtitles,
        caption,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to get video') });
  }
});

// A JPEG poster frame for a clip, made once with FFmpeg and cached next to the uploads. Browsers do
// not reliably paint a paused <video>'s first frame, so tiles show this instead of a black box.
const THUMB_DIR = path.join(process.cwd(), 'uploads', '.thumbs');
const thumbJobs = new Map<string, Promise<string | null>>();

function makeThumb(videoId: string, fileUrl: string, duration: number): Promise<string | null> {
  const out = path.join(THUMB_DIR, `${videoId}.jpg`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  const running = thumbJobs.get(videoId);
  if (running) return running;
  const job = (async () => {
    const src = await mediaStore.ensureLocalCopy(fileUrl);
    if (!src) return null;
    await fs.promises.mkdir(THUMB_DIR, { recursive: true });
    const at = Math.min(Math.max(0.5, (duration || 2) * 0.2), 4).toFixed(2);
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', at, '-i', src, '-frames:v', '1',
        '-vf', 'scale=360:-2', '-q:v', '5', '-y', out], { stdio: 'ignore' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      child.on('error', () => { clearTimeout(timer); resolve(false); });
      child.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
    });
    return ok && fs.existsSync(out) ? out : null;
  })().finally(() => thumbJobs.delete(videoId));
  thumbJobs.set(videoId, job);
  return job;
}

router.get('/:id/thumb.jpg', async (req, res) => {
  try {
    const video = await db.getVideo(req.params.id, req.userId);
    if (!video || !video.file_url) return res.status(404).end();
    const file = await makeThumb(video.id, video.file_url, Number(video.duration) || 0);
    if (!file) return res.status(404).end();
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type('jpg').sendFile(file);
  } catch {
    res.status(500).end();
  }
});

// Inspect video specs (Instagram Reels compatibility check: 1080x1920, 9:16 aspect ratio)
router.post('/:id/inspect', async (req, res) => {
  try {
    const video = await db.getVideo(req.params.id, req.userId);
    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    // Determine Instagram compatibility
    const isVertical = video.aspect_ratio === '9:16';
    const isDurationOk = (video.duration || 0) <= 90; // Instagram Reels max recommended 90s

    const compliance = {
      isCompatible: isVertical && isDurationOk,
      aspectRatio: video.aspect_ratio || '9:16',
      targetAspectRatio: '9:16 (1080x1920)',
      isVertical,
      duration: video.duration || 0,
      maxRecommendedDuration: 90,
      fileSizeMb: video.file_size ? (video.file_size / (1024 * 1024)).toFixed(2) : 'Unknown',
      recommendations: [] as string[],
    };

    if (!isVertical) {
      compliance.recommendations.push(
        'Video is horizontal or square. Instagram Reels recommends 9:16 (1080x1920) vertical format.'
      );
    }
    if ((video.duration || 0) > 90) {
      compliance.recommendations.push(
        'Video exceeds standard 90s Reels recommendation.'
      );
    }

    res.json({
      success: true,
      data: compliance,
    });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to inspect video') });
  }
});

// Update video status or details
router.patch('/:id', async (req, res) => {
  try {
    const { status, title, description, aspectRatio, duration } = req.body;
    // Only the four states the bench can draw. A row whose status is a free string is a row no
    // filter, badge or ledger can recognise.
    if (status !== undefined && !VIDEO_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Unknown video status.' });
    }
    if ([title, description, aspectRatio, duration, status].every((v) => v === undefined)) {
      return res.status(400).json({ error: 'Nothing to update was sent.' });
    }
    // A rename is not a change of state: with no status in the body the row keeps the one it has,
    // so a clip still processing does not become ready because somebody edited its title.
    const updated = await db.updateVideoStatus(req.params.id, status, {
      title,
      description,
      aspect_ratio: aspectRatio,
      duration: duration ? Number(duration) : undefined,
    }, req.userId);
    if (!updated) {
      return res.status(404).json({ error: 'Video not found' });
    }
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to update video') });
  }
});

// Delete video and its associated media files (the stored clip goes with the record).
router.delete('/:id', async (req, res) => {
  try {
    const deleted = await db.deleteVideo(req.params.id, req.userId);
    res.json({ success: deleted, message: deleted ? 'Video deleted' : 'Video not found' });
  } catch (err: any) {
    res.status(500).json({ error: safeMessage(err, 'Failed to delete video') });
  }
});

export default router;
