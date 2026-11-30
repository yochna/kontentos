import { Icon } from '@/lib/icons';
import { MAGIC_STATION, PHASES, STATION_BY_ID, UTILITY_STATIONS, type StationId } from '@/lib/bench';
import { useDisplayProfile } from '@/lib/store';

/**
 * The sidebar. Magic Click is the front door, so it sits on top as the one gradient button;
 * everything else is grouped by what the creator is doing — create, edit, publish, grow.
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
    <aside data-tour="spine" className="kt-side hidden w-[232px] shrink-0 flex-col border-r border-line bg-surface/80 backdrop-blur-xl lg:flex">
      <div className="flex h-[64px] items-center gap-2.5 px-5">
        <span className="kt-logo grid h-8 w-8 place-items-center rounded-[10px] font-display text-[15px] font-extrabold text-white">K</span>
        <span className="font-display text-[17px] font-bold tracking-[-0.02em] text-ink">KontentOS</span>
      </div>

      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={() => onStation(MAGIC_STATION.id)}
          aria-current={magicOn ? 'page' : undefined}
          className={`kt-magic-btn kt-focus flex h-11 w-full items-center gap-2.5 rounded-[12px] px-3.5 text-[14.5px] font-semibold text-white ${magicOn ? 'is-on' : ''}`}
        >
          <Icon name={MAGIC_STATION.icon} size={19} fill={1} />
          {MAGIC_STATION.label}
          <span className="ml-auto rounded-full bg-white/20 px-1.5 py-0.5 text-[10.5px] font-bold tracking-wide">NEW</span>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-3" aria-label="Main">
        {PHASES.map((phase) => (
          <div key={phase.id} className="mt-3">
            <div className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-dim" title={phase.note}>
              {phase.label}
            </div>
            {phase.stations.map((s) => (
              <NavItem key={s.id} id={s.id} active={station === s.id} onStation={onStation} />
            ))}
          </div>
        ))}
      </nav>

      <div className="border-t border-line px-3 py-3">
        {UTILITY_STATIONS.map((s) => (
          <NavItem key={s.id} id={s.id} active={station === s.id} onStation={onStation} />
        ))}
        <button
          type="button"
          onClick={() => onStation('settings')}
          aria-label={`Account settings for ${profile.name}`}
          className="kt-focus mt-2 flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-surface-2"
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[var(--magic-1)] to-[var(--magic-2)] font-display text-[12.5px] font-bold text-white">
            {profile.initials || '·'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-semibold text-ink">{profile.name}</span>
            <span className="block text-[12px] text-ink-dim">Free plan</span>
          </span>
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
      className={`kt-focus group flex h-9 w-full items-center gap-2.5 rounded-[10px] px-2.5 text-[14px] transition-colors ${
        active ? 'bg-primary-soft font-semibold text-ink' : 'font-medium text-ink-muted hover:bg-surface-2 hover:text-ink'
      }`}
    >
      <Icon name={meta.icon} size={19} weight={active ? 600 : 400} fill={active ? 1 : 0} className={active ? 'text-primary' : 'text-ink-dim group-hover:text-ink-muted'} />
      {meta.label}
    </button>
  );
}
