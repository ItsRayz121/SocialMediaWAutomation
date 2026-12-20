import { Bookmark, BookmarkCheck, Inbox as InboxIcon, PenLine, Search, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { SwipeItem } from '../components/SwipeItem';
import { HelpTip } from '../components/HelpTip';
import { useToast } from '../components/Toast';
import { api, type InboxItem } from '../lib/api';
import { ago } from '../lib/time';

type View = 'all' | 'saved';

export function Inbox() {
  const toast = useToast();
  const [view, setView] = useState<View>('all');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [hasSources, setHasSources] = useState<boolean | null>(null);

  const load = useCallback(async (before?: number) => {
    const qs = new URLSearchParams({ view, ...(q ? { q } : {}), ...(before ? { before: String(before) } : {}) });
    const r = await api<{ items: InboxItem[]; next: number | null }>(`/api/inbox?${qs}`);
    setItems((cur) => (before && cur ? [...cur, ...r.items] : r.items));
    setNext(r.next);
  }, [view, q]);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);
  useEffect(() => { api<{ sources: unknown[] }>('/api/sources').then((r) => setHasSources(r.sources.length > 0)).catch(() => setHasSources(true)); }, []);

  async function setState(item: InboxItem, state: 'saved' | 'dismissed' | 'none') {
    const before = items;
    // Optimistic: update now, roll back if the server says no.
    setItems((cur) => cur && (state === 'dismissed' || (view === 'saved' && state === 'none')
      ? cur.filter((i) => i.id !== item.id)
      : cur.map((i) => (i.id === item.id ? { ...i, state: state === 'none' ? null : state } : i))));
    try {
      await api(`/api/inbox/${item.id}/state`, { method: 'PUT', json: { state } });
      if (state === 'dismissed') toast('Dismissed.');
    } catch {
      setItems(before);
      toast('Could not update. Try again.', true);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>
          Inbox
          <HelpTip label="About the Inbox">New items from your sources that match your keywords. Draft one to start a post.</HelpTip>
        </h1>
      </div>

      <div className="inbox-tools">
        <div className="seg" role="tablist" aria-label="Inbox view">
          <button role="tab" aria-selected={view === 'all'} onClick={() => setView('all')}>New</button>
          <button role="tab" aria-selected={view === 'saved'} onClick={() => setView('saved')}>Saved</button>
        </div>
        <div className="search">
          <Search aria-hidden />
          <input className="input" type="search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search inbox" />
        </div>
      </div>

      {items === null ? (
        <ul className="feed" aria-busy="true">{[0, 1, 2].map((i) => <li key={i} className="feed-item skeleton" />)}</ul>
      ) : items.length === 0 ? (
        <div className="panel empty">
          <InboxIcon aria-hidden />
          {hasSources === false ? (
            <>
              <h2>Connect a source first</h2>
              <Link className="btn btn-primary" to="/sources">Browse sources</Link>
            </>
          ) : view === 'saved' ? (
            <h2>Nothing saved</h2>
          ) : (
            <>
              <h2>{q ? 'No match' : 'All caught up'}</h2>
              {!q && (
                <p className="muted row">
                  Sources are checked hourly
                  <HelpTip label="Checks">To check one now, open Sources and tap its refresh icon.</HelpTip>
                </p>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <ul className="feed">
            {items.map((i) => (
              <SwipeItem key={i.id} className="feed-item"
                onLeft={view === 'all' ? () => setState(i, 'dismissed') : undefined}
                onRight={() => setState(i, i.state === 'saved' ? 'none' : 'saved')}
                leftLabel="Dismiss" rightLabel={i.state === 'saved' ? 'Unsave' : 'Save'}>
                <div className="feed-meta">
                  <span className="feed-source">{i.source.label}</span>
                  <span className="num">{ago(i.publishedAt ?? i.sortAt)}</span>
                </div>
                <div className="feed-body">
                  <div className="feed-text">
                    <a className="feed-title" dir="auto" href={i.url} target="_blank" rel="noopener noreferrer">{i.title}</a>
                    {i.summary && <p className="feed-summary" dir="auto">{i.summary}</p>}
                  </div>
                  {i.imageUrl && <img className="feed-thumb" src={i.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
                </div>
                <div className="feed-actions">
                  <Link className="btn btn-primary btn-sm" to={`/studio?item=${encodeURIComponent(i.id)}`}><PenLine aria-hidden />Draft</Link>
                  <span className="spacer" />
                  <button className="btn btn-ghost btn-icon" aria-pressed={i.state === 'saved'} onClick={() => setState(i, i.state === 'saved' ? 'none' : 'saved')} aria-label={i.state === 'saved' ? 'Unsave' : 'Save'}>
                    {i.state === 'saved' ? <BookmarkCheck aria-hidden /> : <Bookmark aria-hidden />}
                  </button>
                  {view === 'all' && <button className="btn btn-ghost btn-icon" onClick={() => setState(i, 'dismissed')} aria-label="Dismiss"><X aria-hidden /></button>}
                </div>
              </SwipeItem>
            ))}
          </ul>
          {next && <button className="btn btn-quiet btn-block section-gap" onClick={() => load(next)}>Load more</button>}
        </>
      )}
    </>
  );
}
