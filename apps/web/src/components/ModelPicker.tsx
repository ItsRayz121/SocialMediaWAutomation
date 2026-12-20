import { ChevronDown } from 'lucide-react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export interface ModelOpt { id: string; label: string; free?: boolean }

const SHOW = 80;

/**
 * Searchable model list (WAI-ARIA combobox with a listbox popup). Type to filter by name; arrows, Enter and Escape work.
 * A name that isn't listed can still be used: some providers leave models out of their list.
 */
export function ModelPicker({ models, loading, error, value, onChange, freeOnly }: {
  models: ModelOpt[]; loading: boolean; error?: string; value: string; onChange: (id: string) => void; freeOnly: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null); // null: show the saved value, not a search
  const [active, setActive] = useState(-1); // -1: nothing highlighted yet; Enter takes the first match
  const listRef = useRef<HTMLUListElement>(null);

  const q = (query ?? '').trim().toLowerCase();
  const pool = useMemo(() => (freeOnly ? models.filter((m) => m.free) : models), [models, freeOnly]);
  const matches = useMemo(() => (q ? pool.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)) : pool), [pool, q]);
  const shown = matches.slice(0, SHOW);
  const custom = q && !models.some((m) => m.id.toLowerCase() === q) ? (query ?? '').trim() : '';
  const options = [...shown.map((m) => ({ id: m.id, label: m.label, free: m.free, custom: false })), ...(custom ? [{ id: custom, label: `Use “${custom}”`, free: undefined, custom: true }] : [])];
  const current = models.find((m) => m.id === value);

  function pick(next: string) {
    onChange(next);
    setQuery(null);
    setOpen(false);
  }
  function move(d: number) {
    if (!open) { setOpen(true); return; }
    const n = options.length;
    if (!n) return;
    const next = active < 0 ? (d > 0 ? 0 : n - 1) : (active + d + n) % n;
    setActive(next);
    listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  }
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && open && options.length) { e.preventDefault(); pick((options[active] ?? options[0])!.id); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); setQuery(null); }
  }

  const empty = loading ? 'Loading models…' : error ? error : freeOnly && models.length && !pool.length ? 'No free models on this key. Turn off Free only.' : 'No match. Type the full name to use it.';

  return (
    <div className="combo">
      <div className="combo-field">
        <input
          className="input"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 && options[active] ? `${id}-o${active}` : undefined}
          aria-label="Model"
          placeholder={loading ? 'Loading models…' : 'Search models'}
          value={query ?? value}
          onChange={(e) => { setQuery(e.target.value); setActive(-1); setOpen(true); }}
          onFocus={(e) => { setOpen(true); setActive(-1); e.currentTarget.select(); }}
          onBlur={() => { setOpen(false); setQuery(null); }}
          onKeyDown={onKey}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
        />
        <ChevronDown aria-hidden className="combo-chev" />
      </div>
      {current && current.label !== current.id && query === null && <span className="small muted combo-label">{current.label}</span>}
      {open && (
        <ul className="combo-list" id={`${id}-list`} role="listbox" ref={listRef} aria-label="Models">
          {options.length === 0 && <li className="combo-empty" role="presentation">{empty}</li>}
          {options.map((o, i) => (
            <li
              key={`${o.custom ? 'c:' : ''}${o.id}`}
              id={`${id}-o${i}`}
              role="option"
              aria-selected={o.id === value}
              className={`combo-opt${i === active ? ' is-active' : ''}`}
              onMouseDown={(e) => e.preventDefault()} // keep focus in the input so blur doesn't close first
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(o.id)}
            >
              <span className="combo-name">{o.custom ? o.label : o.id}</span>
              {o.free && <span className="chip chip-free">Free</span>}
            </li>
          ))}
          {matches.length > SHOW && <li className="combo-empty" role="presentation">{matches.length - SHOW} more. Keep typing.</li>}
        </ul>
      )}
    </div>
  );
}
