import { IMAGE_PROVIDERS } from '@autopilot/core';
import { ArrowDown, ArrowUp, Plus, Play, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { useToast } from '../components/Toast';
import { api, type AiKey, type ChainLink } from '../lib/api';

const STEPS = [
  { id: 'draft', label: 'Write', help: 'Writes the first draft of a post.' },
  { id: 'unslop', label: 'Unslop', help: 'Rewrites drafts so they don’t read like AI. A cheap, fast model is fine.' },
  { id: 'image', label: 'Images', help: 'Makes pictures in Studio. Works with OpenAI, Gemini, xAI, Together, Cloudflare or a custom endpoint. Try it from a draft.' },
] as const;

const IMAGE_OK = new Set<string>(IMAGE_PROVIDERS);

export function Models() {
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  useEffect(() => { api<{ keys: AiKey[] }>('/api/keys').then((r) => setKeys(r.keys)); }, []);

  return (
    <>
      <div className="page-head">
        <h1>
          Models
          <HelpTip label="Models">Pick a model for each step. If it fails, the next one in the list is tried.</HelpTip>
        </h1>
      </div>
      {keys === null ? (
        <div className="panel empty muted">Loading…</div>
      ) : keys.length === 0 ? (
        <div className="panel empty"><p>Add an AI key first.</p><Link className="btn btn-primary" to="/keys">Add key</Link></div>
      ) : (
        STEPS.map((s) => <StepCard key={s.id} step={s} keys={s.id === 'image' ? keys.filter((k) => IMAGE_OK.has(k.provider)) : keys} />)
      )}
    </>
  );
}

function StepCard({ step, keys }: { step: (typeof STEPS)[number]; keys: AiKey[] }) {
  const toast = useToast();
  const [chain, setChain] = useState<ChainLink[]>([]);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [dirty, setDirty] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [out, setOut] = useState<{ text: string; used: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Edits stay locked until the saved chain arrives, so a late response can't overwrite them.
  useEffect(() => { api<{ chain: ChainLink[] }>(`/api/model-settings/${step.id}`).then((r) => { setChain(r.chain); setLoaded(true); }); }, [step.id]);
  useEffect(() => {
    for (const l of chain) {
      if (l.keyId && !models[l.keyId]) {
        setModels((m) => ({ ...m, [l.keyId]: [] }));
        api<{ models: { id: string }[] }>(`/api/keys/${l.keyId}/models`)
          .then((r) => setModels((m) => ({ ...m, [l.keyId]: r.models.map((x) => x.id) })))
          .catch(() => undefined);
      }
    }
  }, [chain, models]);

  const update = (i: number, patch: Partial<ChainLink>) => { setChain((c) => c.map((l, j) => (j === i ? { ...l, ...patch } : l))); setDirty(true); };
  const move = (i: number, d: -1 | 1) => { setChain((c) => { const n = [...c]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; return n; }); setDirty(true); };
  const removeAt = (i: number) => { setChain((c) => c.filter((_, j) => j !== i)); setDirty(true); };
  const add = () => { setChain((c) => [...c, { keyId: keys[0]!.id, model: '' }]); setDirty(true); };

  async function save() {
    try {
      const r = await api<{ chain: ChainLink[] }>(`/api/model-settings/${step.id}`, { method: 'PUT', json: { chain: chain.filter((l) => l.model.trim()) } });
      setChain(r.chain);
      setDirty(false);
      toast('Saved.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save.', true);
    }
  }

  async function run() {
    setRunning(true);
    setOut(null);
    try {
      const r = await api<{ text: string; used: { provider: string; model: string } }>('/api/generate-test', { method: 'POST', json: { step: step.id, prompt } });
      setOut({ text: r.text, used: `${r.used.provider} · ${r.used.model}` });
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    } finally {
      setRunning(false);
    }
  }

  const listId = (keyId: string) => `models-${step.id}-${keyId}`;

  return (
    <section className="panel step-card" aria-labelledby={`h-${step.id}`}>
      <div className="row">
        <h2 id={`h-${step.id}`}>{step.label}</h2>
        <HelpTip label={step.label}>{step.help}</HelpTip>
      </div>
      {chain.length === 0 && <p className="muted small">{keys.length ? 'No model yet.' : 'No key that fits this step yet.'}</p>}
      {chain.map((l, i) => (
        <div className="link-row" key={i}>
          <label className="field">
            <span className="sr-only">Key</span>
            <select className="select" value={l.keyId} onChange={(e) => update(i, { keyId: e.target.value, model: '' })}>
              {keys.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="sr-only">Model</span>
            <input className="input" list={listId(l.keyId)} value={l.model} placeholder="Model" onChange={(e) => update(i, { model: e.target.value })} spellCheck={false} autoCapitalize="off" />
            <datalist id={listId(l.keyId)}>{(models[l.keyId] ?? []).map((m) => <option key={m} value={m} />)}</datalist>
          </label>
          <div className="order">
            <button className="btn btn-ghost btn-icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"><ArrowUp aria-hidden /></button>
            <button className="btn btn-ghost btn-icon" onClick={() => move(i, 1)} disabled={i === chain.length - 1} aria-label="Move down"><ArrowDown aria-hidden /></button>
            <button className="btn btn-ghost btn-icon" onClick={() => removeAt(i)} aria-label="Remove"><X aria-hidden /></button>
          </div>
        </div>
      ))}
      <div className="row row-wrap">
        {chain.length < 4 && <button className="btn btn-quiet" onClick={add} disabled={!loaded || keys.length === 0}><Plus aria-hidden />{chain.length ? 'Add backup' : 'Add model'}</button>}
        <span className="spacer" />
        {dirty && <button className="btn btn-primary" onClick={save}>Save</button>}
      </div>
      {chain.length > 0 && !dirty && step.id !== 'image' && (
        <div className="stack">
          <label className="field">
            <span className="field-label">Try it</span>
            <textarea className="textarea" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Write one line about today’s weather." maxLength={4000} />
          </label>
          <div className="row"><button className="btn btn-quiet" onClick={run} disabled={!prompt.trim() || running}><Play aria-hidden />{running ? 'Running…' : 'Run'}</button></div>
          {out && <div><div className="output">{out.text}</div><p className="small muted">{out.used}</p></div>}
        </div>
      )}
    </section>
  );
}
