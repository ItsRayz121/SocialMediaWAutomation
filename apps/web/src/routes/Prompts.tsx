import { PLATFORMS } from '@autopilot/core';
import { Copy, Library, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { api, type PlatformId, type Prompt, type Style } from '../lib/api';
import { keywords } from '../lib/time';
import { Voices } from './Voices';

type Tab = 'library' | 'mine' | 'style';
const VARS = '{source} {source_title} {source_summary} {source_url} {platform} {platform_limits} {tone} {audience}';

// Starting point for a prompt written from scratch.
const BLANK: Prompt = {
  id: '', name: '', goal: '', platforms: ['any'], system: '',
  template: 'Write a {platform} post about {source_title}.\n\n{source_summary}\n\nLink: {source_url}\nStay within {platform_limits}. Tone: {tone}. For: {audience}.',
};

const platformsLabel = (p: Prompt) => (p.platforms.includes('any') ? 'Any platform' : p.platforms.map((x) => PLATFORMS[x as PlatformId].name).join(', '));

export function Prompts() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('library');
  const [data, setData] = useState<{ library: Prompt[]; mine: Prompt[] } | null>(null);
  const [viewing, setViewing] = useState<Prompt | null>(null);
  const [editing, setEditing] = useState<Prompt | null>(null);

  const load = useCallback(() => api<{ library: Prompt[]; mine: Prompt[] }>('/api/prompts').then(setData), []);
  useEffect(() => { void load(); }, [load]);

  async function fork(p: Prompt) {
    const created = await api<Prompt>('/api/prompts', { method: 'POST', json: { ...p, baseId: p.id, name: `${p.name} (my copy)` } });
    setViewing(null);
    await load();
    setTab('mine');
    setEditing(created);
    toast('Copied. Edit it here.');
  }

  async function remove(p: Prompt) {
    await api(`/api/prompts/${p.id}`, { method: 'DELETE' });
    setEditing(null);
    toast('Prompt deleted.');
    await load();
  }

  return (
    <>
      <div className="page-head">
        <h1>Prompts<HelpTip label="About prompts">Instructions the AI follows when it writes. Copy one to change it, or write your own. Your style applies to every prompt. Under Style you can also copy another account's style.</HelpTip></h1>
        {tab === 'mine' && data && data.mine.length > 0 && <button className="btn btn-primary" onClick={() => setEditing(BLANK)}><Plus aria-hidden />New</button>}
      </div>
      <div className="seg" role="tablist" aria-label="Prompts view">
        <button role="tab" aria-selected={tab === 'library'} onClick={() => setTab('library')}>Library</button>
        <button role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>Mine{data ? <span className="num"> {data.mine.length}</span> : null}</button>
        <button role="tab" aria-selected={tab === 'style'} onClick={() => setTab('style')}>Style</button>
      </div>

      {tab === 'style' && <div className="stack"><Voices /><StyleForm /></div>}
      {tab !== 'style' && data && (() => {
        const list = tab === 'library' ? data.library : data.mine;
        if (!list.length) {
          return (
            <div className="panel empty">
              <h2>Your prompts</h2>
              <p className="muted">None yet. How do you want to start?</p>
              <div className="choice-pair">
                <button className="choice" onClick={() => setEditing(BLANK)}><Pencil aria-hidden /><strong>Write your own</strong><span className="small muted">From a blank page</span></button>
                <button className="choice" onClick={() => setTab('library')}><Library aria-hidden /><strong>Copy one</strong><span className="small muted">From the library</span></button>
              </div>
            </div>
          );
        }
        return (
          <ul className="list panel">
            {list.map((p) => (
              <li key={p.id}>
                <button className="list-row list-link" onClick={() => (tab === 'library' ? setViewing(p) : setEditing(p))}>
                  <div className="list-main">
                    <div className="list-title">{p.name}</div>
                    <div className="list-sub"><span>{p.goal || platformsLabel(p)}</span></div>
                  </div>
                  {tab === 'mine' && <Pencil aria-hidden className="muted icon-sm" />}
                </button>
              </li>
            ))}
          </ul>
        );
      })()}

      <Sheet open={!!viewing} onClose={() => setViewing(null)} title={viewing?.name ?? 'Prompt'}>
        {viewing && (
          <div className="stack">
            <p className="small muted">{platformsLabel(viewing)}</p>
            <div><div className="field-label">Role</div><pre className="output">{viewing.system}</pre></div>
            <div><div className="field-label">Instructions</div><pre className="output">{viewing.template}</pre></div>
            <button className="btn btn-primary btn-block" onClick={() => fork(viewing)}><Copy aria-hidden />Copy and edit</button>
          </div>
        )}
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit prompt' : 'New prompt'}>
        {editing && <EditPrompt p={editing} onSaved={async () => { setEditing(null); toast('Saved.'); setTab('mine'); await load(); }} onDelete={() => remove(editing)} />}
      </Sheet>
    </>
  );
}

function EditPrompt({ p, onSaved, onDelete }: { p: Prompt; onSaved: () => void; onDelete: () => void }) {
  const [platforms, setPlatforms] = useState<(PlatformId | 'any')[]>(p.platforms);
  const [error, setError] = useState('');
  const toggle = (x: PlatformId | 'any') => setPlatforms((cur) => {
    if (x === 'any') return ['any'];
    const base = cur.filter((c) => c !== 'any');
    const next = base.includes(x) ? base.filter((c) => c !== x) : [...base, x];
    return next.length ? next : ['any'];
  });
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      if (p.id) await api(`/api/prompts/${p.id}`, { method: 'PATCH', json: { ...f, platforms } });
      else await api('/api/prompts', { method: 'POST', json: { ...f, platforms } });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Name"><input className="input" name="name" defaultValue={p.name} required maxLength={80} /></Field>
      <Field label="Goal" hint="One line, shown in lists."><input className="input" name="goal" defaultValue={p.goal} maxLength={200} /></Field>
      <Field label="Role" help="Who the AI should be while writing.">
        <textarea className="textarea" name="system" defaultValue={p.system} maxLength={4000} />
      </Field>
      <Field label="Instructions" help={<>What to write. You can use {VARS}.</>}>
        <textarea className="textarea tall" name="template" defaultValue={p.template} required maxLength={8000} />
      </Field>
      <div className="field">
        <span className="field-label">Platforms</span>
        <div className="chips-wrap">
          <button type="button" className="chip-btn" aria-pressed={platforms.includes('any')} onClick={() => toggle('any')}>Any</button>
          {(Object.keys(PLATFORMS) as PlatformId[]).filter((x) => x !== 'webhook').map((x) => (
            <button type="button" key={x} className="chip-btn" aria-pressed={platforms.includes(x)} onClick={() => toggle(x)}>{PLATFORMS[x].name.split(' ')[0]}</button>
          ))}
        </div>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block">Save prompt</button>
      {p.id && <button type="button" className="btn btn-ghost btn-block danger-text" onClick={onDelete}><Trash2 aria-hidden />Delete prompt</button>}
    </form>
  );
}

function StyleForm() {
  const toast = useToast();
  const [s, setS] = useState<Style | null>(null);
  useEffect(() => { api<Style>('/api/style').then(setS); }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setS(await api<Style>('/api/style', { method: 'PUT', json: { ...f, banned: keywords(f.banned ?? '') } }));
    toast('Style saved.');
  }
  if (!s) return <div className="panel empty muted" aria-busy="true">Loading…</div>;
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Tone" hint="For example: dry, warm, direct."><input className="input" name="tone" defaultValue={s.tone} maxLength={80} placeholder="plain and direct" /></Field>
      <Field label="Audience"><input className="input" name="audience" defaultValue={s.audience} maxLength={120} placeholder="small business owners" /></Field>
      <Field label="House style" help="Rules the AI follows every time: spelling, words you like, how you sign off.">
        <textarea className="textarea" name="houseStyle" defaultValue={s.houseStyle} maxLength={2000} placeholder="British spelling. Numbers as digits. No exclamation marks." />
      </Field>
      <Field label="Extra banned words" help="Added to the built-in slop list. The slop score flags them." hint="Comma separated.">
        <textarea className="textarea" name="banned" defaultValue={s.banned.join(', ')} />
      </Field>
      <button className="btn btn-primary btn-block">Save style</button>
    </form>
  );
}
