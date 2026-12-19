import { Plus, Radio, Trash2, Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { api, type Channel, type ChannelKindInfo } from '../lib/api';

export function Channels() {
  const toast = useToast();
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [kinds, setKinds] = useState<ChannelKindInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  const [checking, setChecking] = useState<string | null>(null);

  const load = () => api<{ channels: Channel[] }>('/api/channels').then((r) => setChannels(r.channels));
  useEffect(() => {
    void load();
    api<{ kinds: ChannelKindInfo[] }>('/api/channels/kinds').then((r) => setKinds(r.kinds));
  }, []);
  const kindName = (k: string) => kinds.find((x) => x.id === k)?.name ?? k;

  async function check(ch: Channel) {
    setChecking(ch.id);
    try {
      const r = await api<{ account: string }>(`/api/channels/${ch.id}/check`, { method: 'POST', json: {} });
      toast(r.account ? `Works: ${r.account}` : 'Works.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Check failed.', true);
    } finally {
      setChecking(null);
      void load();
    }
  }

  async function remove(ch: Channel) {
    await api(`/api/channels/${ch.id}`, { method: 'DELETE' });
    setDeleting(null);
    toast('Channel removed.');
    await load();
  }

  return (
    <>
      <div className="page-head">
        <h1>
          Channels
          <HelpTip label="About channels">Where your posts go. Tokens are encrypted on our server and never shown again.</HelpTip>
        </h1>
        {channels && channels.length > 0 && <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus aria-hidden />Add</button>}
      </div>
      {channels === null ? (
        <div className="panel empty muted" aria-busy="true">Loading…</div>
      ) : channels.length === 0 ? (
        <div className="panel empty">
          <Radio aria-hidden />
          <h2>No channels yet</h2>
          <p className="muted row">
            Telegram, Discord, Bluesky and more
            <HelpTip label="No channel?">You can still post anywhere with the share buttons in Studio.</HelpTip>
          </p>
          <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus aria-hidden />Add channel</button>
        </div>
      ) : (
        <ul className="list panel">
          {channels.map((ch) => (
            <li key={ch.id} className="list-row">
              <div className="list-main">
                <div className="list-title">{ch.label}</div>
                <div className="list-sub">
                  <span>{kindName(ch.kind)}</span>
                  {ch.account && ch.account !== ch.label && <span>{ch.account}</span>}
                  <span className="row">{ch.lastError ? <><span className="dot dot-bad" aria-hidden />Failed</> : <><span className="dot dot-ok" aria-hidden />Works</>}</span>
                </div>
              </div>
              <button className="btn btn-ghost btn-icon" onClick={() => check(ch)} disabled={checking === ch.id} aria-label={`Check ${ch.label}`}><Zap aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => setDeleting(ch)} aria-label={`Remove ${ch.label}`}><Trash2 aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add channel">
        <AddChannel kinds={kinds} onDone={async () => { setAdding(false); toast('Channel added.'); await load(); }} />
      </Sheet>
      <Sheet open={!!deleting} onClose={() => setDeleting(null)} title="Remove channel?">
        {deleting && (
          <div className="stack">
            <p><strong>{deleting.label}</strong> is removed with its queued posts.</p>
            <div className="row">
              <button className="btn btn-quiet" onClick={() => setDeleting(null)}>Cancel</button>
              <span className="spacer" />
              <button className="btn btn-danger" onClick={() => remove(deleting)}>Remove channel</button>
            </div>
          </div>
        )}
      </Sheet>
    </>
  );
}

function AddChannel({ kinds, onDone }: { kinds: ChannelKindInfo[]; onDone: () => void }) {
  const [kid, setKid] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const k = kinds.find((x) => x.id === kid);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { label, ...fields } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      await api('/api/channels', { method: 'POST', json: { kind: kid, label, fields } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add.');
    } finally {
      setBusy(false);
    }
  }

  if (!k) {
    return (
      <div className="picker" role="group" aria-label="Channel type">
        {kinds.map((x) => <button key={x.id} type="button" className="pick" aria-pressed={false} onClick={() => setKid(x.id)}>{x.name}</button>)}
      </div>
    );
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="row"><button type="button" className="linklike" onClick={() => setKid('')}>All types</button><strong>{k.name}</strong></div>
      {k.fields.map((f) => (
        <Field key={f.name} label={f.optional ? `${f.label} (optional)` : f.label} help={f.help}>
          <input className="input" name={f.name} type={f.secret ? 'password' : 'text'} placeholder={f.placeholder} required={!f.optional}
            autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={500} />
        </Field>
      ))}
      <Field label="Name (optional)">
        <input className="input" name="label" maxLength={60} placeholder={k.name} />
      </Field>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row"><span className="spacer" /><button className="btn btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Check and add'}</button></div>
    </form>
  );
}
