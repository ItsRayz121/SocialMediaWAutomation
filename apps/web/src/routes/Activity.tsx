import { ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { HelpTip } from '../components/HelpTip';
import { api } from '../lib/api';
import { ago } from '../lib/time';

interface Item { id: string; at: number; kind: 'setting' | 'post' | 'run'; tone: 'ok' | 'bad' | 'info'; text: string; detail?: string; url?: string }

const FILTERS = [
  { id: 'all', label: 'All' }, { id: 'post', label: 'Posts' }, { id: 'run', label: 'Rules' }, { id: 'setting', label: 'Settings' },
] as const;

/** What happened in this workspace: posts, rule runs and setting changes, newest first. */
export function Activity() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');

  const load = useCallback(async (before?: number) => {
    setBusy(true);
    try {
      const r = await api<{ items: Item[]; next: number | null }>(`/api/activity${before ? `?before=${before}` : ''}`);
      setItems((cur) => (before && cur ? [...cur, ...r.items.filter((x) => !cur.some((c) => c.id === x.id))] : r.items));
      setNext(r.next);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const shown = items?.filter((i) => filter === 'all' || i.kind === filter) ?? null;
  return (
    <>
      <div className="page-head">
        <h1>Activity <HelpTip label="Activity">Posts that went out or failed, rule runs, and changes to keys, sources and channels.</HelpTip></h1>
      </div>
      <div className="chips-row" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className="chip-btn" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
      </div>
      {!shown ? <div className="panel empty muted" aria-busy="true">Loading…</div> : shown.length === 0 ? (
        <div className="panel empty muted">Nothing here yet.</div>
      ) : (
        <ul className="panel list">
          {shown.map((i) => (
            <li key={i.id} className="list-row">
              <span className={`dot ${i.tone === 'ok' ? 'dot-ok' : i.tone === 'bad' ? 'dot-bad' : ''}`} aria-hidden />
              <div className="list-main">
                <div className="list-title" dir="auto">{i.text}</div>
                <div className="list-sub"><span className="num">{ago(i.at)}</span>{i.detail && <span className="clamp-2" dir="auto">{i.detail}</span>}</div>
              </div>
              {i.url && <a className="btn btn-ghost btn-icon" href={i.url} target="_blank" rel="noopener noreferrer" aria-label="Open post"><ExternalLink aria-hidden /></a>}
            </li>
          ))}
        </ul>
      )}
      {next && <div className="row"><span className="spacer" /><button className="btn btn-quiet" onClick={() => void load(next)} disabled={busy}>{busy ? 'Loading…' : 'Load more'}</button><span className="spacer" /></div>}
    </>
  );
}
