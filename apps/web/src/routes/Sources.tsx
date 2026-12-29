import { isXProvider, SKIP_WORDS, topTerms, X_OWN_HOURS, X_PROVIDERS, xProvider, type XProviderId } from '@autopilot/core';
import { AtSign, Check, Globe, Newspaper, Pencil, Plus, RotateCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { CostChip } from '../components/CostChip';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { TagInput } from '../components/TagInput';
import { useToast } from '../components/Toast';
import { api, type CatalogSource, type Discovered, type MySource, type Rule } from '../lib/api';
import { ago, keywords } from '../lib/time';

type Tab = 'mine' | 'catalogue';

function Health({ s }: { s: MySource }) {
  const h = s.health;
  if (s.instant && h.ok !== false) return <span className="row"><span className="dot dot-ok" aria-hidden />Instant</span>;
  if (h.ok === null) return <span className="row"><span className="dot" aria-hidden />Waiting for first check</span>;
  if (h.ok) return <span className="row"><span className="dot dot-ok" aria-hidden />Checked {ago(h.lastFetchedAt)}</span>;
  return <span className="row health-bad"><span className="dot dot-bad" aria-hidden /><span className="health-err" title={h.error ?? undefined}>{h.error ?? 'Failed'}</span></span>;
}

const KEYWORD_HELP = 'Only items with at least one of these words reach your Inbox. Leave empty to get everything.';
const EXCLUDE_HELP = 'Items with any of these words are hidden.';

export function Sources() {
  const toast = useToast();
  const [mine, setMine] = useState<MySource[] | null>(null);
  const [xShared, setXShared] = useState<XProviderId[]>([]);
  const [tab, setTab] = useState<Tab | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingX, setAddingX] = useState(false);
  const [connecting, setConnecting] = useState<CatalogSource | null>(null);
  const [editing, setEditing] = useState<MySource | null>(null);
  const [deleting, setDeleting] = useState<MySource | null>(null);
  const [refreshing, setRefreshing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ sources: MySource[]; xShared?: XProviderId[] }>('/api/sources');
    setMine(r.sources);
    setXShared(Array.isArray(r.xShared) ? r.xShared : []);
    setTab((t) => t ?? (r.sources.length ? 'mine' : 'catalogue'));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function refresh(s: MySource) {
    setRefreshing(s.id);
    try {
      const r = await api<{ ok: boolean; added: number; error?: string }>(`/api/sources/${s.id}/refresh`, { method: 'POST', json: {} });
      toast(r.ok ? (r.added ? `${r.added} new items.` : 'No new items.') : r.error ?? 'Check failed.', !r.ok);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Check failed.', true);
    } finally {
      setRefreshing(null);
    }
  }

  async function remove(s: MySource) {
    await api(`/api/sources/${s.id}`, { method: 'DELETE' });
    setDeleting(null);
    toast('Source removed.');
    await load();
  }

  const done = async (msg: string) => {
    setAdding(false);
    setAddingX(false);
    setConnecting(null);
    setEditing(null);
    toast(msg);
    await load();
  };

  return (
    <>
      <div className="page-head">
        <h1>
          Sources
          <HelpTip label="About sources">News sites, blogs, feeds, search alerts and X accounts. New items land in your Inbox. Most sources are checked every hour.</HelpTip>
        </h1>
        <div className="row">
          <button className="btn btn-quiet" onClick={() => setAddingX(true)} disabled={!mine}><AtSign aria-hidden />X accounts</button>
          <button className="btn btn-quiet" onClick={() => setAdding(true)}><Plus aria-hidden />Add URL</button>
        </div>
      </div>

      <div className="seg" role="tablist" aria-label="Sources view">
        <button role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>Mine{mine ? <span className="num"> {mine.length}</span> : null}</button>
        <button role="tab" aria-selected={tab === 'catalogue'} onClick={() => setTab('catalogue')}>Catalogue</button>
      </div>

      {tab === 'catalogue' && <Catalogue onConnect={setConnecting} onAdded={() => done('Added. New items appear within the hour.')} />}

      {tab === 'mine' && mine && (mine.length === 0 ? (
        <div className="panel empty">
          <Newspaper aria-hidden />
          <h2>No sources yet</h2>
          <button className="btn btn-primary" onClick={() => setTab('catalogue')}><Search aria-hidden />Browse catalogue</button>
        </div>
      ) : (
        <ul className="list panel">
          {mine.map((s) => (
            <li key={s.id} className="list-row">
              <div className="list-main">
                <div className="list-title">{s.label}</div>
                <div className="list-sub">
                  <Health s={s} />
                  <span>{s.include.length ? s.include.join(', ') : 'All items'}</span>
                  {!s.enabled && <span className="chip">Paused</span>}
                </div>
              </div>
              <button className="btn btn-ghost btn-icon" onClick={() => refresh(s)} disabled={refreshing === s.id} aria-label={`Check ${s.label} now`}>
                <RotateCw aria-hidden className={refreshing === s.id ? 'spin' : undefined} />
              </button>
              <button className="btn btn-ghost btn-icon" onClick={() => setEditing(s)} aria-label={`Edit ${s.label}`}><Pencil aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => setDeleting(s)} aria-label={`Remove ${s.label}`}><Trash2 aria-hidden /></button>
            </li>
          ))}
        </ul>
      ))}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a URL">
        <AddUrl onDone={() => done('Source added.')} />
      </Sheet>
      <Sheet open={addingX} onClose={() => setAddingX(false)} title="Add X accounts">
        <AddX mine={mine ?? []} xShared={xShared} reload={async () => { setTab('mine'); await load(); }} onClose={() => setAddingX(false)} />
      </Sheet>
      <Sheet open={!!connecting} onClose={() => setConnecting(null)} title={connecting?.name ?? 'Connect'}>
        {connecting && <Connect src={connecting} onDone={() => done('Source connected.')} />}
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title="Edit source">
        {editing && <Edit s={editing} xShared={xShared} onDone={() => done('Saved.')} />}
      </Sheet>
      <Sheet open={!!deleting} onClose={() => setDeleting(null)} title="Remove source?">
        {deleting && (
          <div className="stack">
            <p><strong>{deleting.label}</strong> stops sending items. Saved items stay.</p>
            <div className="row">
              <button className="btn btn-quiet" onClick={() => setDeleting(null)}>Cancel</button>
              <span className="spacer" />
              <button className="btn btn-danger" onClick={() => remove(deleting)}>Remove</button>
            </div>
          </div>
        )}
      </Sheet>
    </>
  );
}

function Catalogue({ onConnect, onAdded }: { onConnect: (s: CatalogSource) => void; onAdded: () => void }) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState('');
  const [data, setData] = useState<{ topics: string[]; sources: CatalogSource[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [shown, setShown] = useState(40);

  useEffect(() => {
    setShown(40);
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ q, ...(topic ? { topic } : {}) });
      api<{ topics: string[]; sources: CatalogSource[] }>(`/api/catalog?${qs}`).then(setData).catch(() => setData({ topics: [], sources: [] }));
    }, 200);
    return () => clearTimeout(t);
  }, [q, topic]);

  // Searches and templates first, then the rest alphabetically.
  const list = useMemo(() => [...(data?.sources ?? [])].sort((a, b) => Number(!!b.params) - Number(!!a.params) || a.name.localeCompare(b.name)), [data]);

  async function quickAdd(s: CatalogSource) {
    setBusy(s.id);
    try {
      await api('/api/sources/connect', { method: 'POST', json: { catalogId: s.id } });
      onAdded();
      setData((d) => d && { ...d, sources: d.sources.map((x) => (x.id === s.id ? { ...x, connected: true } : x)) });
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not add.', true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <div className="search">
        <Search aria-hidden />
        <input className="input" type="search" placeholder="Search sources or topics" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search catalogue" />
      </div>
      {data && data.topics.length > 0 && (
        <div className="chips-scroll" role="group" aria-label="Topics">
          <button className="chip-btn" aria-pressed={!topic} onClick={() => setTopic('')}>All</button>
          {data.topics.map((t) => <button key={t} className="chip-btn" aria-pressed={topic === t} onClick={() => setTopic(t === topic ? '' : t)}>{t}</button>)}
        </div>
      )}
      {data === null ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : list.length === 0 ? (
        <div className="panel empty"><p className="muted">No match. Try Add URL.</p></div>
      ) : (
        <ul className="list panel">
          {list.slice(0, shown).map((s) => (
            <li key={s.id} className="list-row">
              <div className="list-main">
                <div className="list-title">{s.name}</div>
                <div className="list-sub">
                  <span>{s.topics.filter((t) => t !== 'any').slice(0, 2).join(', ')}</span>
                  {s.region && <span>{s.region}</span>}
                  {s.lang !== 'en' && s.lang !== 'any' && <span>{s.lang.toUpperCase()}</span>}
                  {s.cost !== 'free' && <CostChip cost={s.cost} />}
                </div>
              </div>
              {s.connected ? (
                <span className="added"><Check aria-hidden />Added</span>
              ) : s.params?.length || s.cost !== 'free' ? (
                <button className="btn btn-quiet" onClick={() => onConnect(s)}>Set up</button>
              ) : (
                <button className="btn btn-quiet" onClick={() => quickAdd(s)} disabled={busy === s.id} aria-label={`Add ${s.name}`}>{busy === s.id ? 'Adding…' : 'Add'}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.length > shown && <button className="btn btn-quiet btn-block" onClick={() => setShown((n) => n + 60)}>Show more <span className="muted num">{list.length - shown}</span></button>}
    </div>
  );
}

/**
 * Keywords and Hide words as tap-to-add chips. Suggestions: common words in the source's latest headlines
 * (`query` asks the server; `titles` are counted here when the source isn't saved yet) plus topic starters.
 */
function KeywordFields({ include = [], exclude = [], query, titles }: { include?: string[]; exclude?: string[]; query?: string; titles?: string[] }) {
  const [terms, setTerms] = useState<string[]>(() => (titles ? topTerms(titles) : []));
  const [seeds, setSeeds] = useState<string[]>([]);
  useEffect(() => {
    if (query === undefined) return;
    let live = true;
    api<{ terms: string[]; seeds: string[] }>(`/api/sources/terms?${query}`)
      .then((r) => { if (live) { setTerms(r.terms); setSeeds(r.seeds); } })
      .catch(() => undefined);
    return () => { live = false; };
  }, [query]);
  return (
    <>
      <Field label="Keywords" help={KEYWORD_HELP} hint="Optional. Tap a suggestion or type your own.">
        <TagInput name="include" label="Keywords" defaultValue={include} suggestions={[...terms, ...seeds]} />
      </Field>
      <Field label="Hide words" help={EXCLUDE_HELP} hint="Optional.">
        <TagInput name="exclude" label="Hide words" defaultValue={exclude} suggestions={SKIP_WORDS} />
      </Field>
    </>
  );
}

function useSubmit(fn: (f: Record<string, string>) => Promise<void>) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** `extra` adds what a button other than Save means, on top of the form's fields. */
  const run = async (form: HTMLFormElement, extra: Record<string, string> = {}) => {
    setBusy(true);
    setError('');
    try {
      await fn({ ...(Object.fromEntries(new FormData(form)) as Record<string, string>), ...extra });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    return run(e.currentTarget);
  };
  return { error, busy, onSubmit, run };
}

function Connect({ src, onDone }: { src: CatalogSource; onDone: () => void }) {
  const { error, busy, onSubmit } = useSubmit(async (f) => {
    const params = Object.fromEntries((src.params ?? []).map((p) => [p.name, f[`p_${p.name}`] ?? '']));
    await api('/api/sources/connect', { method: 'POST', json: { catalogId: src.id, params, apiKey: f.apiKey, include: keywords(f.include ?? ''), exclude: keywords(f.exclude ?? '') } });
    onDone();
  });
  return (
    <form className="stack" onSubmit={onSubmit}>
      <div className="row">
        <CostChip cost={src.cost} />
        {src.note && <HelpTip label="Terms">{src.note}</HelpTip>}
      </div>
      {src.params?.map((p) => (
        <Field key={p.name} label={p.label}>
          <input className="input" name={`p_${p.name}`} required={!p.default} defaultValue={p.default} placeholder={p.placeholder} autoCapitalize="off" spellCheck={false} />
        </Field>
      ))}
      {src.cost !== 'free' && (
        <Field label="API key" help={src.keyUrl && <>Get one at <a href={src.keyUrl} target="_blank" rel="noopener noreferrer">{new URL(src.keyUrl).hostname}</a>. It is encrypted and never shown again.</>}>
          <input className="input" name="apiKey" type="password" required autoComplete="off" spellCheck={false} autoCapitalize="off" />
        </Field>
      )}
      <KeywordFields query={`catalogId=${encodeURIComponent(src.id)}`} />
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
    </form>
  );
}

function AddUrl({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [found, setFound] = useState<Discovered | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');

  async function check(e: FormEvent) {
    e.preventDefault();
    setChecking(true);
    setCheckError('');
    setFound(null);
    try {
      setFound(await api<Discovered>('/api/sources/discover', { method: 'POST', json: { url } }));
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Could not read this address.');
    } finally {
      setChecking(false);
    }
  }

  const { error, busy, onSubmit } = useSubmit(async (f) => {
    await api('/api/sources/custom', { method: 'POST', json: { url: found!.url, kind: found!.kind, label: f.label, include: keywords(f.include ?? ''), exclude: keywords(f.exclude ?? '') } });
    onDone();
  });

  return (
    <div className="stack">
      <form className="stack" onSubmit={check}>
        <Field label="Website or feed address" help="Paste a site, blog or feed link. We look for its feed, then its sitemap.">
          <input className="input" type="url" inputMode="url" required placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} autoCapitalize="off" spellCheck={false} />
        </Field>
        {checkError && <p className="field-error" role="alert">{checkError}</p>}
        {!found && <button className="btn btn-primary btn-block" disabled={checking}>{checking ? 'Checking…' : 'Check'}</button>}
      </form>
      {found && (
        <form className="stack" onSubmit={onSubmit}>
          <div className="found">
            <div className="row"><Globe aria-hidden /><strong>{found.title || new URL(found.url).hostname}</strong><span className="chip chip-free">{found.kind === 'rss' ? 'Feed' : 'Sitemap'}</span></div>
            <ul className="found-items">{found.items.map((i) => <li key={i.url}>{i.title}</li>)}</ul>
          </div>
          <Field label="Name">
            <input className="input" name="label" defaultValue={found.title} maxLength={80} required />
          </Field>
          <KeywordFields titles={found.items.map((i) => i.title)} />
          {error && <p className="field-error" role="alert">{error}</p>}
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Add source'}</button>
        </form>
      )}
    </div>
  );
}

function Edit({ s, xShared, onDone }: { s: MySource; xShared: XProviderId[]; onDone: () => void }) {
  const [enabled, setEnabled] = useState(s.enabled);
  const reader = isXProvider(s.api) ? xProvider(s.api) : null;
  const { error, busy, onSubmit, run } = useSubmit(async (f) => {
    await api(`/api/sources/${s.id}`, { method: 'PATCH', json: { label: f.label, include: keywords(f.include ?? ''), exclude: keywords(f.exclude ?? ''), enabled, ...(f.useShared ? { useShared: true } : f.apiKey ? { apiKey: f.apiKey } : {}) } });
    onDone();
  });
  return (
    <form className="stack" onSubmit={onSubmit}>
      <Field label="Name"><input className="input" name="label" defaultValue={s.label} maxLength={80} required /></Field>
      <KeywordFields include={s.include} exclude={s.exclude} query={`id=${encodeURIComponent(s.id)}`} />
      {reader ? (
        <>
          <p className="muted small">{s.masked ? `${reader.name}, your own ${reader.keyLabel} ${s.masked}` : `${reader.name}, Quilark\u2019s shared access`}</p>
          <Field label={`Replace ${reader.keyLabel}`} hint="Optional. Used by all your accounts read this way.">
            <input className="input" name="apiKey" type="password" placeholder={s.masked ?? reader.keyLabel} autoComplete="off" spellCheck={false} />
          </Field>
          {s.masked && xShared.includes(reader.id) && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={(e) => run(e.currentTarget.form!, { useShared: '1' })}>Use Quilark&rsquo;s shared access</button>
          )}
        </>
      ) : s.masked ? (
        <Field label="Replace API key" hint="Optional.">
          <input className="input" name="apiKey" type="password" placeholder={s.masked} autoComplete="off" spellCheck={false} />
        </Field>
      ) : null}
      <label className="toggle">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span>Send items to Inbox</span>
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy}>Save</button>
    </form>
  );
}

/** One account at a time: paste, Add, paste the next. Each Add saves right away and the sheet stays open. */
function AddX({ mine, xShared: sharedWith, reload, onClose }: { mine: MySource[]; xShared: XProviderId[]; reload: () => Promise<void>; onClose: () => void }) {
  const toast = useToast();
  const savedFor = (id: XProviderId) => mine.find((s) => s.api === id && s.masked)?.masked;
  // Starts on one that already has a key, so nobody is asked for a key they don't need.
  const [provider, setProvider] = useState<XProviderId>(() => sharedWith[0] ?? X_PROVIDERS.find((x) => savedFor(x.id))?.id ?? X_PROVIDERS[0]!.id);
  const [handles, setHandles] = useState('');
  const p = xProvider(provider);
  const saved = savedFor(provider);
  const xShared = sharedWith.includes(provider);
  // 'shared' uses Quilark's token (admin-provided, no token needed); otherwise the user's saved or typed own token.
  const [useShared, setUseShared] = useState(xShared && !saved);
  const [newKey, setNewKey] = useState(!saved);
  const accounts = mine.filter((s) => isXProvider(s.api));
  // An automation limited to picked sources would never see a new account, so it is chosen here.
  const [rules, setRules] = useState<Rule[]>([]);
  const [ruleId, setRuleId] = useState('');
  useEffect(() => {
    api<{ rules: Rule[] }>('/api/automations').then((r) => {
      setRules(r.rules);
      setRuleId(r.rules.find((x) => x.enabled)?.id ?? '');
    }).catch(() => undefined);
  }, []);
  const rule = rules.find((r) => r.id === ruleId);
  function pick(id: XProviderId) {
    setProvider(id);
    setUseShared(sharedWith.includes(id) && !savedFor(id));
    setNewKey(!savedFor(id));
  }
  const { error, busy, onSubmit } = useSubmit(async (f) => {
    const r = await api<{ added: MySource[]; notFound: string[]; already: string[]; notDone: string[]; error?: string }>('/api/sources/x', {
      method: 'POST',
      json: { provider, handles, ...(ruleId ? { ruleId } : {}), ...(useShared ? { useShared: true } : newKey ? { apiKey: f.apiKey } : {}), include: keywords(f.include ?? ''), exclude: keywords(f.exclude ?? '') },
    });
    // What wasn't added stays in the box, ready to fix or retry.
    setHandles([...r.notFound, ...r.notDone].map((h) => `@${h}`).join(' '));
    if (!useShared) setNewKey(false); // the server saved it with the account
    const skipped = [...r.notFound.map((h) => `@${h} not found`), ...r.already.map((h) => `@${h} already added`)];
    if (r.notDone.length) skipped.push(`${r.error ?? 'X stopped'} Not added yet: ${r.notDone.map((h) => `@${h}`).join(', ')}`);
    if (skipped.length) toast(`${r.added.length} added. ${skipped.join(', ')}.`, true); // the list below shows what was added
    await reload().catch(() => undefined); // it is saved either way
  });
  return (
    <form className="stack" onSubmit={onSubmit}>
      <Field
        label="Read with"
        help={useShared
          ? 'Uses the key saved in Admin, within its daily limit. Posts become Inbox stories, and rules rewrite them in your words.'
          : `${p.note}${p.callUsd ? ` Each account is checked every ${X_OWN_HOURS} hours. Not run by X, so it could close. It needs only the API key: never your X password.` : ''} Posts become Inbox stories, and rules rewrite them in your words.`}
      >
        <select className="select" value={provider} onChange={(e) => pick(e.target.value as XProviderId)}>
          {X_PROVIDERS.map((x) => <option key={x.id} value={x.id}>{x.name}{sharedWith.includes(x.id) || savedFor(x.id) ? ' \u2013 ready' : ' \u2013 needs a key'}</option>)}
        </select>
      </Field>
      {useShared ? (
        <div className="row row-wrap">
          <span className="muted">No key needed.</span>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={() => { setUseShared(false); setNewKey(!saved); }}>Use my own key</button>
        </div>
      ) : saved && !newKey ? (
        <div className="row row-wrap">
          <span className="muted">Key {saved}</span>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={() => setNewKey(true)}>Use another</button>
          {xShared && <button type="button" className="btn btn-ghost" onClick={() => setUseShared(true)}>Use Quilark&rsquo;s</button>}
        </div>
      ) : (
        <>
          <Field key={provider} label={p.keyLabel} help={<>From <a href={p.keyUrl} target="_blank" rel="noopener noreferrer">{new URL(p.keyUrl).hostname}</a>. Encrypted, never shown again, shared by all your X accounts.</>}>
            <input className="input" name="apiKey" type="password" required autoComplete="off" spellCheck={false} autoCapitalize="off" />
          </Field>
          {xShared && <button type="button" className="btn btn-ghost" onClick={() => setUseShared(true)}>Use Quilark&rsquo;s key instead</button>}
        </>
      )}
      <Field label="Account link or @name" hint="Paste one, tap Add, then paste the next.">
        <input className="input" value={handles} onChange={(e) => setHandles(e.target.value)} required placeholder="x.com/name" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="done" />
      </Field>
      {rules.length > 0 && (
        <Field
          label="Send posts to"
          help="The automation that rewrites these posts and sends them to its channels. Its match words, daily limit and quiet hours apply."
          hint={rule && !rule.enabled ? 'This automation is off.' : rule?.include.length ? 'Only posts with its match words get through.' : undefined}
        >
          <select className="select" value={ruleId} onChange={(e) => setRuleId(e.target.value)}>
            {rules.map((r) => <option key={r.id} value={r.id}>{r.name}{r.enabled ? '' : ' (off)'}</option>)}
            <option value="">{rules.some((r) => r.enabled && !r.sourceIds.length) ? 'Automations that use all sources' : 'Inbox only'}</option>
          </select>
        </Field>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy}><Plus aria-hidden />{busy ? 'Adding\u2026' : accounts.length ? 'Add another account' : 'Add account'}</button>
      {accounts.length > 0 && (
        <div>
          <p className="field-label">Your X accounts <span className="num">{accounts.length}</span></p>
          <ul className="x-added" aria-live="polite">
            {accounts.map((s) => <li key={s.id}><Check aria-hidden /><span>{s.label.replace(/^X: /, '')}</span></li>)}
          </ul>
        </div>
      )}
      <details className="source-card">
        <summary>Keyword filters (optional)</summary>
        <div className="stack"><KeywordFields /></div>
      </details>
      {accounts.length > 0 && <button type="button" className="btn btn-quiet btn-block" onClick={onClose}>Done</button>}
    </form>
  );
}
