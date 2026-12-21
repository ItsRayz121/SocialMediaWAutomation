import { CARD_THEMES, cardSizeFor, isForwarder } from '@autopilot/core';
import { ImageUp, Search, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, type ImageProviders, type Media, type PlatformId, type SiteImages, type StockImage } from '../lib/api';
import { canvasToUpload, drawCard, saveSiteImage, shrinkFile, siteFileUrl, uploadBlob } from '../lib/image';
import { HelpTip } from './HelpTip';
import { Sheet } from './Sheet';
import { useToast } from './Toast';

type Tab = 'stock' | 'site' | 'card' | 'ai' | 'upload';
const TABS: { id: Tab; label: string }[] = [
  { id: 'stock', label: 'Stock' },
  { id: 'site', label: 'Website' },
  { id: 'card', label: 'Card' },
  { id: 'ai', label: 'AI' },
  { id: 'upload', label: 'Upload' },
];

export function ImagePicker({ open, onClose, onPicked, platform, title, sourceUrl }: {
  open: boolean; onClose: () => void; onPicked: (m: Media) => void; platform: PlatformId; title: string; sourceUrl: string | null;
}) {
  // A draft from a story starts on that story's own pictures.
  const page = sourceUrl && !isForwarder(sourceUrl) ? sourceUrl : '';
  const [tab, setTab] = useState<Tab>(page ? 'site' : 'stock');
  const [providers, setProviders] = useState<ImageProviders | null>(null);
  useEffect(() => { if (open && !providers) api<ImageProviders>('/api/images/providers').then(setProviders).catch(() => undefined); }, [open, providers]);
  const picked = (m: Media) => { onPicked(m); onClose(); };

  return (
    <Sheet open={open} onClose={onClose} title="Add image">
      <div className="seg" role="tablist" aria-label="Image source">
        {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      {tab === 'stock' && <StockTab providers={providers} title={title} onPicked={picked} />}
      {tab === 'site' && <SiteTab page={page} onPicked={picked} />}
      {tab === 'card' && <CardTab platform={platform} title={title} onPicked={picked} />}
      {tab === 'ai' && <AiTab providers={providers} title={title} onPicked={picked} />}
      {tab === 'upload' && <UploadTab onPicked={picked} />}
    </Sheet>
  );
}

function StockTab({ providers, title, onPicked }: { providers: ImageProviders | null; title: string; onPicked: (m: Media) => void }) {
  const toast = useToast();
  const [provider, setProvider] = useState('openverse');
  const [q, setQ] = useState(() => title.split(/\s+/).slice(0, 4).join(' '));
  const [images, setImages] = useState<StockImage[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const terms = providers?.stock.find((p) => p.id === provider)?.terms;

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    try {
      const r = await api<{ images: StockImage[] }>(`/api/images/stock?provider=${provider}&q=${encodeURIComponent(q.trim())}`);
      setImages(r.images);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Search failed.', true);
    } finally {
      setBusy(false);
    }
  }

  async function pick(img: StockImage) {
    setSaving(img.id);
    try {
      onPicked(await api<Media>('/api/media/stock', { method: 'POST', json: { image: img } }));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not add.', true);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="stack">
      <div className="chips-scroll" role="group" aria-label="Library">
        {(providers?.stock ?? []).map((p) => (
          <button key={p.id} className="chip-btn" aria-pressed={provider === p.id} onClick={() => { setProvider(p.id); setImages(null); }}>{p.name}</button>
        ))}
        {terms && <HelpTip label="Licence">{terms}</HelpTip>}
      </div>
      <form className="row" onSubmit={search}>
        <label className="search grow">
          <Search aria-hidden />
          <span className="sr-only">Search images</span>
          <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search photos" maxLength={100} />
        </label>
        <button className="btn btn-primary" disabled={busy || q.trim().length < 2}>{busy ? 'Searching…' : 'Search'}</button>
      </form>
      {images && images.length === 0 && <p className="muted small">Nothing found. Try other words or another library.</p>}
      {images && images.length > 0 && (
        <ul className="img-grid" aria-label="Results">
          {images.map((img) => (
            <li key={img.id}>
              <button className="img-tile" onClick={() => pick(img)} disabled={!!saving} aria-label={`Use ${img.title}`}>
                <img src={img.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />
                <span className="img-cap">{saving === img.id ? 'Adding…' : img.license}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Pictures from a web page. Opens with the story's own page already read. */
function SiteTab({ page, onPicked }: { page: string; onPicked: (m: Media) => void }) {
  const [url, setUrl] = useState(page);
  const [found, setFound] = useState<SiteImages | null>(null);
  // Sites that refuse to show their pictures elsewhere: load through our server; drop the picture if that fails too.
  const [proxied, setProxied] = useState<string[]>([]);
  const [broken, setBroken] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async (u: string) => {
    setBusy(true);
    setError('');
    setFound(null);
    setProxied([]);
    setBroken([]);
    try {
      setFound(await api<SiteImages>(`/api/images/site?url=${encodeURIComponent(u.trim())}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that page.');
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { if (page) void load(page); }, [page, load]);

  async function pick(i: SiteImages['images'][number]) {
    setSaving(i.url);
    setError('');
    try {
      onPicked(await saveSiteImage(i.url, i.alt || found!.title, found!.url));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add.');
      setSaving('');
    }
  }
  const images = found?.images.filter((i) => !broken.includes(i.url)) ?? [];

  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void load(url); }}>
        <input className="input grow" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Page address" aria-label="Page address" maxLength={2000} autoCapitalize="off" spellCheck={false} />
        <button className="btn btn-primary" disabled={busy || !url.trim()}>{busy ? 'Reading…' : 'Get images'}</button>
      </form>
      {error && <p className="field-error" role="alert">{error}</p>}
      {busy && <p className="muted small" aria-busy="true">Reading the page…</p>}
      {found && images.length === 0 && <p className="muted small">No pictures on that page. Try another one.</p>}
      {images.length > 0 && (
        <>
          <p className="small muted row">From {found!.site}<HelpTip label="Pictures from a website">These belong to the site. A credit line is added when it fits. Check you may use them, above all for ads or sales.</HelpTip></p>
          <ul className="img-grid" aria-label="Pictures on the page">
            {images.map((i) => (
              <li key={i.url}>
                <button className="img-tile" onClick={() => pick(i)} disabled={!!saving} aria-label={`Use ${i.alt || 'picture'}`}>
                  <img
                    src={proxied.includes(i.url) ? siteFileUrl(i.url) : i.url} alt="" loading="lazy" referrerPolicy="no-referrer"
                    onError={() => (proxied.includes(i.url) ? setBroken : setProxied)((l) => [...l, i.url])}
                  />
                  <span className="img-cap">{saving === i.url ? 'Adding…' : i.kind === 'main' ? 'Main picture' : i.kind === 'logo' ? 'Logo' : 'On the page'}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function CardTab({ platform, title, onPicked }: { platform: PlatformId; title: string; onPicked: (m: Media) => void }) {
  const toast = useToast();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [text, setText] = useState(title === 'Untitled' ? '' : title);
  const [kicker, setKicker] = useState('');
  const [footer, setFooter] = useState('');
  const [theme, setTheme] = useState(CARD_THEMES[0]!.id);
  const [busy, setBusy] = useState(false);
  const [w, h] = cardSizeFor(platform);

  useEffect(() => {
    if (!canvas.current) return;
    const t = CARD_THEMES.find((x) => x.id === theme)!;
    void document.fonts.ready.then(() => canvas.current && drawCard(canvas.current, { w, h, title: text || 'Your headline', kicker, footer, theme: t }));
  }, [text, kicker, footer, theme, w, h]);

  async function save() {
    setBusy(true);
    try {
      const blob = await canvasToUpload(canvas.current!);
      onPicked(await uploadBlob(blob, 'card', text));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save.', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <canvas ref={canvas} className="card-canvas" style={{ aspectRatio: `${w} / ${h}` }} role="img" aria-label="Card preview" />
      <p className="small muted num">{w} × {h}</p>
      <label className="field"><span className="field-label">Headline</span>
        <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} rows={2} />
      </label>
      <div className="row row-wrap">
        <label className="field grow"><span className="field-label">Top line</span>
          <input className="input" value={kicker} onChange={(e) => setKicker(e.target.value)} maxLength={60} placeholder="Optional" />
        </label>
        <label className="field grow"><span className="field-label">Bottom line</span>
          <input className="input" value={footer} onChange={(e) => setFooter(e.target.value)} maxLength={80} placeholder="Optional" />
        </label>
      </div>
      <div className="row row-wrap" role="group" aria-label="Colours">
        {CARD_THEMES.map((t) => (
          <button key={t.id} className="swatch" style={{ background: t.bg, color: t.ink }} aria-pressed={theme === t.id} onClick={() => setTheme(t.id)}>{t.name}</button>
        ))}
      </div>
      <div className="row"><span className="spacer" /><button className="btn btn-primary" onClick={save} disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Use card'}</button></div>
    </div>
  );
}

function AiTab({ providers, title, onPicked }: { providers: ImageProviders | null; title: string; onPicked: (m: Media) => void }) {
  const toast = useToast();
  const [subject, setSubject] = useState(title === 'Untitled' ? '' : title);
  const [styleId, setStyleId] = useState('editorial-photo');
  const [busy, setBusy] = useState(false);
  if (!providers) return <p className="muted small" aria-busy="true">Loading…</p>;
  if (!providers.ai) {
    return (
      <div className="empty stack-sm">
        <p>No image model yet.</p>
        <Link className="btn btn-quiet" to="/models">Set one in Models</Link>
      </div>
    );
  }
  const style = providers.prompts.find((p) => p.id === styleId);

  async function make() {
    setBusy(true);
    try {
      onPicked(await api<Media>('/api/media/generate', { method: 'POST', json: { subject, promptId: styleId, aspect: style?.aspect } }));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed.', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <label className="field"><span className="field-label">What it shows</span>
        <textarea className="textarea" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={400} rows={3} placeholder="A cargo ship at dawn in a quiet port" />
      </label>
      <label className="field">
        <span className="field-label row">Style <HelpTip label="Style">Each style adds a tested prompt and a list of things to avoid, like text and warped hands.</HelpTip></span>
        <select className="select" value={styleId} onChange={(e) => setStyleId(e.target.value)}>
          {providers.prompts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="row"><span className="spacer" /><button className="btn btn-primary" onClick={make} disabled={busy || subject.trim().length < 2}><Sparkles aria-hidden />{busy ? 'Making…' : 'Make image'}</button></div>
    </div>
  );
}

function UploadTab({ onPicked }: { onPicked: (m: Media) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function onFile(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    try {
      onPicked(await uploadBlob(await shrinkFile(f), 'upload', f.name.replace(/\.[a-z0-9]+$/i, '')));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed.', true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <label className="dropzone">
      <ImageUp aria-hidden />
      <span>{busy ? 'Uploading…' : 'Pick a photo'}</span>
      <span className="small muted">PNG, JPEG, WebP or GIF. Big photos are shrunk first.</span>
      <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy} onChange={(e) => onFile(e.target.files?.[0])} />
    </label>
  );
}
