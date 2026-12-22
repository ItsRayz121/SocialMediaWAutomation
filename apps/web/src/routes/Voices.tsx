import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { api, type Voice } from '../lib/api';

/** Copy a style: paste posts you like, the AI reads how they're written, automations and Studio can write that way. */
export function Voices() {
  const toast = useToast();
  const [list, setList] = useState<Voice[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Voice | null>(null);
  const load = useCallback(() => api<{ voices: Voice[] }>('/api/voices').then((r) => setList(r.voices)), []);
  useEffect(() => { void load(); }, [load]);
  const done = async (msg: string) => { setAdding(false); setEditing(null); toast(msg); await load(); };

  return (
    <section className="panel settings-card" aria-labelledby="voices-head">
      <h2 id="voices-head">
        Copied styles
        <HelpTip label="Copied styles">Paste posts from an account you like. Quilark learns how they write: hooks, length, layout, emoji. Pick the style in an automation or in Studio. It copies the style, never their words.</HelpTip>
      </h2>
      {list === null ? <p className="small muted" aria-busy="true">Loading…</p> : list.length > 0 && (
        <ul className="list">
          {list.map((v) => (
            <li key={v.id}>
              <button className="list-row list-link" onClick={() => setEditing(v)}>
                <div className="list-main">
                  <div className="list-title">{v.name}</div>
                  <div className="list-sub"><span>{v.examples.length} posts</span></div>
                </div>
                <Pencil aria-hidden className="muted icon-sm" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {list && list.length < 10 && <div className="row"><button className="btn btn-quiet" onClick={() => setAdding(true)}><Plus aria-hidden />Copy a style</button></div>}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Copy a style">
        {adding && <NewVoice onSaved={() => done('Style saved. Pick it in an automation.')} />}
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title="Edit style">
        {editing && <EditVoice v={editing} onDone={done} />}
      </Sheet>
    </section>
  );
}

function NewVoice({ onSaved }: { onSaved: () => void }) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [read, setRead] = useState<{ examples: string[]; card: string } | null>(null);
  // Its own state: the card box takes the place of the posts box, and React would otherwise keep the posts in it.
  const [card, setCard] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Try again.'); } finally { setBusy(false); }
  }
  function readStyle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ examples: string[]; card: string }>('/api/voices/read', { method: 'POST', json: { text } });
      setCard(r.card);
      setRead(r);
    });
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void run(async () => { await api('/api/voices', { method: 'POST', json: { name, card, examples: read!.examples } }); onSaved(); });
  }

  if (read) {
    return (
      <form className="stack" onSubmit={save} key="card">
        <p className="small muted">Read from {read.examples.length} posts. Change anything that's off.</p>
        <Field label="Style card" help="The AI follows this every time it writes in this style. A few of your pasted posts go with it as examples.">
          <textarea className="textarea" value={card} onChange={(e) => setCard(e.target.value)} rows={12} maxLength={1500} required />
        </Field>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Save style'}</button>
        <button type="button" className="btn btn-quiet btn-block" onClick={() => setRead(null)} disabled={busy}>Back to posts</button>
      </form>
    );
  }
  return (
    <form className="stack" onSubmit={readStyle} key="posts">
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="Crypto explainer" /></Field>
      <Field label="Posts" hint="5 to 20 posts. Leave an empty line between posts." help="Copy posts from the account whose style you want. Links are removed. More posts give a closer style.">
        <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} rows={12} maxLength={40000} required />
      </Field>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Reading…' : 'Read style'}</button>
    </form>
  );
}

function EditVoice({ v, onDone }: { v: Voice; onDone: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Try again.'); } finally { setBusy(false); }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    void run(async () => { await api(`/api/voices/${v.id}`, { method: 'PUT', json: f }); onDone('Style saved.'); });
  }
  return (
    <form className="stack" onSubmit={save}>
      <Field label="Name"><input className="input" name="name" defaultValue={v.name} required maxLength={60} /></Field>
      <Field label="Style card"><textarea className="textarea" name="card" defaultValue={v.card} rows={12} maxLength={1500} required /></Field>
      <p className="small muted">Read from {v.examples.length} posts.</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy}>Save style</button>
      {confirming ? (
        <div className="stack">
          <p className="small">Automations using it go back to your house style.</p>
          <button type="button" className="btn btn-danger btn-block" disabled={busy} onClick={() => run(async () => { await api(`/api/voices/${v.id}`, { method: 'DELETE' }); onDone('Style deleted.'); })}>Delete style</button>
          <button type="button" className="btn btn-quiet btn-block" onClick={() => setConfirming(false)}>Keep it</button>
        </div>
      ) : (
        <button type="button" className="btn btn-ghost btn-block danger-text" onClick={() => setConfirming(true)}><Trash2 aria-hidden />Delete style</button>
      )}
    </form>
  );
}
