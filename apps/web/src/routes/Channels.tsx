import { AlertTriangle, Copy, ExternalLink, Lock, LogIn, Plus, Radio, RefreshCw, Send, Trash2, Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { api, type Channel, type ChannelKindInfo, type OAuthGrant, type OAuthPlatformInfo, type TelegramStatus } from '../lib/api';
import { useSession } from '../lib/session';

const DAY = 86_400_000;
/** Days until a sign-in channel stops working, when that's within two weeks. */
const daysLeft = (ch: Channel) => (ch.tokenExpiresAt && ch.tokenExpiresAt - Date.now() < 14 * DAY ? Math.max(0, Math.ceil((ch.tokenExpiresAt - Date.now()) / DAY)) : null);

async function startSignIn(platform: string) {
  const r = await api<{ url: string }>(`/api/oauth/${platform}/start`, { method: 'POST', json: {} });
  window.location.assign(r.url);
}

export function Channels() {
  const toast = useToast();
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [kinds, setKinds] = useState<ChannelKindInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const grantId = params.get('grant');
  const oauthState = params.get('oauth');
  const oauthMsg = params.get('msg');
  const clearParams = () => setParams({}, { replace: true });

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

  async function reconnect(ch: Channel) {
    try { await startSignIn(ch.kind); } catch (e) { toast(e instanceof Error ? e.message : 'Could not start.', true); }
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
      {oauthState && (
        <div className="notice notice-bad" role="alert">
          <AlertTriangle aria-hidden />
          <span>{oauthState === 'denied' ? 'Sign-in was canceled.' : oauthMsg || 'Sign-in failed.'}</span>
          <span className="spacer" />
          <button className="linklike" onClick={clearParams}>Dismiss</button>
        </div>
      )}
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
                  {daysLeft(ch) !== null && <span className="row warn-text">{daysLeft(ch) ? `Sign-in ends in ${daysLeft(ch)}d` : 'Sign-in ended'}</span>}
                </div>
              </div>
              {kinds.find((x) => x.id === ch.kind)?.auth === 'oauth' && (
                <button className="btn btn-ghost btn-icon" onClick={() => reconnect(ch)} aria-label={`Reconnect ${ch.label}`}><RefreshCw aria-hidden /></button>
              )}
              <button className="btn btn-ghost btn-icon" onClick={() => check(ch)} disabled={checking === ch.id} aria-label={`Check ${ch.label}`}><Zap aria-hidden /></button>
              <button className="btn btn-ghost btn-icon" onClick={() => setDeleting(ch)} aria-label={`Remove ${ch.label}`}><Trash2 aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add channel">
        <AddChannel kinds={kinds} onDone={async () => { setAdding(false); toast('Channel added.'); await load(); }} />
      </Sheet>
      <Sheet open={!!grantId} onClose={clearParams} title="Pick an account">
        {grantId && <PickAccount grantId={grantId} onDone={async (msg) => { clearParams(); if (msg) toast(msg); await load(); }} />}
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
  if (k.auth === 'oauth') return <OAuthSetup kind={k} onBack={() => setKid('')} />;
  if (k.id === 'telegram') return <TelegramSetup onBack={() => setKid('')} onDone={onDone} />;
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

type TgMode = 'inbox' | 'chat' | 'own';

/**
 * Telegram: the Quilark bot by default (your own chat with it, or a channel/group you run), your own bot on Pro.
 * Linking Telegram in Settings already adds the inbox, so this is mostly for channels and groups.
 */
function TelegramSetup({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const { me } = useSession();
  const pro = me?.workspace.plan === 'pro';
  const [tg, setTg] = useState<TelegramStatus | null>(null);
  const [mode, setMode] = useState<TgMode>('inbox');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<TelegramStatus>('/api/telegram').then(setTg, () => setTg({ ready: false, bot: null, linked: null })); }, []);
  const bot = tg?.bot ? `@${tg.bot}` : 'the Quilark bot';
  const Bot = tg?.bot ? bot : 'The Quilark bot';

  async function add(fields: Record<string, string>, label = '') {
    setBusy(true);
    setError('');
    try {
      await api('/api/channels', { method: 'POST', json: { kind: 'telegram', label, fields } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add.');
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { label, ...fields } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void add(fields, label);
  }

  const pick = (m: TgMode, text: string, extra?: ReactNode) => (
    <button type="button" role="radio" aria-checked={mode === m} aria-selected={mode === m} onClick={() => { setMode(m); setError(''); }}>{text}{extra}</button>
  );
  const needLink = tg && !tg.linked && mode !== 'own';
  return (
    <div className="stack">
      <div className="row"><button type="button" className="linklike" onClick={onBack}>All types</button><strong>Telegram</strong></div>
      <div className="seg" role="radiogroup" aria-label="Post to">
        {pick('inbox', 'Bot inbox')}
        {pick('chat', 'Channel')}
        {pick('own', 'Own bot', !pro && <Lock className="seg-lock" aria-label="Pro" />)}
      </div>
      {!tg ? (
        <p className="muted" aria-busy="true">Loading…</p>
      ) : needLink ? (
        <div className="notice">
          <Send aria-hidden />
          <span>Link Telegram first. Your inbox is added for you.</span>
          <span className="spacer" />
          <Link className="linklike" to="/settings">Settings</Link>
        </div>
      ) : mode === 'inbox' ? (
        <>
          <p className="muted row">
            Posts arrive in your chat with {bot}
            <HelpTip label="Bot inbox">Copy them from there and paste them anywhere, like X. Added for you when you link Telegram; add it again here if you removed it.</HelpTip>
          </p>
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="row"><span className="spacer" /><button type="button" className="btn btn-primary" disabled={busy} onClick={() => add({ chatId: 'me' }, 'Telegram inbox')}>{busy ? 'Adding…' : 'Add inbox'}</button></div>
        </>
      ) : mode === 'chat' ? (
        <form className="stack" onSubmit={submit}>
          <Field label="Channel or group" help={`Add ${bot} to it as an admin first. You must be an admin there too.`}>
            <input className="input" name="chatId" required placeholder="@mychannel or -100…" autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={100} />
          </Field>
          <Field label="Name (optional)">
            <input className="input" name="label" maxLength={60} placeholder="Telegram" />
          </Field>
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="row"><span className="spacer" /><button className="btn btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Check and add'}</button></div>
        </form>
      ) : !pro ? (
        <div className="notice">
          <Lock aria-hidden />
          <span>Your own bot is a Pro feature. {Bot} works for your inbox and your channels.</span>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="Bot token" help="Create a bot with @BotFather, then add it to your channel as an admin.">
            <input className="input" name="botToken" type="password" required placeholder="123456:ABC…" autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={100} />
          </Field>
          <Field label="Channel or group">
            <input className="input" name="chatId" required placeholder="@mychannel or -100…" autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={100} />
          </Field>
          <Field label="Name (optional)">
            <input className="input" name="label" maxLength={60} placeholder="Telegram" />
          </Field>
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="row"><span className="spacer" /><button className="btn btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Check and add'}</button></div>
        </form>
      )}
    </div>
  );
}

/** Sign-in channels: the user's own developer app first (once per platform), then the platform's sign-in page. */
function OAuthSetup({ kind, onBack }: { kind: ChannelKindInfo; onBack: () => void }) {
  const toast = useToast();
  const [info, setInfo] = useState<OAuthPlatformInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api<{ platforms: OAuthPlatformInfo[] }>('/api/oauth/apps').then((r) => setInfo(r.platforms.find((p) => p.id === kind.id) ?? null));
  useEffect(() => { void load(); }, [kind.id]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      await api(`/api/oauth/apps/${kind.id}`, { method: 'PUT', json: f });
      setEditing(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    setBusy(true);
    setError('');
    try { await startSignIn(kind.id); } catch (err) { setError(err instanceof Error ? err.message : 'Could not start.'); setBusy(false); }
  }

  const head = <div className="row"><button type="button" className="linklike" onClick={onBack}>All types</button><strong>{kind.name}</strong></div>;
  if (!info) return <div className="stack">{head}<p className="muted" aria-busy="true">Loading…</p></div>;
  // Quilark's own app is on and the user has none: one tap to sign in, own app as the advanced route.
  if (info.shared && !info.app && !editing) {
    return (
      <div className="stack">
        {head}
        <p className="muted row">
          Sign in to connect
          <HelpTip label="How it works">Uses Quilark’s app, so you don’t need a developer account. There’s a daily post limit per account. For more, add your own app.</HelpTip>
        </p>
        {kind.needsImage && <p className="muted">Posts here need an image.</p>}
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="row">
          <button type="button" className="btn btn-quiet" onClick={() => setEditing(true)}>Use my own app</button>
          <span className="spacer" />
          <button type="button" className="btn btn-primary" onClick={connect} disabled={busy}><LogIn aria-hidden />{busy ? 'Opening…' : `Sign in with ${info.name}`}</button>
        </div>
      </div>
    );
  }
  if (info.app && !editing) {
    return (
      <div className="stack">
        {head}
        <p className="muted row">
          Your app {info.app.clientId}
          <HelpTip label="Why my own app?">Posting goes through a developer app you own, so no one else's limits or review apply. The secret is encrypted and never shown again.</HelpTip>
        </p>
        {kind.needsImage && <p className="muted">Posts here need an image.</p>}
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="row">
          <button type="button" className="btn btn-quiet" onClick={() => setEditing(true)}>Change app</button>
          <span className="spacer" />
          <button type="button" className="btn btn-primary" onClick={connect} disabled={busy}><LogIn aria-hidden />{busy ? 'Opening…' : `Sign in with ${info.name}`}</button>
        </div>
      </div>
    );
  }
  return (
    <form className="stack" onSubmit={save}>
      {head}
      <p className="muted row">
        Add your own {info.name} app
        <HelpTip label={`Set up ${info.name}`}>{info.setup}</HelpTip>
      </p>
      <a className="notice" href={info.console} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open the developer console</a>
      <Field label="Redirect URL" help="Paste this into your app's allowed redirect URLs.">
        <div className="row">
          <input className="input" readOnly aria-label="Redirect URL" value={info.redirectUri} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Copy redirect URL"
            onClick={() => navigator.clipboard.writeText(info.redirectUri).then(() => toast('Copied.'), () => toast('Copy failed.', true))}><Copy aria-hidden /></button>
        </div>
      </Field>
      <Field label={kind.id === 'tiktok' ? 'Client key' : 'Client ID'}>
        <input className="input" name="clientId" required autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={200} defaultValue={info.app?.clientId} />
      </Field>
      <Field label="Client secret">
        <input className="input" name="clientSecret" type="password" required autoComplete="off" spellCheck={false} maxLength={300} />
      </Field>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        {(info.app || info.shared) && <button type="button" className="btn btn-quiet" onClick={() => setEditing(false)}>Cancel</button>}
        <span className="spacer" />
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save app'}</button>
      </div>
    </form>
  );
}

function PickAccount({ grantId, onDone }: { grantId: string; onDone: (msg?: string) => void }) {
  const [grant, setGrant] = useState<OAuthGrant | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<OAuthGrant>(`/api/oauth/grants/${grantId}`).then(setGrant, (e) => setError(e instanceof Error ? e.message : 'That sign-in expired.'));
  }, [grantId]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      await api(`/api/oauth/grants/${grantId}`, { method: 'POST', json: f });
      onDone(`${grant?.name ?? 'Channel'} connected.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect.');
      setBusy(false);
    }
  }

  if (!grant) return error ? <div className="stack"><p className="field-error" role="alert">{error}</p><div className="row"><span className="spacer" /><button className="btn btn-quiet" onClick={() => onDone()}>Close</button></div></div> : <p className="muted" aria-busy="true">Loading…</p>;
  return (
    <form className="stack" onSubmit={submit}>
      <fieldset className="fieldset">
        <legend>{grant.name}</legend>
        {grant.accounts.map((a, i) => (
          <label key={a.id} className="check-row">
            <input type="radio" name="accountId" value={a.id} defaultChecked={i === 0} required />
            <span>{a.name}</span>
          </label>
        ))}
      </fieldset>
      {grant.target && (
        <Field label={grant.target.label}>
          <input className="input" name="target" required placeholder={grant.target.placeholder} autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={30} />
        </Field>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row"><span className="spacer" /><button className="btn btn-primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button></div>
    </form>
  );
}
