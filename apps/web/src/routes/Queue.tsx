import { CalendarClock, ExternalLink, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useToast } from '../components/Toast';
import { api, type QueuedPost } from '../lib/api';

type View = 'upcoming' | 'sent' | 'failed';
const VIEWS: { id: View; label: string }[] = [{ id: 'upcoming', label: 'Upcoming' }, { id: 'sent', label: 'Sent' }, { id: 'failed', label: 'Failed' }];

const dayKey = (t: number) => new Date(t).toDateString();
function dayLabel(t: number) {
  const d = new Date(t);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export function Queue() {
  const toast = useToast();
  const [posts, setPosts] = useState<QueuedPost[] | null>(null);
  const [view, setView] = useState<View>('upcoming');
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api<{ posts: QueuedPost[] }>('/api/posts').then((r) => setPosts(r.posts));
  useEffect(() => { void load(); }, []);

  const shown = useMemo(() => {
    const list = (posts ?? []).filter((p) => (view === 'upcoming' ? p.status === 'queued' || p.status === 'sending' : p.status === view));
    return view === 'upcoming' ? list.sort((a, b) => a.scheduledAt - b.scheduledAt) : list.sort((a, b) => b.updatedAt - a.updatedAt);
  }, [posts, view]);
  const groups = useMemo(() => {
    const g: { key: string; label: string; items: QueuedPost[] }[] = [];
    for (const p of shown) {
      const t = view === 'upcoming' ? p.scheduledAt : p.updatedAt;
      const last = g[g.length - 1];
      if (last?.key === dayKey(t)) last.items.push(p);
      else g.push({ key: dayKey(t), label: dayLabel(t), items: [p] });
    }
    return g;
  }, [shown, view]);
  const failedCount = (posts ?? []).filter((p) => p.status === 'failed').length;

  async function act(p: QueuedPost, action: 'cancel' | 'retry') {
    setBusy(p.id);
    try {
      const r = await api<QueuedPost | { ok: true }>(`/api/posts/${p.id}/${action}`, { method: 'POST', json: {} });
      toast(action === 'cancel' ? 'Canceled.' : 'status' in r && r.status === 'sent' ? 'Posted.' : 'Retry failed.', action === 'retry' && !('status' in r && r.status === 'sent'));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    } finally {
      setBusy(null);
      void load();
    }
  }

  return (
    <>
      <div className="page-head"><h1>Queue</h1></div>
      <div className="seg" role="tablist" aria-label="Posts">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} onClick={() => setView(v.id)}>
            {v.label}{v.id === 'failed' && failedCount > 0 && <span className="count-badge num">{failedCount}</span>}
          </button>
        ))}
      </div>
      {posts === null ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : groups.length === 0 ? (
        <div className="panel empty">
          <CalendarClock aria-hidden />
          <p>{view === 'upcoming' ? 'Nothing scheduled.' : view === 'sent' ? 'Nothing sent in the last 30 days.' : 'No failed posts.'}</p>
          {view === 'upcoming' && <Link className="btn btn-quiet" to="/studio">Open Studio</Link>}
        </div>
      ) : (
        <div className="stack">
          {groups.map((g) => (
            <section key={g.key} aria-label={g.label}>
              <h2 className="day-head">{g.label}</h2>
              <ul className="list panel">
                {g.items.map((p) => (
                  <li key={p.id} className="list-row q-row">
                    <span className="q-time num">{time(view === 'upcoming' ? p.scheduledAt : p.updatedAt)}</span>
                    <div className="list-main">
                      <div className="list-title">{p.channelLabel}</div>
                      <Link className="list-sub q-text" to={`/studio/${p.draftId}`}>{p.text}</Link>
                      {p.status === 'failed' && p.error && <p className="field-error">{p.error}</p>}
                      {p.status === 'queued' && p.attempts > 0 && <p className="small muted">Retrying after an error</p>}
                    </div>
                    {p.status === 'queued' && <button className="btn btn-ghost btn-icon" onClick={() => act(p, 'cancel')} disabled={busy === p.id} aria-label="Cancel post"><X aria-hidden /></button>}
                    {p.status === 'failed' && <button className="btn btn-ghost btn-icon" onClick={() => act(p, 'retry')} disabled={busy === p.id} aria-label="Retry post"><RotateCcw aria-hidden /></button>}
                    {p.status === 'sent' && p.resultUrl && <a className="btn btn-ghost btn-icon" href={p.resultUrl} target="_blank" rel="noopener noreferrer" aria-label="Open post"><ExternalLink aria-hidden /></a>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
