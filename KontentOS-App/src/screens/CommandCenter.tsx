import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/lib/icons';
import { Button, PageShell } from '@/components/ui';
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
  const ref = useRef<HTMLVideoElement>(null);
  const play = () => { void ref.current?.play().catch(() => undefined); };
  const stop = () => {
    if (!ref.current) return;
    ref.current.pause();
    ref.current.currentTime = 0.5;
  };
  return (
    <button
      type="button"
      onClick={() => onOpen(video.id)}
      onMouseEnter={play}
      onMouseLeave={stop}
      onFocus={play}
      onBlur={stop}
      className="kt-bin__clip kt-focus group text-left"
    >
      <div className="kt-bin__frame">
        <video ref={ref} src={video.file_url} poster={`/api/videos/${video.id}/thumb.jpg`} muted loop playsInline preload="none" />
        <span className="kt-bin__tc kt-tc">{formatDuration(video.duration)}</span>
        <span className="kt-bin__cta"><Icon name="auto_awesome" size={15} fill={1} /> Make a reel</span>
      </div>
      <div className="mt-2.5 truncate text-[13.5px] font-medium text-ink">{video.title}</div>
      <div className="text-[12.5px] text-ink-dim">{new Date(video.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</div>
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
      <section className="kt-home-top">
        <div>
          <p className="kt-home-top__hi">{greeting}, {firstName}</p>
          <h1>What are we making today?</h1>
        </div>
        <button type="button" className="kt-quick kt-focus" onClick={() => navigate('create')}>
          <Icon name="upload" size={19} />
          <span className="kt-quick__text">Drop a video to make a reel</span>
          <kbd>M</kbd>
          <span className="kt-quick__go">New reel</span>
        </button>
        <dl className="kt-home-stats">
          <div><dt>Clips</dt><dd>{videos.length}</dd></div>
          <div><dt>Scheduled</dt><dd>{queued}</dd></div>
          <div><dt>Published</dt><dd>{published}</dd></div>
        </dl>
      </section>

      {/* Reels wall */}
      <section>
        <div className="mb-4 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">Your clips</h2>
            <p className="mt-0.5 text-[13.5px] text-ink-muted">Hover to preview. Click to turn one into a reel.</p>
          </div>
          <Button variant="ghost" size="sm" icon="grid_view" onClick={() => navigate('content-library')}>Library</Button>
        </div>
        {ready.length ? (
          <div className="kt-bin">
            {ready.slice(0, 10).map((v) => (
              <ClipTile key={v.id} video={v} onOpen={openClip} />
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => navigate('create')}
            className="kt-focus w-full rounded-card border border-dashed border-line-strong p-12 text-center hover:border-ink-dim"
          >
            <Icon name="video_call" size={26} className="text-ink-muted" />
            <div className="mt-2 font-medium text-ink">No clips yet</div>
            <div className="text-[13.5px] text-ink-muted">Upload a video and Magic Click will edit it.</div>
          </button>
        )}
      </section>

      {/* This week */}
      <section>
        <div className="mb-3 flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-ink">This week</h2>
            <p className="mt-0.5 text-[13px] text-ink-muted">Scheduled posts on a timeline. The line is now.</p>
          </div>
          <Button variant="ghost" size="sm" icon="calendar_month" onClick={() => navigate('calendar')}>Calendar</Button>
        </div>
        <WeekTimeline
          posts={scheduled}
          onOpen={(post) => (post ? navigate('calendar') : navigate('publish-schedule'))}
        />
      </section>

    </PageShell>
  );
}
