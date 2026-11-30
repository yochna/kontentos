import { useMemo } from 'react';
import { Icon } from '@/lib/icons';
import { Button, Card, Eyebrow, PageHeader, PageShell, Reveal, StatusPill } from '@/components/ui';
import { useDisplayProfile, useStore } from '@/lib/store';
import { type ScreenId, navigate as go } from '@/lib/nav';
import { formatDuration, selectCut } from '@/lib/bench';

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function CommandCenter() {
  const profile = useDisplayProfile();
  const { videos, scheduled, history, activeDraft, navigate, savedIdeas } = useStore();
  const firstName = profile.name.split(' ')[0] || 'there';
  const greeting = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';

  // Dynamic Pipeline: binds to real user data and active drafts
  const dynamicPipeline = useMemo(() => {
    const hasIdeas = !!activeDraft?.idea || savedIdeas.length > 0;
    const hasVideos = videos.length > 0;
    const hasProject = !!activeDraft?.project;
    const hasScheduled = scheduled.length > 0;

    return [
      {
        phase: 'Step 1 · Ideas',
        icon: 'auto_awesome',
        title: 'Find an idea',
        headline: activeDraft?.idea
          ? activeDraft.idea.title
          : savedIdeas.length > 0
            ? `${savedIdeas.length} idea${savedIdeas.length === 1 ? '' : 's'} saved`
            : 'Nothing saved yet',
        meta: activeDraft?.idea ? '1 blueprint active' : savedIdeas.length > 0 ? 'Ready to shoot' : 'Open Ideas and generate',
        screenId: 'ideas' as ScreenId,
        done: hasIdeas,
      },
      {
        phase: 'Step 2 · Upload',
        icon: 'smart_display',
        title: 'Upload footage',
        headline: hasVideos ? `${videos.length} clip${videos.length === 1 ? '' : 's'} uploaded` : 'No footage yet',
        meta: hasVideos ? 'Ready to cut' : 'Drop a video anywhere to upload',
        screenId: 'raw-reel' as ScreenId,
        done: hasVideos,
      },
      {
        phase: 'Step 3 · Edit',
        icon: 'content_cut',
        title: 'Cut & caption',
        headline: activeDraft?.project ? 'Timeline project active' : 'No timeline saved yet',
        meta: activeDraft?.project ? `${activeDraft.project.tracks.length} tracks assembled` : 'Trims, captions, punch zooms',
        screenId: 'smart-editor' as ScreenId,
        done: hasProject,
      },
      {
        phase: 'Step 4 · Publish',
        icon: 'schedule_send',
        title: 'Schedule it',
        headline: hasScheduled ? `${scheduled.length} post${scheduled.length === 1 ? '' : 's'} queued` : 'Nothing queued',
        meta: hasScheduled ? 'Waiting on its date' : 'KontentOS holds the plan; you post it',
        screenId: 'publish-schedule' as ScreenId,
        done: hasScheduled,
      },
    ];
  }, [activeDraft, videos.length, scheduled.length, savedIdeas.length]);

  const week = useMemo(() => {
    const byDay = new Map<string, typeof scheduled>();
    for (const p of scheduled) {
      const d = new Date(p.scheduled_at);
      if (Number.isNaN(d.getTime())) continue;
      const k = dayKey(d);
      (byDay.get(k) ?? byDay.set(k, []).get(k)!).push(p);
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      const posts = (byDay.get(dayKey(d)) ?? []).slice().sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
      const first = posts[0];
      const time = first ? new Date(first.scheduled_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      const state = !first ? 'Open' : first.status === 'published' ? 'Published' : first.status === 'failed' ? 'Failed' : 'Scheduled';
      return {
        date: d.getDate(),
        day: WEEKDAYS[d.getDay()],
        today: i === 0,
        label: first ? first.video_title || 'Untitled post' : 'No posts',
        time,
        note: posts.length > 1 ? `+${posts.length - 1} more` : first ? first.platform : 'Open slot',
        state,
      };
    });
  }, [scheduled]);

  const ready = videos.filter((v) => v.status === 'ready' && v.media_available !== false);
  const reels = ready.filter((v) => v.aspect_ratio === '9:16' && /·/.test(v.title));
  const published = history.filter((h) => h.status === 'published').length;
  const recent = ready.slice(0, 8);
  const stats = [
    { label: 'Clips uploaded', value: videos.length, icon: 'video_library', to: 'raw-reel' as ScreenId },
    { label: 'Reels made', value: reels.length, icon: 'movie', to: 'content-library' as ScreenId },
    { label: 'Scheduled', value: scheduled.filter((p) => p.status !== 'published').length, icon: 'event_upcoming', to: 'calendar' as ScreenId },
    { label: 'Published', value: published, icon: 'task_alt', to: 'analytics' as ScreenId },
  ];
  const openClip = (id: string) => {
    selectCut(id);
    go('create', { videoId: id });
  };

  return (
    <PageShell className="space-y-10">
      <PageHeader
        eyebrow={`${greeting}, ${firstName}`}
        icon="waving_hand"
        title="What are we making today?"
        description="Your clips, reels and schedule in one place."
        actions={
          <>
            <Button variant="secondary" icon="upload" onClick={() => navigate('raw-reel')}>Upload</Button>
            <Button icon="auto_awesome" onClick={() => navigate('create')}>Magic Click</Button>
          </>
        }
      />

      {/* Hero action */}
      <Reveal variant="fade">
        <section className="kt-home-hero">
          <div className="kt-home-hero__copy">
            <span className="kt-home-hero__tag"><Icon name="auto_awesome" size={15} fill={1} /> Magic Click</span>
            <h2>Turn one clip into a reel, a carousel and a caption.</h2>
            <p>Jump cuts, punch-in zooms, word-by-word captions and music, done for you. Review it, then publish.</p>
            <div className="kt-home-hero__actions">
              <button type="button" className="kt-home-hero__btn" onClick={() => navigate('create')}>
                <Icon name="video_call" size={19} /> Start with a clip
              </button>
              {ready[0] && (
                <button type="button" className="kt-home-hero__link" onClick={() => openClip(ready[0].id)}>
                  or use “{ready[0].title.slice(0, 34)}{ready[0].title.length > 34 ? '…' : ''}”
                </button>
              )}
            </div>
          </div>
          <ol className="kt-home-hero__steps">
            {[
              ['upload', 'Upload', 'Any talking clip'],
              ['style', 'Pick a look', 'Six edit styles'],
              ['movie', 'Get the reel', 'Plus carousel & caption'],
              ['send', 'Publish', 'Schedule or post'],
            ].map(([icon, title, sub], i) => (
              <li key={title}>
                <span className="kt-home-hero__num">{i + 1}</span>
                <Icon name={icon} size={18} />
                <div><strong>{title}</strong><span>{sub}</span></div>
              </li>
            ))}
          </ol>
        </section>
      </Reveal>

      {/* Stats */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s, i) => (
          <Reveal key={s.label} delay={i * 60} className="h-full">
            <button type="button" onClick={() => navigate(s.to)} className="kt-focus group h-full w-full text-left">
              <Card hover className="flex h-full items-center gap-4 p-5 group-hover:border-line-strong">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-surface-2 text-ink-muted group-hover:text-primary">
                  <Icon name={s.icon} size={21} />
                </span>
                <div>
                  <div className="font-display text-[28px] font-bold leading-none tracking-[-0.03em] text-ink">{s.value}</div>
                  <div className="mt-1.5 text-[13px] font-medium text-ink-muted">{s.label}</div>
                </div>
              </Card>
            </button>
          </Reveal>
        ))}
      </section>

      {/* Recent clips */}
      <section>
        <div className="mb-4 flex items-end justify-between">
          <div>
            <h2 className="font-display text-[22px] font-bold tracking-[-0.02em] text-ink">Recent clips</h2>
            <p className="mt-1 text-[14px] text-ink-muted">Open one to turn it into a reel.</p>
          </div>
          <Button variant="ghost" size="sm" icon="grid_view" onClick={() => navigate('content-library')}>View library</Button>
        </div>
        {recent.length ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {recent.map((v) => (
              <button key={v.id} type="button" onClick={() => openClip(v.id)} className="kt-focus kt-clip group text-left">
                <div className="kt-clip__frame">
                  <video src={`${v.file_url}#t=0.5`} muted playsInline preload="metadata" />
                  <span className="kt-clip__time">{formatDuration(v.duration)}</span>
                  {/·/.test(v.title) && <span className="kt-clip__badge">Reel</span>}
                  <span className="kt-clip__play"><Icon name="auto_awesome" size={18} fill={1} /></span>
                </div>
                <div className="mt-2.5 truncate text-[14px] font-semibold text-ink group-hover:text-primary">{v.title}</div>
                <div className="text-[12.5px] text-ink-dim">{new Date(v.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}{v.aspect_ratio ? ` · ${v.aspect_ratio}` : ''}</div>
              </button>
            ))}
          </div>
        ) : (
          <button type="button" onClick={() => navigate('create')} className="kt-focus w-full rounded-card border border-dashed border-line-strong bg-surface p-10 text-center hover:border-primary">
            <Icon name="video_call" size={28} className="text-primary" />
            <div className="mt-2 font-semibold text-ink">No clips yet</div>
            <div className="text-[13.5px] text-ink-muted">Upload your first video and Magic Click will edit it.</div>
          </button>
        )}
      </section>

      {/* Pipeline */}
      <section>
        <Reveal variant="fade">
          <div className="flex items-end justify-between mb-4">
            <div>
              <h2 className="font-display text-[22px] font-bold tracking-[-0.02em] text-ink">Your workflow</h2>
              <p className="text-[14px] text-ink-muted mt-1">Pick up where you left off.</p>
            </div>
            <span className="text-[13px] text-ink-dim">Idea → Upload → Edit → Publish</span>
          </div>
        </Reveal>
        {/* Travelling light along the workflow spine — the four phases below are one continuous run. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {dynamicPipeline.map((p, i) => (
            <Reveal key={p.phase} delay={i * 80} className="h-full">
              <button
                onClick={() => navigate(p.screenId)}
                className="w-full h-full text-left kt-focus group"
              >
                <Card hover className="p-5 h-full flex flex-col gap-3 group-hover:border-primary/50">
                  <div className="flex items-center justify-between">
                    <Eyebrow>{p.phase}</Eyebrow>
                    <span className={`kt-grow grid place-items-center w-8 h-8 rounded-btn transition-all duration-200 ${
                      p.done ? 'bg-primary text-on-primary' : 'bg-primary-soft text-primary group-hover:bg-primary group-hover:text-on-primary'
                    }`}>
                      <Icon name={p.done ? 'check' : p.icon} size={17} />
                    </span>
                  </div>
                  <div>
                    <div className="text-[12px] text-ink-dim">{p.title}</div>
                    <div className="font-semibold text-ink leading-snug mt-0.5 line-clamp-1 group-hover:text-primary transition-colors">
                      {p.headline}
                    </div>
                  </div>
                  <div className="text-[12px] text-ink-muted mt-auto flex items-center gap-1.5">
                    <Icon name={p.done ? 'task_alt' : 'bolt'} size={14} className={p.done ? 'text-success' : 'text-ink-dim'} />
                    {p.meta}
                  </div>
                </Card>
              </button>
            </Reveal>
          ))}
        </div>
      </section>

      {/* Week strip */}
      <section>
        <Reveal variant="fade">
          <div className="flex items-end justify-between mb-4">
            <div>
              <h2 className="font-display text-[22px] font-bold tracking-[-0.02em] text-ink">This week</h2>
              <p className="text-[14px] text-ink-muted mt-1">What’s scheduled and which days are still open.</p>
            </div>
            <Button variant="ghost" size="sm" icon="calendar_today" onClick={() => navigate('calendar')}>
              Open calendar
            </Button>
          </div>
        </Reveal>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {week.map((d, i) => (
            <Reveal key={`${d.day}-${d.date}`} delay={i * 60} variant="left" className="h-full">
              <button
                onClick={() => navigate(d.state === 'Open' ? 'publish-schedule' : 'calendar')}
                className="w-full h-full text-left kt-focus group"
              >
                <Card
                  hover
                  className={`p-3 h-full group-hover:border-primary/50 ${
                    d.today ? 'ring-2 ring-primary border-transparent' : ''
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-ink-muted">{d.day}</span>
                    <span className={`text-[12px] font-semibold ${d.today ? 'text-primary' : 'text-ink-dim'}`}>{d.date}</span>
                  </div>
                  <div className="mt-2 min-h-[46px]">
                    <div className="text-[12.5px] font-semibold text-ink truncate group-hover:text-primary transition-colors">{d.label}</div>
                    <div className="text-[11px] text-ink-dim truncate">{d.time || d.note}</div>
                  </div>
                  <div className="mt-1">
                    <StatusPill
                      tone={d.state === 'Published' ? 'primary' : d.state === 'Scheduled' ? 'tertiary' : d.state === 'Open' ? 'neutral' : 'secondary'}
                      pulse={d.state === 'Scheduled'}
                    >
                      {d.state}
                    </StatusPill>
                  </div>
                </Card>
              </button>
            </Reveal>
          ))}
        </div>
      </section>
    </PageShell>
  );
}
