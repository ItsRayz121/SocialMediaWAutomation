import { countFor, PLATFORMS, publishText, shareLinks } from '@autopilot/core';
import { Copy, Send, Share2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, type Channel, type Draft, type PlatformId, type QueuedPost } from '../lib/api';
import { HelpTip } from './HelpTip';
import { useToast } from './Toast';

/** yyyy-MM-ddTHH:mm in local time, for <input type="datetime-local">. */
function localInput(t: number) {
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

export function PublishSheet({ draft, beforeSend, onDone, onWrite, writing }: {
  draft: Draft; beforeSend: () => Promise<void>; onDone: () => void; onWrite: () => Promise<string | null>; writing: boolean;
}) {
  const toast = useToast();
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState(() => localInput(Date.now() + 3_600_000));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); // shown in the sheet: a toast sits behind it
  useEffect(() => { api<{ channels: Channel[] }>('/api/channels').then((r) => {
    setChannels(r.channels);
    if (r.channels.length === 1 && !problem(r.channels[0]!.platform)) setPicked([r.channels[0]!.id]); // only one place to post
  }).catch(() => setChannels([])); }, []);

  const problem = (p: PlatformId) => {
    const t = publishText(p, draft.variants, draft.platforms);
    return t && countFor(p, t.text) > PLATFORMS[p].limit ? 'Too long' : null;
  };
  // A channel with no text of its own sends another written version: name that one.
  const textSource = (p: PlatformId): PlatformId => publishText(p, draft.variants, draft.platforms)?.from ?? p;
  const written = draft.platforms.some((p) => (draft.variants[p] ?? '').trim());
  const toggle = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));

  async function send() {
    const at = later ? new Date(when).getTime() : null;
    if (later && (!Number.isFinite(at) || at! < Date.now())) { setError('Pick a time in the future.'); return; }
    setError('');
    setBusy(true);
    try {
      await beforeSend();
      const r = await api<{ posts: QueuedPost[] }>(`/api/drafts/${draft.id}/publish`, { method: 'POST', json: { channelIds: picked, at } });
      const sent = r.posts.filter((p) => p.status === 'sent').length;
      const failed = r.posts.filter((p) => p.status === 'failed');
      if (later) toast(`Scheduled for ${new Date(at!).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`);
      else if (failed.length) toast(`${failed[0]!.channelLabel ?? 'A channel'}: ${failed[0]!.error ?? 'failed'}`, true);
      else toast(sent ? `Posted to ${sent} channel${sent > 1 ? 's' : ''}.` : 'Queued. It retries shortly.');
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not publish.');
    } finally {
      setBusy(false);
    }
  }

  const firstUrl = (t: string) => t.match(/https?:\/\/[^\s]+/)?.[0];
  async function copy(p: PlatformId) {
    await navigator.clipboard.writeText(draft.variants[p] ?? '');
    toast('Copied.');
  }
  async function nativeShare(p: PlatformId) {
    try { await navigator.share({ text: draft.variants[p] ?? '' }); } catch { /* closed */ }
  }

  if (!written) {
    return (
      <div className="stack">
        <p><strong>The post isn't written yet.</strong> {draft.sourceTitle ? 'Only the source is ready.' : 'Add your text first.'}</p>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={writing} onClick={async () => { setError(''); setError((await onWrite()) ?? ''); }}><Sparkles aria-hidden />{writing ? 'Writing…' : 'Write it now'}</button>
      </div>
    );
  }

  return (
    <div className="stack">
      <section className="stack-sm" aria-labelledby="pub-ch">
        <h3 id="pub-ch" className="field-label">Channels</h3>
        {channels === null ? <p className="muted small" aria-busy="true">Loading…</p> : channels.length === 0 ? (
          <p className="small muted">No channels yet. <Link to="/channels">Add one</Link>, or share by hand below.</p>
        ) : (
          <div>
            {channels.map((ch) => {
              const why = problem(ch.platform);
              return (
                <label key={ch.id} className="check-row">
                  <input type="checkbox" checked={picked.includes(ch.id)} disabled={!!why} onChange={() => toggle(ch.id)} />
                  <span className="grow"><strong>{ch.label}</strong><span className="small muted"> · {PLATFORMS[textSource(ch.platform)].name.split(' ')[0]} text</span></span>
                  {why && <span className="small over">{why}</span>}
                </label>
              );
            })}
          </div>
        )}
      </section>

      {channels && channels.length > 0 && (
        <>
          <div className="seg" role="tablist" aria-label="When">
            <button role="tab" aria-selected={!later} onClick={() => setLater(false)}>Now</button>
            <button role="tab" aria-selected={later} onClick={() => setLater(true)}>Later</button>
          </div>
          {later && (
            <label className="field">
              <span className="field-label">Date and time</span>
              <input className="input" type="datetime-local" value={when} min={localInput(Date.now())} onChange={(e) => setWhen(e.target.value)} />
            </label>
          )}
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="row">
            <span className="spacer" />
            <button className="btn btn-primary" onClick={send} disabled={busy || picked.length === 0}><Send aria-hidden />{busy ? 'Sending…' : later ? 'Schedule' : 'Post now'}</button>
          </div>
        </>
      )}

      <section className="stack-sm" aria-labelledby="pub-share">
        <h3 id="pub-share" className="field-label row">Share by hand <HelpTip label="Share by hand">Opens each site with your text filled in. Nothing is posted for you.</HelpTip></h3>
        {draft.platforms.filter((p) => (draft.variants[p] ?? '').trim()).map((p) => {
          const text = draft.variants[p]!;
          const link = shareLinks(text, firstUrl(text) ?? draft.sourceUrl ?? undefined)[p];
          return (
            <div key={p} className="row row-wrap">
              <span className="grow"><strong>{PLATFORMS[p].name.split(' ')[0]}</strong></span>
              {link && <a className="btn btn-quiet btn-sm" href={link} target="_blank" rel="noopener noreferrer"><Share2 aria-hidden />Open</a>}
              {'share' in navigator && <button className="btn btn-ghost btn-sm" onClick={() => nativeShare(p)}>Share</button>}
              <button className="btn btn-ghost btn-sm" onClick={() => copy(p)}><Copy aria-hidden />Copy</button>
            </div>
          );
        })}
      </section>
    </div>
  );
}
