import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@/lib/icons';
import { Button, PageHeader, PageShell } from '@/components/ui';
import { useDisplayProfile, useStore } from '@/lib/store';
import { navigate as go } from '@/lib/nav';
import { formatDuration, selectCut } from '@/lib/bench';
import type { ScheduledPost, Video } from '@/lib/types';

const DAY_MS = 86_400_000;
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function timecode(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '00:00:00';
  const s = Math.floor(sec);
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

/** The week as a timeline: seven day-columns, posts as clips on the track, a playhead at now. */
function WeekTimeline({ posts, onOpen }: { posts: ScheduledPost[]; onOpen: (post?: ScheduledPost) => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const start = startOfDay(new Date(now)).getTime();
  const end = start + 7 * DAY_MS;
  const days = Array.from({ length: 7 }, (_, i) => new Date(start + i * DAY_MS));
  const pct = (t: number) => ((t - start) / (end - start)) * 100;
  const inWeek = posts
    .map((p) => ({ post: p, t: new Date(p.scheduled_at).getTime() }))
    .filter((x) => Number.isFinite(x.t) && x.t >= start && x.t < end)
    .sort((a, b) => a.t - b.t);

  return (
    <div className="kt-tl">
      <div className="kt-tl__ruler" aria-hidden>
        {days.map((d, i) => (
          <div key={i} className="kt-tl__day">
            <span className={i === 0 ? 'is-today' : ''}>{i === 0 ? 'Today' : WEEKDAY.format(d)}</span>
            <span className="kt-tc">{d.getDate()}</span>
          </div>
        ))}
      </div>
      <div className="kt-tl__track" role="list" aria-label="Posts scheduled this week">
        {days.map((_, i) => (
          <button
            key={i}
            type="button"
            className="kt-tl__slot kt-focus"
            style={{ left: `${(i / 7) * 100}%`, width: `${100 / 7}%` }}
            onClick={() => onOpen()}
            aria-label={`Plan a post for ${WEEKDAY.format(days[i])} ${days[i].getDate()}`}
          />
        ))}
        {inWeek.map(({ post, t }) => (
          <button
            key={post.id}
            type="button"
            role="listitem"
            className={`kt-tl__clip kt-focus ${post.status === 'published' ? 'is-done' : ''}`}
            style={{ left: `${Math.min(97, pct(t))}%` }}
            onClick={() => onOpen(post)}
            title={`${post.video_title || 'Untitled post'} · ${post.platform} · ${TIME.format(new Date(t))}`}
          >
            <span className="truncate">{post.video_title || 'Untitled post'}</span>
            <span className="kt-tc">{TIME.format(new Date(t))}</span>
          </button>
        ))}
        {!inWeek.length && <div className="kt-tl__empty"><span>Nothing scheduled this week. Click a day to plan a post.</span></div>}
        <div className="kt-tl__playhead" style={{ left: `${pct(now)}%` }} aria-hidden>
          <span>Now</span>
        </div>
      </div>
    </div>
  );
}

function ClipTile({ video, onOpen }: { video: Video; onOpen: (id: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(video.id)} className="kt-bin__clip kt-focus group text-left">
      <div className="kt-bin__frame">
        <video src={`${video.file_url}#t=0.5`} muted playsInline preload="metadata" />
        <span className="kt-bin__tc kt-tc">{formatDuration(video.duration)}</span>
      </div>
      <div className="mt-2 truncate text-[13px] font-medium text-ink group-hover:text-primary">{video.title}</div>
      <div className="text-[12px] text-ink-dim">{video.aspect_ratio || 'Video'}</div>
    </button>
  );
}

export default function CommandCenter() {
  const profile = useDisplayProfile();
  const { videos, scheduled, history, navigate } = useStore();
  const firstName = profile.name.split(' ')[0] || 'there';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const ready = useMemo(() => videos.filter((v) => v.status === 'ready' && v.media_available !== false), [videos]);
  const featured = ready.find((v) => v.aspect_ratio === '9:16') ?? ready[0] ?? null;
  const queued = scheduled.filter((p) => p.status !== 'published').length;
  const published = history.filter((h) => h.status === 'published').length;

  const openClip = (id: string) => {
    selectCut(id);
    go('create', { videoId: id });
  };

  return (
    <PageShell className="space-y-8">
      <PageHeader
        eyebrow="Home"
        icon="space_dashboard"
        title={`${greeting}, ${firstName}`}
        description="Drop a clip to make a reel, or pick up something you already started."
        actions={
          <>
            <Button variant="secondary" icon="upload" onClick={() => navigate('raw-reel')}>Upload</Button>
          </>
        }
      />

      {/* Program monitor */}
      <section className="kt-monitor">
        <div className="kt-monitor__copy">
          <h2>Turn your next clip into a finished reel.</h2>
          <p>
            Magic Click cuts the pauses, adds zooms, word-by-word captions and music, then writes the carousel and the
            caption. You review it and publish.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <Button icon="video_call" onClick={() => navigate('create')}>Make a reel</Button>
            {featured && (
              <Button variant="secondary" icon="movie" onClick={() => openClip(featured.id)}>Use latest clip</Button>
            )}
          </div>
          <dl className="kt-monitor__meta">
            <div><dt>Clips</dt><dd>{videos.length}</dd></div>
            <div><dt>Scheduled</dt><dd>{queued}</dd></div>
            <div><dt>Published</dt><dd>{published}</dd></div>
          </dl>
        </div>

        <div className="kt-monitor__screen">
          <div className="kt-monitor__bar">
            <span className="flex items-center gap-1.5"><i className="kt-rec" aria-hidden /> Program</span>
            <span className="kt-tc">{timecode(featured?.duration)}</span>
          </div>
          <div className="kt-monitor__viewport">
            {featured ? (
              <video key={featured.id} src={featured.file_url} muted autoPlay loop playsInline />
            ) : (
              <button type="button" className="kt-monitor__drop kt-focus" onClick={() => navigate('create')}>
                <Icon name="video_call" size={26} />
                <span>Drop your first clip</span>
              </button>
            )}
            <span className="kt-monitor__safe" aria-hidden />
          </div>
          <div className="kt-monitor__title truncate">{featured ? featured.title : 'No clip yet'}</div>
        </div>
      </section>

      {/* This week */}
      <section>
        <div className="mb-3 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">This week</h2>
            <p className="mt-0.5 text-[13px] text-ink-muted">Scheduled posts on a timeline. The line is now.</p>
          </div>
          <Button variant="ghost" size="sm" icon="calendar_month" onClick={() => navigate('calendar')}>Calendar</Button>
        </div>
        <WeekTimeline
          posts={scheduled}
          onOpen={(post) => (post ? navigate('calendar') : navigate('publish-schedule'))}
        />
      </section>

      {/* Bin */}
      <section>
        <div className="mb-3 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Recent clips</h2>
            <p className="mt-0.5 text-[13px] text-ink-muted">Open one to turn it into a reel.</p>
          </div>
          <Button variant="ghost" size="sm" icon="grid_view" onClick={() => navigate('content-library')}>Library</Button>
        </div>
        {ready.length ? (
          <div className="kt-bin">
            {ready.slice(0, 6).map((v) => (
              <ClipTile key={v.id} video={v} onOpen={openClip} />
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => navigate('create')}
            className="kt-focus w-full rounded-card border border-dashed border-line-strong p-10 text-center hover:border-primary"
          >
            <Icon name="video_call" size={26} className="text-primary" />
            <div className="mt-2 font-medium text-ink">No clips yet</div>
            <div className="text-[13px] text-ink-muted">Upload a video and Magic Click will edit it.</div>
          </button>
        )}
      </section>
    </PageShell>
  );
}
