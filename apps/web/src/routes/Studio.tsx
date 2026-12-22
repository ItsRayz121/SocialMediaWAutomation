import { countFor, lintText, PLATFORMS, voiceUsesEmoji } from '@autopilot/core';
import { ChevronLeft, Copy, ExternalLink, ImagePlus, PenLine, Plus, Send, Sparkles, Trash2, Undo2, Wand2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { ImagePicker } from '../components/ImagePicker';
import { PublishSheet } from '../components/PublishSheet';
import { PlatformPreview } from '../components/PlatformPreview';
import { Sheet } from '../components/Sheet';
import { SlopMeter } from '../components/SlopMeter';
import { useToast } from '../components/Toast';
import { api, ApiError, type Draft, type DraftSummary, type Media, type PlatformId, type Prompt, type Style, type Voice } from '../lib/api';
import { useSession } from '../lib/session';
import { ago } from '../lib/time';

const PICKABLE: PlatformId[] = ['x', 'linkedin', 'threads', 'bluesky', 'mastodon', 'facebook', 'instagram', 'telegram', 'reddit', 'discord', 'slack', 'whatsapp', 'youtube', 'tiktok', 'pinterest'];

// ---------- Drafts list (/studio) ----------

export function Studio() {
  const toast = useToast();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const itemId = params.get('item');
  const [drafts, setDrafts] = useState<DraftSummary[] | null>(null);
  const [deleting, setDeleting] = useState<DraftSummary | null>(null);
  const started = useRef(false);

  const create = useCallback(async (body: Record<string, unknown>) => {
    try {
      const d = await api<Draft>('/api/drafts', { method: 'POST', json: body });
      nav(`/studio/${d.id}`, { replace: !!body.itemId });
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start a draft.', true);
    }
  }, [nav, toast]);

  useEffect(() => {
    if (itemId) {
      if (!started.current) { started.current = true; void create({ itemId }); }
      return;
    }
    api<{ drafts: DraftSummary[] }>('/api/drafts').then((r) => setDrafts(r.drafts)).catch(() => setDrafts([]));
  }, [itemId, create]);

  async function remove(d: DraftSummary) {
    setDeleting(null);
    try {
      await api(`/api/drafts/${d.id}`, { method: 'DELETE' });
      setDrafts((l) => l?.filter((x) => x.id !== d.id) ?? null);
      toast('Draft deleted.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete.', true);
    }
  }

  if (itemId) return <div className="panel empty muted" aria-busy="true">Opening draft…</div>;

  return (
    <>
      <div className="page-head">
        <h1>Studio<HelpTip label="About Studio">Write a post once, adapt it for each platform, and check it reads like a person wrote it.</HelpTip></h1>
        {drafts && drafts.length > 0 && <button className="btn btn-primary" onClick={() => create({})}><Plus aria-hidden />New</button>}
      </div>
      {drafts === null ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : drafts.length === 0 ? (
        <div className="panel empty">
          <PenLine aria-hidden />
          <h2>No drafts yet</h2>
          <div className="row row-wrap" style={{ justifyContent: 'center' }}>
            <Link className="btn btn-quiet" to="/inbox">Draft from Inbox</Link>
            <button className="btn btn-primary" onClick={() => create({})}><Plus aria-hidden />Blank draft</button>
          </div>
        </div>
      ) : (
        <ul className="list panel">
          {drafts.map((d) => (
            <li key={d.id} className="row-with-action">
              <Link className="list-row list-link" to={`/studio/${d.id}`}>
                <div className="list-main">
                  <div className="list-title">{d.title}</div>
                  <div className="list-sub">
                    <span>{d.platforms.map((p) => PLATFORMS[p].name).join(', ')}</span>
                    <span className="num">{ago(d.updatedAt)}</span>
                  </div>
                </div>
              </Link>
              <button className="btn btn-ghost btn-icon row-action" onClick={() => setDeleting(d)} aria-label={`Delete ${d.title}`}><Trash2 aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      <Sheet open={!!deleting} onClose={() => setDeleting(null)} title="Delete draft?">
        {deleting && (
          <div className="stack">
            <p>All versions of <strong>{deleting.title}</strong> are deleted.</p>
            <div className="row">
              <button className="btn btn-quiet" onClick={() => setDeleting(null)}>Cancel</button>
              <span className="spacer" />
              <button className="btn btn-danger" onClick={() => remove(deleting)}>Delete draft</button>
            </div>
          </div>
        )}
      </Sheet>
    </>
  );
}

// ---------- Editor (/studio/:id) ----------

type SaveState = 'saved' | 'saving' | 'error';

export function DraftEditor() {
  const { id } = useParams();
  const toast = useToast();
  const nav = useNavigate();
  const { me } = useSession();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [style, setStyle] = useState<Style | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  // The last style picked here, kept on this device.
  const [voiceId, setVoiceId] = useState(() => localStorage.getItem('quilark.voice') ?? '');
  const pickVoice = (v: string) => { setVoiceId(v); localStorage.setItem('quilark.voice', v); };
  const voice = voices.find((v) => v.id === voiceId) ?? null;
  const [active, setActive] = useState<PlatformId>('x');
  const [save, setSave] = useState<SaveState>('saved');
  const [busy, setBusy] = useState<'gen' | 'unslop' | null>(null);
  const [undo, setUndo] = useState<{ platform: PlatformId; text: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [library, setLibrary] = useState<Record<string, Media>>({});
  const revision = useRef(0);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<Draft | null>(null);
  // Source starts collapsed on phones so the editor is in view.
  const [wide] = useState(() => window.matchMedia('(min-width: 1024px)').matches);

  useEffect(() => {
    api<Draft>(`/api/drafts/${id}`).then((d) => {
      revision.current = d.revision;
      latest.current = d;
      setDraft(d);
      setActive(d.platforms[0] ?? 'x');
    }).catch(() => nav('/studio', { replace: true }));
    api<{ library: Prompt[]; mine: Prompt[] }>('/api/prompts').then((r) => setPrompts([...r.mine, ...r.library]));
    api<Style>('/api/style').then(setStyle).catch(() => undefined);
    api<{ voices: Voice[] }>('/api/voices').then((r) => setVoices(r.voices)).catch(() => undefined);
    api<{ media: Media[] }>('/api/media').then((r) => setLibrary(Object.fromEntries(r.media.map((m) => [m.id, m])))).catch(() => undefined);
  }, [id, nav]);

  const flush = useCallback(async () => {
    const d = latest.current;
    if (!d || !dirty.current) return;
    dirty.current = false;
    setSave('saving');
    try {
      const saved = await api<Draft>(`/api/drafts/${d.id}`, {
        method: 'PATCH',
        json: { revision: revision.current, title: d.title, platforms: d.platforms, variants: d.variants, notes: d.notes, promptId: d.promptId, media: d.media },
      });
      revision.current = saved.revision;
      setSave(dirty.current ? 'saving' : 'saved');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Another tab saved first: take its version so nothing silently diverges.
        const fresh = await api<Draft>(`/api/drafts/${d.id}`);
        revision.current = fresh.revision;
        latest.current = fresh;
        setDraft(fresh);
        toast('This draft changed in another tab. Showing the latest.', true);
        setSave('saved');
      } else {
        dirty.current = true;
        setSave('error');
      }
    }
  }, [toast]);

  // Autosave: 800 ms after the last change, and when leaving the page.
  const change = useCallback((patch: Partial<Draft>) => {
    setDraft((cur) => {
      if (!cur) return cur;
      const next = { ...cur, ...patch };
      latest.current = next;
      return next;
    });
    dirty.current = true;
    setSave('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 800);
  }, [flush]);
  useEffect(() => () => { clearTimeout(timer.current); void flush(); }, [flush]);

  const text = draft?.variants[active] ?? '';
  const lint = useMemo(() => lintText(text, { platform: active, banned: style?.banned, allowEmoji: voiceUsesEmoji(voice) }), [text, active, style, voice]);
  const count = countFor(active, text);
  const limit = PLATFORMS[active].limit;
  const promptId = draft?.promptId ?? 'news-summary';
  const usable = prompts.filter((p) => p.platforms.includes('any') || p.platforms.includes(active));

  const setText = (t: string, platform = active) => change({ variants: { ...latest.current!.variants, [platform]: t } });

  function togglePlatform(p: PlatformId) {
    const cur = latest.current!.platforms;
    if (cur.includes(p)) {
      if (cur.length === 1) return;
      const next = cur.filter((x) => x !== p);
      change({ platforms: next });
      if (active === p) setActive(next[0]!);
    } else {
      change({ platforms: [...cur, p] });
      setActive(p);
    }
  }

  /** Writes the active platform's text. Returns the error, if any, so the Publish sheet can show it. */
  async function generate(): Promise<string | null> {
    setBusy('gen');
    try {
      const r = await api<{ text: string; used: { model: string } }>(`/api/drafts/${id}/generate`, { method: 'POST', json: { platform: active, promptId, voiceId: voice?.id } });
      setUndo({ platform: active, text });
      setText(r.text);
      toast(`Written with ${r.used.model}.`);
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Generation failed.';
      toast(msg, true);
      return msg;
    } finally {
      setBusy(null);
    }
  }

  async function unslop() {
    setBusy('unslop');
    try {
      const r = await api<{ text: string; before: number; after: number }>(`/api/drafts/${id}/rewrite`, { method: 'POST', json: { platform: active, text, voiceId: voice?.id } });
      setUndo({ platform: active, text });
      setText(r.text);
      toast(`Slop ${r.before} to ${r.after}.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Rewrite failed.', true);
    } finally {
      setBusy(null);
    }
  }

  function copyToEmpty() {
    const v = { ...latest.current!.variants };
    let n = 0;
    for (const p of latest.current!.platforms) if (p !== active && !v[p]?.trim()) { v[p] = text; n++; }
    change({ variants: v });
    toast(n ? `Copied to ${n} platform${n > 1 ? 's' : ''}.` : 'Other platforms already have text.');
  }

  const attached = (draft?.media ?? []).map((m) => library[m]).filter((m): m is Media => !!m);
  function addMedia(m: Media) {
    setLibrary((l) => ({ ...l, [m.id]: m }));
    const cur = latest.current!.media ?? [];
    if (cur.length >= 4) { toast('Up to 4 images.', true); return; }
    change({ media: [...cur, m.id] });
  }
  const removeMedia = (mid: string) => change({ media: (latest.current!.media ?? []).filter((x) => x !== mid) });

  if (!draft) return <div className="panel empty muted" aria-busy="true">Loading…</div>;

  return (
    <div className="studio">
      <div className="studio-top">
        <Link to="/studio" className="btn btn-ghost btn-icon" aria-label="All drafts"><ChevronLeft aria-hidden /></Link>
        <input className="title-input" value={draft.title} onChange={(e) => change({ title: e.target.value })} aria-label="Draft title" maxLength={200} />
        <span className={`save-state ${save}`} role="status">{save === 'saving' ? 'Saving…' : save === 'error' ? 'Not saved' : 'Saved'}</span>
        <button className="btn btn-primary btn-sm" onClick={() => setPublishing(true)}><Send aria-hidden />Publish</button>
      </div>

      <div className="studio-grid">
        <section className="studio-source" aria-label="Source">
          <details className="panel source-card" open={wide}>
            <summary>Source</summary>
            {draft.sourceTitle ? (
              <div className="stack-sm">
                <strong>{draft.sourceTitle}</strong>
                {draft.sourceSummary && <p className="small muted">{draft.sourceSummary}</p>}
                {draft.sourceUrl && <a className="small row link-tap" href={draft.sourceUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden className="icon-sm" />Open original</a>}
              </div>
            ) : <p className="small muted">Blank draft. Add notes below.</p>}
            <label className="field">
              <span className="field-label">Notes for the AI</span>
              <textarea className="textarea" value={draft.notes} onChange={(e) => change({ notes: e.target.value })} maxLength={4000} placeholder="Angle, facts to include, call to action" />
            </label>
          </details>
        </section>

        <section className="studio-compose" aria-label="Compose">
          <div className="chips-scroll" role="group" aria-label="Platforms">
            {PICKABLE.map((p) => (
              <button key={p} className="chip-btn" aria-pressed={draft.platforms.includes(p)} onClick={() => togglePlatform(p)}>{PLATFORMS[p].name.replace(' description', '').replace(' caption', '')}</button>
            ))}
          </div>

          {draft.platforms.length > 1 && (
            <div className="seg seg-scroll" role="tablist" aria-label="Edit platform">
              {draft.platforms.map((p) => (
                <button key={p} role="tab" aria-selected={active === p} onClick={() => setActive(p)}>
                  {PLATFORMS[p].name.split(' ')[0]}{!(draft.variants[p] ?? '').trim() && <span className="dot" aria-label="empty" />}
                </button>
              ))}
            </div>
          )}

          <div className={voices.length ? 'gen-row has-voice' : 'gen-row'}>
            <select className="select" value={promptId} onChange={(e) => change({ promptId: e.target.value })} aria-label="Prompt">
              {usable.map((p) => <option key={p.id} value={p.id}>{p.builtIn ? p.name : `${p.name} (mine)`}</option>)}
            </select>
            {voices.length > 0 && (
              <select className="select" value={voice?.id ?? ''} onChange={(e) => pickVoice(e.target.value)} aria-label="Style">
                <option value="">House style</option>
                {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
            <button className="btn btn-primary" onClick={generate} disabled={!!busy}><Sparkles aria-hidden />{busy === 'gen' ? 'Writing…' : 'Write'}</button>
          </div>

          <div className="editor">
            <textarea
              className="textarea editor-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={`Write for ${PLATFORMS[active].name}, or tap Write.`}
              aria-label={`${PLATFORMS[active].name} text`}
            />
            <div className="editor-foot">
              <span className={`num small ${count > limit ? 'over' : 'muted'}`}>{count} / {limit}</span>
              <span className="spacer" />
              {undo && undo.platform === active && <button className="btn btn-ghost btn-sm" onClick={() => { setText(undo.text); setUndo(null); }}><Undo2 aria-hidden />Undo</button>}
              {draft.platforms.length > 1 && text.trim() && <button className="btn btn-ghost btn-sm" onClick={copyToEmpty}><Copy aria-hidden />Copy to empty</button>}
              <button className="btn btn-quiet btn-sm" onClick={unslop} disabled={!!busy || !text.trim()}><Wand2 aria-hidden />{busy === 'unslop' ? 'Fixing…' : 'Unslop'}</button>
            </div>
          </div>
          <SlopMeter lint={lint} />

          <div className="stack-sm" aria-label="Images" role="group">
            <div className="media-strip">
              {attached.map((m) => (
                <div className="media-thumb" key={m.id}>
                  <img src={m.thumb} alt={m.alt} referrerPolicy="no-referrer" />
                  <button className="btn btn-ghost btn-icon" onClick={() => removeMedia(m.id)} aria-label="Remove image"><X aria-hidden /></button>
                </div>
              ))}
              {attached.length < 4 && <button className="media-add" onClick={() => setPicking(true)}><ImagePlus aria-hidden />Image</button>}
            </div>
            {attached.filter((m) => m.attribution).map((m) => <p className="media-credit" key={m.id}>{m.attribution}</p>)}
          </div>
        </section>

        <section className="studio-preview" aria-label="Preview">
          <PlatformPreview platform={active} text={text} name={me?.user.name || 'You'} image={attached[0]?.url} />
        </section>
      </div>

      <ImagePicker open={picking} onClose={() => setPicking(false)} onPicked={addMedia} platform={active} title={draft.title} sourceUrl={draft.sourceUrl} />

      <Sheet open={publishing} onClose={() => setPublishing(false)} title="Publish">
        <PublishSheet
          draft={draft}
          onWrite={generate}
          writing={busy === 'gen'}
          beforeSend={async () => { clearTimeout(timer.current); await flush(); }}
          onDone={() => { setPublishing(false); api<Draft>(`/api/drafts/${draft.id}`).then((d) => { revision.current = d.revision; latest.current = d; setDraft(d); }).catch(() => undefined); }}
        />
      </Sheet>
    </div>
  );
}
