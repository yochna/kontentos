import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/lib/icons';
import { api } from '@/lib/api';
import { PROMPT_LIBRARY } from '@/lib/promptLibrary';
import { BUILDER, hasPhrase, toggleChip, type Group } from '@/lib/promptBuilder';

/**
 * Direct the edit: a prompt the creator writes or builds from chips. Chips in the same group replace
 * each other (one font, one animation...), and what the edit will use is read back live.
 */

const FONT_CLASS: Record<string, string> = {
  retention: 'kt-montserrat', storytime: 'kt-dmserif', podcast: 'kt-inter', product: 'kt-poppins', vlog: 'kt-playfair',
  explainer: 'kt-inter', retro: 'kt-anton', hype: 'kt-bangers', minimal: 'kt-bebas', handwritten: 'kt-marker',
};

export default function PromptComposer({ prompt, onChange }: { prompt: string; onChange: (value: string) => void }) {
  const [tab, setTab] = useState<'build' | 'pro'>('build');
  const [group, setGroup] = useState(BUILDER[0].id);
  const [read, setRead] = useState<{ text: string; changes: string[] } | null>(null);
  const [open, setOpen] = useState(Boolean(prompt));
  const boxRef = useRef<HTMLTextAreaElement>(null);

  // Read the prompt back as the creator writes: what the edit will actually use.
  useEffect(() => {
    const text = prompt.trim();
    if (!text) { setRead(null); return; }
    const timer = window.setTimeout(() => {
      api.understandPrompt(text, true)
        .then((r) => setRead({ text, changes: r.changes }))
        .catch(() => undefined);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [prompt]);

  if (!open) {
    return (
      <button type="button" className="mc-direct-open" onClick={() => { setOpen(true); window.setTimeout(() => boxRef.current?.focus(), 60); }}>
        <Icon name="tune" size={17} />
        <span><strong>Direct the edit</strong> pick fonts, animations, effects and music, or use a pro prompt</span>
        <Icon name="expand_more" size={18} />
      </button>
    );
  }

  const active = BUILDER.find((g) => g.id === group) ?? BUILDER[0];
  const picked = (g: Group) => g.chips.filter((c) => hasPhrase(prompt, c.phrase)).length;
  const current = read && read.text === prompt.trim() ? read.changes : null;

  return (
    <div className="mc-composer" aria-label="Direct the edit">
      <div className="mc-composer__head">
        <span className="mc-composer__title"><Icon name="tune" size={17} /> Direct the edit</span>
        <div className="mc-seg" role="tablist" aria-label="Prompt mode">
          <button type="button" role="tab" aria-selected={tab === 'build'} className={tab === 'build' ? 'is-on' : ''} onClick={() => setTab('build')}>Build</button>
          <button type="button" role="tab" aria-selected={tab === 'pro'} className={tab === 'pro' ? 'is-on' : ''} onClick={() => setTab('pro')}>Pro prompts</button>
        </div>
        <button type="button" className="mc-composer__x" aria-label="Hide prompt" onClick={() => setOpen(false)}><Icon name="expand_less" size={18} /></button>
      </div>

      <textarea
        ref={boxRef}
        className="mc-prompt__box"
        rows={3}
        maxLength={1500}
        value={prompt}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Describe the edit, or tap the options below. e.g. Fast pace, Bangers comic font, one word at a time, bounce animation, glitch transitions, hype music."
      />

      <div className="mc-composer__read" aria-live="polite">
        {!prompt.trim() ? (
          <span className="is-dim">Leave it empty and the look you choose decides everything.</span>
        ) : current === null ? (
          <span className="is-dim">Reading your prompt…</span>
        ) : current.length ? (
          <>
            <span className="is-dim">The edit will use</span>
            {current.map((c) => <i key={c}>{c}</i>)}
          </>
        ) : (
          <span className="is-dim">Nothing here maps to an edit yet. Name a font, an animation, an effect or a pace.</span>
        )}
        {prompt && <button type="button" className="mc-composer__clear" onClick={() => onChange('')}>Clear</button>}
      </div>

      {tab === 'build' ? (
        <div className="mc-builder">
          <div className="mc-builder__groups" role="tablist" aria-label="Edit options">
            {BUILDER.map((g) => (
              <button key={g.id} type="button" role="tab" aria-selected={g.id === active.id} className={g.id === active.id ? 'is-on' : ''} onClick={() => setGroup(g.id)}>
                <Icon name={g.icon} size={15} /> {g.label}
                {picked(g) > 0 && <b>{picked(g)}</b>}
              </button>
            ))}
          </div>
          <div className="mc-builder__chips" role="group" aria-label={active.label}>
            {active.chips.map((chip) => {
              const on = hasPhrase(prompt, chip.phrase);
              return (
                <button
                  key={chip.label}
                  type="button"
                  aria-pressed={on}
                  className={`mc-bchip ${on ? 'is-on' : ''} ${chip.font ?? ''} ${chip.img ? 'mc-bchip--img' : ''}`}
                  onClick={() => onChange(toggleChip(prompt, active, chip))}
                >
                  {chip.img ? (
                    <>
                      <img src={chip.img} alt="" loading="lazy" />
                      <span>{on && <Icon name="check" size={13} />}{chip.label}</span>
                    </>
                  ) : (
                    <>
                      {on && <Icon name="check" size={14} />}
                      {chip.label}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="mc-library" role="list" aria-label="Pro prompts">
          {PROMPT_LIBRARY.map((item) => (
            <button
              type="button"
              role="listitem"
              key={item.id}
              className={`mc-pcard ${prompt === item.prompt ? 'is-on' : ''}`}
              onClick={() => { onChange(item.prompt); setTab('build'); }}
            >
              <span className={`mc-pcard__sample ${FONT_CLASS[item.id] ?? ''}`}>Aa</span>
              <strong>{item.name}</strong>
              <span className="mc-pcard__for">{item.for}</span>
              <span className="mc-pcard__tags">{item.tags.map((t) => <i key={t}>{t}</i>)}</span>
              <span className="mc-pcard__use">{prompt === item.prompt ? 'In use' : 'Use prompt'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
