import { Icon } from '@/lib/icons';
import { MAGIC_STATION, PHASES, STATION_BY_ID, UTILITY_STATIONS, type StationId } from '@/lib/bench';
import { useDisplayProfile } from '@/lib/store';

/**
 * The sidebar, laid out like an editor's bin: one primary action on top (Magic Click), then the
 * workspace grouped by what the creator is doing. The active item carries the playhead mark.
 */
export function Spine({
  station,
  onStation,
}: {
  station: StationId;
  onStation: (id: StationId) => void;
}) {
  const profile = useDisplayProfile();
  const magicOn = station === MAGIC_STATION.id;

  return (
    <aside data-tour="spine" className="kt-side hidden w-[232px] shrink-0 flex-col bg-app lg:flex">
      <div className="flex h-[56px] items-center gap-2.5 px-4">
        <span className="kt-logo grid h-[26px] w-[26px] place-items-center rounded-[7px] text-[13px] font-bold">K</span>
        <span className="text-[14px] font-semibold tracking-[-0.01em] text-ink">KontentOS</span>
        <Icon name="expand_more" size={16} className="text-ink-dim" />
      </div>

      <div className="px-3 pt-3">
        <button
          type="button"
          onClick={() => onStation(MAGIC_STATION.id)}
          aria-current={magicOn ? 'page' : undefined}
          className={`kt-magic-btn kt-focus flex h-9 w-full items-center gap-2 rounded-[10px] px-3 text-[13px] font-semibold ${magicOn ? 'is-on' : ''}`}
        >
          <Icon name={MAGIC_STATION.icon} size={17} fill={1} />
          New reel
          <kbd className="ml-auto rounded-[4px] bg-black/15 px-1.5 text-[11px] font-semibold">M</kbd>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-3" aria-label="Main">
        {PHASES.map((phase) => (
          <div key={phase.id} className="mt-4">
            <div className="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-dim" title={phase.note}>
              {phase.label}
            </div>
            {phase.stations.map((s) => (
              <NavItem key={s.id} id={s.id} active={station === s.id} onStation={onStation} />
            ))}
          </div>
        ))}
      </nav>

      <div className="border-t border-line px-3 py-2.5">
        {UTILITY_STATIONS.map((s) => (
          <NavItem key={s.id} id={s.id} active={station === s.id} onStation={onStation} />
        ))}
        <button
          type="button"
          onClick={() => onStation('settings')}
          aria-label={`Account settings for ${profile.name}`}
          className="kt-focus mt-1.5 flex w-full items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left transition-colors hover:bg-surface-2"
        >
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-3 text-[11.5px] font-semibold text-ink">
            {profile.initials || '·'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-ink">{profile.name}</span>
            <span className="block text-[11.5px] text-ink-dim">Free plan</span>
          </span>
          <Icon name="unfold_more" size={16} className="text-ink-dim" />
        </button>
      </div>
    </aside>
  );
}

function NavItem({ id, active, onStation }: { id: StationId; active: boolean; onStation: (id: StationId) => void }) {
  const meta = STATION_BY_ID[id];
  return (
    <button
      type="button"
      onClick={() => onStation(id)}
      data-active={active}
      aria-current={active ? 'page' : undefined}
      title={meta.hint}
      className={`kt-nav-item kt-focus group flex h-[34px] w-full items-center gap-2.5 rounded-[9px] px-2.5 text-[13px] transition-colors ${
        active ? 'bg-surface-3 font-medium text-ink' : 'text-ink-muted hover:bg-surface-2 hover:text-ink'
      }`}
    >
      <Icon name={meta.icon} size={17} weight={active ? 500 : 400} className={active ? 'text-ink' : 'text-ink-dim group-hover:text-ink-muted'} />
      {meta.label}
    </button>
  );
}
