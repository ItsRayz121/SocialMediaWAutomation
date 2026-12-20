import { KeyRound, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { CostChip } from '../components/CostChip';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { api, type AiKey, type AiUsage, type Provider } from '../lib/api';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
/** "12 calls · 34K tokens" this month. Tokens only when the provider reports them. */
function usageText(u: AiUsage) {
  const tokens = u.input + u.output;
  return `${u.calls} ${u.calls === 1 ? 'call' : 'calls'}${tokens ? ` · ${compact.format(tokens)} tokens` : ''}`;
}

function Status({ k }: { k: AiKey }) {
  if (k.lastTestOk === null) return <><span className="dot" aria-hidden />Not tested</>;
  return k.lastTestOk ? <><span className="dot dot-ok" aria-hidden />Works</> : <><span className="dot dot-bad" aria-hidden />Failed</>;
}

export function Keys() {
  const toast = useToast();
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [platformUsage, setPlatformUsage] = useState<AiUsage | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AiKey | null>(null);
  const [deleting, setDeleting] = useState<AiKey | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = () => api<{ keys: AiKey[]; platformUsage?: AiUsage | null }>('/api/keys').then((r) => { setKeys(r.keys); setPlatformUsage(r.platformUsage ?? null); });
  useEffect(() => {
    void load();
    api<{ providers: Provider[] }>('/api/providers').then((r) => setProviders(r.providers));
  }, []);
  const pName = (id: string) => providers.find((p) => p.id === id)?.name ?? id;

  async function test(k: AiKey) {
    setTesting(k.id);
    try {
      const r = await api<{ ok: boolean; models?: number; error?: string }>(`/api/keys/${k.id}/test`, { method: 'POST', json: {} });
      toast(r.ok ? `Works. ${r.models} models found.` : `Failed: ${r.error}`, !r.ok);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Test failed.', true);
    } finally {
      setTesting(null);
    }
  }

  async function remove(k: AiKey) {
    await api(`/api/keys/${k.id}`, { method: 'DELETE' });
    setDeleting(null);
    toast('Key deleted.');
    await load();
  }

  return (
    <>
      <div className="page-head">
        <h1>
          AI keys
          <HelpTip label="About keys">Keys are encrypted on our server. Nobody, including you, can see a key again after saving.</HelpTip>
        </h1>
        {keys && keys.length > 0 && <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus aria-hidden />Add</button>}
      </div>

      {keys === null ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : keys.length === 0 ? (
        <div className="panel empty">
          <KeyRound aria-hidden />
          <h2>No keys yet</h2>
          <p className="muted row">
            Free options available
            <HelpTip label="Free AI">Gemini, Groq, Mistral, OpenRouter (:free models) and Cloudflare have free tiers with daily limits.</HelpTip>
          </p>
          <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus aria-hidden />Add key</button>
        </div>
      ) : (
        <ul className="list panel">
          {keys.map((k) => (
            <li key={k.id} className="list-row">
              <div className="list-main">
                <div className="list-title">{k.label}</div>
                <div className="list-sub">{k.label !== pName(k.provider) && <span>{pName(k.provider)}</span>}<span className="num">{k.masked}</span><span className="row"><Status k={k} /></span>{k.usage && <span className="num">{usageText(k.usage)}</span>}</div>
              </div>
              <button className="btn btn-ghost btn-icon" onClick={() => test(k)} disabled={testing === k.id} aria-label={`Test ${k.label}`}><Zap aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => setEditing(k)} aria-label={`Edit ${k.label}`}><Pencil aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => setDeleting(k)} aria-label={`Delete ${k.label}`}><Trash2 aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}

      {platformUsage && (
        <p className="small muted usage-note">
          Quilark free this month: <span className="num">{usageText(platformUsage)}</span>
          <HelpTip label="Usage">Counted from what each provider reports, this calendar month (UTC). Check your provider's dashboard for the exact bill.</HelpTip>
        </p>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add AI key">
        <AddKey providers={providers} onDone={async () => { setAdding(false); toast('Key saved.'); await load(); }} />
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title="Edit key">
        {editing && <EditKey k={editing} onDone={async () => { setEditing(null); toast('Key updated.'); await load(); }} />}
      </Sheet>
      <Sheet open={!!deleting} onClose={() => setDeleting(null)} title="Delete key?">
        {deleting && (
          <div className="stack">
            <p><strong>{deleting.label}</strong> stops working everywhere it is used.</p>
            <div className="row">
              <button className="btn btn-quiet" onClick={() => setDeleting(null)}>Cancel</button>
              <span className="spacer" />
              <button className="btn btn-danger" onClick={() => remove(deleting)}>Delete key</button>
            </div>
          </div>
        )}
      </Sheet>
    </>
  );
}

function AddKey({ providers, onDone }: { providers: Provider[]; onDone: () => void }) {
  const [pid, setPid] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const p = providers.find((x) => x.id === pid);
  const order = { free: 0, free_key: 1, paid: 2 } as const;
  const sorted = [...providers].sort((a, b) => order[a.cost] - order[b.cost]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      await api('/api/keys', { method: 'POST', json: { provider: pid, ...f } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  if (!p) {
    return (
      <div className="picker" role="group" aria-label="Provider">
        {sorted.map((x) => (
          <button key={x.id} type="button" className="pick" aria-pressed={false} onClick={() => setPid(x.id)}>
            {x.name}<CostChip cost={x.cost} />
          </button>
        ))}
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="row">
        <strong>{p.name}</strong><CostChip cost={p.cost} />
        {p.freeNote && <HelpTip label="Free tier">{p.freeNote}</HelpTip>}
        <span className="spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => setPid('')}>Change</button>
      </div>
      <Field label="API key" help={p.keyUrl && <>Create one at <a href={p.keyUrl} target="_blank" rel="noopener noreferrer">{new URL(p.keyUrl).hostname}</a>, then paste it here.</>}>
        <input className="input" name="apiKey" type="password" required autoComplete="off" spellCheck={false} autoCapitalize="off" />
      </Field>
      {p.needsBaseUrl && (
        <Field label="Base URL" help="The https address of any OpenAI-compatible API, ending before /chat/completions.">
          <input className="input" name="baseUrl" type="url" required placeholder="https://" inputMode="url" />
        </Field>
      )}
      {p.needsAccountId && (
        <Field label="Account ID" help="Shown on the right of your Cloudflare dashboard home page.">
          <input className="input" name="accountId" required autoComplete="off" spellCheck={false} />
        </Field>
      )}
      <label className="field">
        <span className="field-label">Name <span className="muted small">optional</span></span>
        <input className="input" name="label" maxLength={80} placeholder={p.name} />
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : 'Save key'}</button>
    </form>
  );
}

function EditKey({ k, onDone }: { k: AiKey; onDone: () => void }) {
  const [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const label = String(f.get('label') ?? '').trim();
    const apiKey = String(f.get('apiKey') ?? '').trim();
    try {
      await api(`/api/keys/${k.id}`, { method: 'PATCH', json: { label, ...(apiKey ? { apiKey } : {}) } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">
        <span className="field-label">Name</span>
        <input className="input" name="label" defaultValue={k.label} required maxLength={80} />
      </label>
      <label className="field">
        <span className="field-label">Replace key <span className="muted small">optional</span></span>
        <input className="input" name="apiKey" type="password" autoComplete="off" placeholder={k.masked} spellCheck={false} />
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-block">Save</button>
    </form>
  );
}
