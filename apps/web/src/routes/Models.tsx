import { IMAGE_PROVIDERS } from '@autopilot/core';
import { ArrowDown, ArrowUp, ChevronDown, Play, Plus, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { HelpTip } from '../components/HelpTip';
import { ModelPicker, type ModelOpt } from '../components/ModelPicker';
import { useToast } from '../components/Toast';
import { api, type AiKey, type ChainLink, type PlatformAi } from '../lib/api';

const STEPS = [
  { id: 'draft', label: 'Write', kind: 'text', help: 'Writes the first draft of a post. Only models that write text are listed.' },
  { id: 'unslop', label: 'Unslop', kind: 'text', help: 'Rewrites drafts so they don’t read like AI. A cheap, fast model is fine. Empty means Write’s models are used.' },
  { id: 'image', label: 'Images', kind: 'image', help: 'Makes pictures in Studio. Only models that draw are listed. Works with OpenAI, Gemini, xAI, Together, Cloudflare or a custom endpoint.' },
] as const;
type Step = (typeof STEPS)[number];

const PLATFORM = 'quilark';
const IMAGE_OK = new Set<string>(IMAGE_PROVIDERS);

interface KeyOpt { id: string; label: string }
type ModelList = { models: ModelOpt[]; freeTier?: boolean; loading: boolean; error?: string };
type TestState = { state: 'running' } | { state: 'ok' | 'fail'; text: string };

export function Models() {
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [platform, setPlatform] = useState<PlatformAi | null>(null);
  const loadPlatform = useCallback(() => api<PlatformAi>('/api/platform-ai').then(setPlatform).catch(() => setPlatform(null)), []);
  useEffect(() => {
    api<{ keys: AiKey[] }>('/api/keys').then((r) => setKeys(r.keys));
    void loadPlatform();
  }, [loadPlatform]);

  const ready = keys !== null;
  const free = platform?.available ? platform : null;
  return (
    <>
      <div className="page-head">
        <h1>
          Models
          <HelpTip label="Models">Pick a model for each step. If it fails, the next one in the list is tried. “Free” marks are a guide: providers change their free tiers often. Which to pick: <Link to="/help/guides/write-models">Write</Link>, <Link to="/help/guides/unslop">Unslop</Link>, <Link to="/help/guides/image-models">Images</Link>.</HelpTip>
        </h1>
      </div>
      {!ready ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : keys.length === 0 && !free ? (
        <div className="panel empty"><p>Add an AI key first.</p><Link className="btn btn-primary" to="/keys">Add key</Link></div>
      ) : (
        <>
          {free && keys.length === 0 && (
            <p className="panel muted small free-bar free-note">
              Quilark free is on. Add your own key for more.
              <Link className="linklike" to="/keys">AI keys</Link>
            </p>
          )}
          {STEPS.map((s) => {
            const own: KeyOpt[] = (s.kind === 'image' ? keys.filter((k) => IMAGE_OK.has(k.provider)) : keys).map((k) => ({ id: k.id, label: k.label }));
            const opts = free ? [{ id: PLATFORM, label: 'Quilark free' }, ...own] : own;
            return <StepCard key={s.id} step={s} keys={opts} platform={free} onUsed={loadPlatform} />;
          })}
        </>
      )}
    </>
  );
}

function StepCard({ step, keys, platform, onUsed }: { step: Step; keys: KeyOpt[]; platform: PlatformAi | null; onUsed: () => void }) {
  const toast = useToast();
  const [chain, setChain] = useState<ChainLink[]>([]);
  const [lists, setLists] = useState<Record<string, ModelList>>({});
  const [tests, setTests] = useState<Record<number, TestState>>({});
  const [freeOnly, setFreeOnly] = useState<Record<string, boolean>>({});
  const [dirty, setDirty] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [out, setOut] = useState<{ text: string; used: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // Folded steps show a one-line summary. The choice is remembered per step; a step with saved models starts folded.
  const foldKey = `models:fold:${step.id}`;
  const [open, setOpen] = useState(true);
  const fold = (next: boolean) => { setOpen(next); try { localStorage.setItem(foldKey, next ? 'open' : 'closed'); } catch { /* private mode */ } };

  // Edits stay locked until the saved chain arrives, so a late response can't overwrite them.
  useEffect(() => {
    api<{ chain: ChainLink[] }>(`/api/model-settings/${step.id}`).then((r) => {
      setChain(r.chain);
      setLoaded(true);
      let saved: string | null = null;
      try { saved = localStorage.getItem(foldKey); } catch { /* private mode */ }
      setOpen(saved ? saved === 'open' : r.chain.length === 0);
    });
  }, [step.id]);

  useEffect(() => {
    for (const l of chain) {
      if (!l.keyId || lists[l.keyId]) continue;
      setLists((m) => ({ ...m, [l.keyId]: { models: [], loading: true } }));
      api<{ models: ModelOpt[]; freeTier?: boolean }>(`/api/keys/${l.keyId}/models?step=${step.id}`)
        .then((r) => {
          setLists((m) => ({ ...m, [l.keyId]: { models: r.models, freeTier: r.freeTier, loading: false } }));
          // A key that can only use free models starts filtered to them.
          if (r.freeTier) setFreeOnly((f) => (l.keyId in f ? f : { ...f, [l.keyId]: true }));
        })
        .catch((e) => setLists((m) => ({ ...m, [l.keyId]: { models: [], loading: false, error: e instanceof Error ? e.message : 'Couldn’t load models.' } })));
    }
  }, [chain, lists, step.id]);

  const touch = (i?: number) => { setDirty(true); if (i !== undefined) setTests((t) => { const n = { ...t }; delete n[i]; return n; }); };
  const update = (i: number, patch: Partial<ChainLink>) => { setChain((c) => c.map((l, j) => (j === i ? { ...l, ...patch } : l))); touch(i); };
  const move = (i: number, d: -1 | 1) => { setChain((c) => { const n = [...c]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; return n; }); setTests({}); touch(); };
  const removeAt = (i: number) => { setChain((c) => c.filter((_, j) => j !== i)); setTests({}); touch(); };
  const add = () => {
    const first = keys[0]!;
    const model = first.id === PLATFORM && platform ? (step.kind === 'image' ? platform.image : platform.text)[0]?.id ?? '' : '';
    setChain((c) => [...c, { keyId: first.id, model }]);
    touch();
  };

  async function save() {
    try {
      const r = await api<{ chain: ChainLink[] }>(`/api/model-settings/${step.id}`, { method: 'PUT', json: { chain: chain.filter((l) => l.model.trim()) } });
      setChain(r.chain);
      setDirty(false);
      fold(false); // done with this step: fold it so the next one is in view
      toast('Saved.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save.', true);
    }
  }

  async function test(i: number) {
    const l = chain[i]!;
    setTests((t) => ({ ...t, [i]: { state: 'running' } }));
    try {
      const r = await api<{ ok: boolean; ms?: number; note?: string; error?: string }>('/api/models/test', { method: 'POST', json: { step: step.id, keyId: l.keyId, model: l.model } });
      setTests((t) => ({ ...t, [i]: r.ok ? { state: 'ok', text: `${r.note ?? 'Works.'}${r.ms && step.kind === 'text' ? ` ${(r.ms / 1000).toFixed(1)} s` : ''}` } : { state: 'fail', text: r.error ?? 'Failed.' } }));
      if (l.keyId === PLATFORM) onUsed();
    } catch (e) {
      setTests((t) => ({ ...t, [i]: { state: 'fail', text: e instanceof Error ? e.message : 'Failed.' } }));
    }
  }

  async function run() {
    setRunning(true);
    setOut(null);
    try {
      const r = await api<{ text: string; used: { provider: string; model: string } }>('/api/generate-test', { method: 'POST', json: { step: step.id, prompt } });
      setOut({ text: r.text, used: `${r.used.provider === PLATFORM ? 'Quilark free' : r.used.provider} · ${r.used.model}` });
      onUsed();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    } finally {
      setRunning(false);
    }
  }

  const freeLeft = platform ? (step.kind === 'image' ? platform.limits.image - platform.used.image : platform.limits.text - platform.used.text) : 0;
  const defaultName = platform ? (step.kind === 'image' ? platform.image : platform.text)[0]?.label : '';

  const nameOf = (l: ChainLink) => lists[l.keyId]?.models.find((m) => m.id === l.model)?.label ?? l.model.split('/').pop() ?? l.model;
  const emptyText = step.id === 'unslop' ? 'Uses Write’s models.' : platform ? `Uses Quilark free (${defaultName}).` : keys.length ? 'No model yet.' : 'No key that fits this step yet.';
  const used = chain.filter((l) => l.model.trim());
  const summary = dirty ? 'Unsaved changes' : used.length ? `${nameOf(used[0]!)}${used.length > 1 ? ` + ${used.length - 1} backup${used.length > 2 ? 's' : ''}` : ''}` : emptyText;
  const bodyId = `b-${step.id}`;

  return (
    <section className={`panel step-card${open ? '' : ' is-folded'}`} aria-labelledby={`h-${step.id}`}>
      <div className="row step-head">
        <h2 id={`h-${step.id}`} className="step-title">
          <button type="button" className="step-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => fold(!open)}>
            <ChevronDown aria-hidden className="step-chev" />
            {step.label}
          </button>
        </h2>
        <HelpTip label={step.label}>{step.help}</HelpTip>
        {!open && <span className={`step-summary small ${dirty ? 'warn-text' : 'muted'}`}>{summary}</span>}
      </div>
      <div id={bodyId} className="step-body" hidden={!open}>
      {chain.length === 0 && (
        <p className="muted small">
          {emptyText}
        </p>
      )}
      {platform && (chain.length === 0 || chain.some((l) => l.keyId === PLATFORM)) && step.id !== 'unslop' && (
        <p className="small muted free-bar">
          <span className="chip chip-free">Free</span>
          <span className="num">{Math.max(0, freeLeft)}</span> of <span className="num">{step.kind === 'image' ? platform.limits.image : platform.limits.text}</span> left today
          <HelpTip label="Quilark free">Built in, no key needed. Shared by everyone, so there's a daily limit per workspace. It resets at 00:00 UTC. Add your own key for more.</HelpTip>
        </p>
      )}
      {chain.map((l, i) => {
        const list = lists[l.keyId];
        const hasFree = !!list?.models.some((m) => m.free);
        const only = !!freeOnly[l.keyId] && hasFree;
        const t = tests[i];
        return (
          <div className="link-row" key={i}>
            <label className="field">
              <span className="sr-only">Key</span>
              <select className="select" value={l.keyId} onChange={(e) => {
                const keyId = e.target.value;
                const model = keyId === PLATFORM && platform ? (step.kind === 'image' ? platform.image : platform.text)[0]?.id ?? '' : '';
                update(i, { keyId, model });
              }}>
                {keys.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
              </select>
            </label>
            <div className="picker-col">
              <ModelPicker models={list?.models ?? []} loading={!list || list.loading} error={list?.error} value={l.model} onChange={(model) => update(i, { model })} freeOnly={only} />
              {hasFree && l.keyId !== PLATFORM && (
                <label className="small free-toggle">
                  <input type="checkbox" checked={only} onChange={(e) => setFreeOnly((f) => ({ ...f, [l.keyId]: e.target.checked }))} />
                  Free only{list?.freeTier ? ' (this key is on the free tier)' : ''}
                </label>
              )}
            </div>
            <div className="order">
              <button className="btn btn-ghost btn-icon" onClick={() => test(i)} disabled={!l.model.trim() || t?.state === 'running'} aria-label={`Test ${l.model || 'model'}`} title="Test"><Zap aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"><ArrowUp aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => move(i, 1)} disabled={i === chain.length - 1} aria-label="Move down"><ArrowDown aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => removeAt(i)} aria-label="Remove"><X aria-hidden /></button>
            </div>
            {t && (
              <p className="link-test" role="status">
                {t.state === 'running' ? 'Testing…' : <><span className={`dot ${t.state === 'ok' ? 'dot-ok' : 'dot-bad'}`} aria-hidden />{t.text}</>}
              </p>
            )}
          </div>
        );
      })}
      <div className="row row-wrap">
        {chain.length < 4 && <button className="btn btn-quiet" onClick={add} disabled={!loaded || keys.length === 0}><Plus aria-hidden />{chain.length ? 'Add backup' : 'Add model'}</button>}
        <span className="spacer" />
        {dirty && <button className="btn btn-primary" onClick={save}>Save</button>}
      </div>
      {(chain.length > 0 || platform) && !dirty && step.kind === 'text' && (
        <div className="stack">
          <label className="field">
            <span className="field-label">Try it</span>
            <textarea className="textarea" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Write one line about today’s weather." maxLength={4000} />
          </label>
          <div className="row"><button className="btn btn-quiet" onClick={run} disabled={!prompt.trim() || running}><Play aria-hidden />{running ? 'Running…' : 'Run'}</button></div>
          {out && <div><div className="output">{out.text}</div><p className="small muted">{out.used}</p></div>}
        </div>
      )}
      </div>
    </section>
  );
}
