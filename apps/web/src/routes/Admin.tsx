import { Copy, ExternalLink, Pencil, RotateCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router';
import { Field } from '../components/Field';
import { HelpTip } from '../components/HelpTip';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { ago } from '../lib/time';

interface Overview {
  users: number; newUsers7d: number; channels: { kind: string; n: number }[]; posts24h: { sent: number; failed: number }; queued: number; activeRules: number;
  freeAi: { text: number; image: number; neurons: number; neuronLimit: number; perWorkspace: { text: number; image: number } };
  sharedPostsToday: Record<string, number>; switches: Record<Switch, boolean>;
}
type Switch = 'signups_closed' | 'free_ai_paused';
interface SharedApp {
  id: string; name: string; console: string; setup: string; redirectUri: string; usedToday: number; channels: number;
  app: { clientId: string; masked: string; enabled: boolean; wsDailyCap: number; dailyCap: number } | null;
}
interface UserRow { id: string; name: string; email: string; created: string | number; channels: number; sent7d: number; seen: string | number | null; admin: boolean; plan: 'free' | 'pro'; priority: boolean }

const toMs = (v: string | number | null) => (v === null ? null : typeof v === 'number' ? v : Date.parse(v) || null);
const SWITCHES: { id: Switch; label: string; help: string }[] = [
  { id: 'signups_closed', label: 'Close sign-ups', help: 'New accounts can’t be made. Everyone who has an account still signs in.' },
  { id: 'free_ai_paused', label: 'Pause Quilark free', help: 'The built-in free model stops for everyone. Users with their own keys aren’t affected.' },
];

/** Only for the account in ADMIN_EMAIL. Everyone else is sent home (and the API answers 404 anyway). */
export function Admin() {
  const { me } = useSession();
  if (me && !me.isAdmin) return <Navigate to="/" replace />;
  return (
    <>
      <div className="page-head"><h1>Admin</h1></div>
      <OverviewPanel />
      <HealthPanel />
      <AppsPanel />
      <XReadPanel />
      <UsersPanel />
    </>
  );
}

function OverviewPanel() {
  const toast = useToast();
  const [o, setO] = useState<Overview | null>(null);
  const load = useCallback(() => api<Overview>('/api/admin/overview').then(setO), []);
  useEffect(() => { void load(); }, [load]);

  async function flip(id: Switch, on: boolean) {
    try {
      const r = await api<{ switches: Record<Switch, boolean> }>('/api/admin/switches', { method: 'PUT', json: { [id]: on } });
      setO((x) => (x ? { ...x, switches: r.switches } : x));
      toast('Saved.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
  }

  if (!o) return <section className="panel admin-card muted" aria-busy="true">Loading…</section>;
  const pct = Math.round((o.freeAi.neurons / o.freeAi.neuronLimit) * 100);
  return (
    <section className="panel admin-card" aria-labelledby="h-overview">
      <h2 id="h-overview">Today</h2>
      <dl className="stats">
        <div><dt>Users</dt><dd className="num">{o.users}</dd><dd className="small muted">+{o.newUsers7d} this week</dd></div>
        <div><dt>Posts 24 h</dt><dd className="num">{o.posts24h.sent}</dd><dd className={`small ${o.posts24h.failed ? 'text-bad' : 'muted'}`}>{o.posts24h.failed} failed</dd></div>
        <div><dt>Queued</dt><dd className="num">{o.queued}</dd><dd className="small muted">{o.activeRules} rules on</dd></div>
        <div>
          <dt>Free AI <HelpTip label="Free AI">Estimate from calls today × Neurons per call. Cloudflare’s free allowance is {o.freeAi.neuronLimit.toLocaleString()} Neurons a day for the whole account; past it, calls fail until 00:00 UTC. Check the Cloudflare dashboard for the exact figure.</HelpTip></dt>
          <dd className="num">{pct}%</dd><dd className="small muted">{o.freeAi.text} texts · {o.freeAi.image} images</dd>
        </div>
      </dl>
      {o.channels.length > 0 && <p className="small muted">Channels: {o.channels.map((c) => `${c.kind} ${c.n}`).join(' · ')}</p>}
      <div className="stack">
        {SWITCHES.map((s) => (
          <label key={s.id} className="row switch-row">
            <input type="checkbox" checked={!!o.switches[s.id]} onChange={(e) => void flip(s.id, e.target.checked)} />
            <span>{s.label}</span>
            <HelpTip label={s.label}>{s.help}</HelpTip>
          </label>
        ))}
      </div>
    </section>
  );
}

interface Health {
  crons: Record<'publisher' | 'automation' | 'health', number | null>;
  usage: { requests: number; errors: number; rowsRead: number; rowsWritten: number; dbBytes: number; neurons: number; at: number } | null;
  usageReady: boolean; usageError: string | null; alerts: string[]; telegram: boolean;
  limits: { requests: number; rowsRead: number; rowsWritten: number; dbBytes: number; neurons: number };
}
const METERS: { key: keyof Health['limits']; label: string; bytes?: boolean }[] = [
  { key: 'requests', label: 'Worker requests' }, { key: 'rowsRead', label: 'D1 rows read' }, { key: 'rowsWritten', label: 'D1 rows written' },
  { key: 'neurons', label: 'AI Neurons' }, { key: 'dbBytes', label: 'Database size', bytes: true },
];
const fmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const mb = (b: number) => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`;

/** Crons and the Cloudflare free limits for today (UTC). Alerts go to the admin's Telegram once a day each. */
function HealthPanel() {
  const [h, setH] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback((fresh = false) => {
    setBusy(true);
    return api<Health>(`/api/admin/health${fresh ? '?fresh=1' : ''}`).then(setH).finally(() => setBusy(false));
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!h) return <section className="panel admin-card muted" aria-busy="true">Loading…</section>;
  return (
    <section className="panel admin-card" aria-labelledby="h-health">
      <div className="row">
        <h2 id="h-health" className="row">
          Health
          <HelpTip label="Health">Free-plan limits reset at 00:00 UTC. Past 50%, 75% and 90% you get a Telegram message (link Telegram in Settings). Limits as of Dec 2026; check Cloudflare’s pricing pages.</HelpTip>
        </h2>
        <span className="spacer" />
        <button className="btn btn-ghost btn-icon" onClick={() => void load(true)} disabled={busy} aria-label="Refresh usage"><RotateCw aria-hidden /></button>
      </div>
      <div className="list-sub">
        {(['publisher', 'automation', 'health'] as const).map((c) => {
          const t = h.crons[c];
          const late = t !== null && Date.now() - t > (c === 'health' ? 2 * 3_600_000 : 20 * 60_000);
          return <span key={c} className="row"><span className={`dot ${t === null ? '' : late ? 'dot-bad' : 'dot-ok'}`} aria-hidden />{c} {t ? ago(t) : 'not yet'}</span>;
        })}
      </div>
      {h.usage ? (
        <div className="meters">
          {METERS.map((m) => {
            const v = h.usage![m.key];
            const pct = Math.min(100, (v / h.limits[m.key]) * 100);
            return (
              <div key={m.key} className="meter">
                <div className="row small"><span>{m.label}</span><span className="spacer" /><span className="num muted">{m.bytes ? `${mb(v)} / ${mb(h.limits[m.key])}` : `${fmt.format(v)} / ${fmt.format(h.limits[m.key])}`}</span></div>
                <div className="progress" role="progressbar" aria-label={m.label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                  <i className={pct >= 75 ? 'is-bad' : ''} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
          <p className="small muted">Updated {ago(h.usage.at)}{h.usage.errors ? ` · ${h.usage.errors} Worker errors today` : ''}</p>
        </div>
      ) : (
        <p className="small muted">{h.usageError ?? (h.usageReady ? 'No data yet.' : 'Add the CF_API_TOKEN secret (Account Analytics: Read) and CF_ACCOUNT_ID var to see usage.')}</p>
      )}
      {h.alerts.length > 0 && <p className="small text-bad">Alerts today: {h.alerts.join(', ')}</p>}
    </section>
  );
}

function AppsPanel() {
  const [apps, setApps] = useState<SharedApp[] | null>(null);
  const [editing, setEditing] = useState<SharedApp | null>(null);
  const load = useCallback(() => api<{ apps: SharedApp[] }>('/api/admin/apps').then((r) => setApps(r.apps)), []);
  useEffect(() => { void load(); }, [load]);

  return (
    <section className="panel admin-card" aria-labelledby="h-apps">
      <h2 id="h-apps" className="row">
        Sign-in apps
        <HelpTip label="Sign-in apps">Quilark’s own developer app per network. When one is on, users tap “Sign in” instead of making their own app. Posts count toward the daily limits you set here, because some networks bill the app owner (X charges per post).</HelpTip>
      </h2>
      {!apps ? <p className="muted" aria-busy="true">Loading…</p> : (
        <ul className="list">
          {apps.map((a) => (
            <li key={a.id} className="list-row">
              <div className="list-main">
                <div className="list-title">{a.name}</div>
                <div className="list-sub">
                  {!a.app ? <span>Not set</span> : (
                    <>
                      <span className="row"><span className={`dot ${a.app.enabled ? 'dot-ok' : ''}`} aria-hidden />{a.app.enabled ? 'On' : 'Off'}</span>
                      <span className="num">{a.usedToday}/{a.app.dailyCap} today</span>
                      <span className="num">{a.channels} {a.channels === 1 ? 'channel' : 'channels'}</span>
                    </>
                  )}
                </div>
              </div>
              <button className="btn btn-ghost btn-icon" onClick={() => setEditing(a)} aria-label={`Edit ${a.name} app`}><Pencil aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing ? `${editing.name} app` : ''}>
        {editing && <AppForm a={editing} onDone={async () => { setEditing(null); await load(); }} />}
      </Sheet>
    </section>
  );
}

function AppForm({ a, onDone }: { a: SharedApp; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api(`/api/admin/apps/${a.id}`, {
        method: 'PUT',
        json: { clientId: f.get('clientId'), clientSecret: f.get('clientSecret'), enabled: f.get('enabled') === 'on', wsDailyCap: f.get('wsDailyCap'), dailyCap: f.get('dailyCap') },
      });
      toast('Saved.');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/api/admin/apps/${a.id}`, { method: 'DELETE' });
      toast('Removed.');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove.');
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save}>
      <p className="muted row">Setup <HelpTip label={`Set up ${a.name}`}>{a.setup}</HelpTip></p>
      <a className="notice" href={a.console} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open the developer console</a>
      <Field label="Redirect URL" help="Paste this into the app’s allowed redirect URLs.">
        <div className="row">
          <input className="input" readOnly aria-label="Redirect URL" value={a.redirectUri} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Copy redirect URL"
            onClick={() => navigator.clipboard.writeText(a.redirectUri).then(() => toast('Copied.'), () => toast('Copy failed.', true))}><Copy aria-hidden /></button>
        </div>
      </Field>
      <Field label={a.id === 'tiktok' ? 'Client key' : 'Client ID'}>
        <input className="input" name="clientId" required defaultValue={a.app?.clientId} autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={200} />
      </Field>
      <Field label="Client secret" hint={a.app ? `Saved: ${a.app.masked}. Leave empty to keep it.` : undefined}>
        <input className="input" name="clientSecret" type="password" required={!a.app} autoComplete="off" spellCheck={false} maxLength={300} />
      </Field>
      <div className="row row-wrap">
        <Field label="Posts a day per user" help="Per workspace, per UTC day. 0 stops posting through this app.">
          <input className="input" name="wsDailyCap" type="number" min={0} max={1000} required defaultValue={a.app?.wsDailyCap ?? (a.id === 'xoauth' ? 5 : 10)} inputMode="numeric" />
        </Field>
        <Field label="Posts a day, everyone" help="All users together, per UTC day. Your cost ceiling on networks that bill per post.">
          <input className="input" name="dailyCap" type="number" min={0} max={100000} required defaultValue={a.app?.dailyCap ?? (a.id === 'xoauth' ? 50 : 200)} inputMode="numeric" />
        </Field>
      </div>
      <label className="row switch-row">
        <input type="checkbox" name="enabled" defaultChecked={a.app?.enabled ?? true} />
        <span>On for users</span>
        <HelpTip label="On for users">Off: no new sign-ins and no posts through this app. Channels made with it ask their owners to add their own app.</HelpTip>
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        {a.app && (confirmDelete
          ? <button type="button" className="btn btn-danger" onClick={remove} disabled={busy}>Remove for {a.channels} {a.channels === 1 ? 'channel' : 'channels'}?</button>
          : <button type="button" className="btn btn-quiet" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden />Remove</button>)}
        <span className="spacer" />
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}

interface XRead {
  id: string;
  name: string;
  keyLabel: string;
  keyUrl: string;
  note: string;
  callUsd: number | null; // the most one check costs; null when only posts are billed
  defaults: { ws: number; all: number };
  token: { masked: string; enabled: boolean; wsDailyCap: number; dailyCap: number } | null;
  usedToday: number;
  balanceUsd: number | null;
  checkHours: number | null;
}

interface XPush { masked: string; enabled: boolean; dailyCap: number; usedToday: number; watching?: number; refused?: string[]; error?: string | null }
interface XMonitor { accounts: { id: string; name: string }[]; chosen: string | null; on: boolean; error: string | null }
const ALERT_USD = 0.005; // docs.x.com, Dec 2026

/** Whole days the credit lasts at least: the daily cap used in full, at the highest price a check can cost. */
const daysLeft = (x: XRead) => (x.balanceUsd !== null && x.callUsd && x.token?.dailyCap ? Math.floor(x.balanceUsd / (x.callUsd * x.token.dailyCap)) : null);

/** The random wait between checks of an account: 2/3 to 4/3 of the average. */
function waitRange(hours: number): string {
  const [lo, hi] = [(hours * 2) / 3, (hours * 4) / 3];
  return hi <= 1.5 ? `${Math.round(lo * 60)}\u2013${Math.round(hi * 60)} min` : `${Math.round(lo * 10) / 10}\u2013${Math.round(hi * 10) / 10} h`;
}

/** One token per X reader that every user's X account sources read through, unless a user pastes their own. */
function XReadPanel() {
  const [list, setList] = useState<XRead[] | null>(null);
  const [editing, setEditing] = useState<XRead | null>(null);
  const [push, setPush] = useState<XPush | null>(null);
  const [pushOpen, setPushOpen] = useState(false);
  const [monitor, setMonitor] = useState<XMonitor | null>(null);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const load = useCallback(() => api<{ providers: XRead[]; push: XPush | null; monitor: XMonitor }>('/api/admin/xread').then((r) => { setList(r.providers); setPush(r.push); setMonitor(r.monitor); }), []);
  useEffect(() => { void load(); }, [load]);

  return (
    <section className="panel admin-card" aria-labelledby="h-xread">
      <h2 id="h-xread" className="row">
        X reading
        <HelpTip label="X reading">A key saved here is shared, so users add X accounts by just pasting links. Reads bill your account there; two daily caps hold the cost. The X API is checked hourly. The unofficial ones bill empty checks too, so each account is checked at random, every 30–60 min at best, or slower to make the daily cap last. That takes about 32 reads a day per account. They aren’t run by X and could close: add small amounts.</HelpTip>
      </h2>
      {!list ? <p className="muted" aria-busy="true">Loading…</p> : (
        <ul className="list">
          {list.map((x) => {
            const days = daysLeft(x);
            return (
              <li key={x.id} className="list-row">
                <div className="list-main">
                  <span>{x.name}</span>
                  <div className="list-sub">
                    {!x.token ? <span>Not set</span> : (
                      <>
                        <span className="row"><span className={`dot ${x.token.enabled ? 'dot-ok' : ''}`} aria-hidden />{x.token.enabled ? 'On' : 'Off'}</span>
                        <span className="num">{x.token.masked}</span>
                        <span className="num">{x.usedToday}/{x.token.dailyCap} reads today</span>
                        {x.checkHours !== null && x.token.enabled && <span className="num">Every {waitRange(x.checkHours)}</span>}
                        {x.callUsd !== null && x.id !== 'twexapi' && <span className="num">{x.balanceUsd === null ? 'Balance unknown' : `$${x.balanceUsd.toFixed(2)} left${days === null ? '' : `, at least ${days} ${days === 1 ? 'day' : 'days'}`}`}</span>}
                      </>
                    )}
                  </div>
                </div>
                <button className="btn btn-ghost btn-icon" onClick={() => setEditing(x)} aria-label={`Edit ${x.name}`}><Pencil aria-hidden /></button>
              </li>
            );
          })}
          <li className="list-row">
            <div className="list-main">
              <span>Instant alerts (official API)</span>
              <div className="list-sub">
                {!push ? <span>Not set</span> : (
                  <>
                    <span className="row"><span className={`dot ${push.error ? 'dot-bad' : push.enabled ? 'dot-ok' : ''}`} aria-hidden />{push.error ? 'Not working' : push.enabled ? 'On' : 'Off'}</span>
                    <span className="num">{push.watching ?? 0} {push.watching === 1 ? 'account' : 'accounts'}</span>
                    <span className="num">{push.usedToday}/{push.dailyCap} alerts today</span>
                  </>
                )}
              </div>
              {push?.error && <p className="field-error">{push.error}</p>}
              {!push?.error && !!push?.refused?.length && <p className="field-error">X won’t alert for {push.refused.join(', ')}. Checked hourly instead.</p>}
            </div>
            <button className="btn btn-ghost btn-icon" onClick={() => setPushOpen(true)} aria-label="Edit instant alerts"><Pencil aria-hidden /></button>
          </li>
          <li className="list-row">
            <div className="list-main">
              <span>Free alert (TwitterAPIs)</span>
              <div className="list-sub">
                {!monitor?.chosen ? <span>Not set</span> : (
                  <>
                    <span className="row"><span className={`dot ${monitor.error ? 'dot-bad' : monitor.on ? 'dot-ok' : ''}`} aria-hidden />{monitor.error ? 'Not working' : monitor.on ? 'On' : 'Off'}</span>
                    <span>{monitor.accounts.find((a) => a.id === monitor.chosen)?.name ?? 'Account not followed now'}</span>
                  </>
                )}
              </div>
              {monitor?.error && <p className="field-error">{monitor.error}</p>}
            </div>
            <button className="btn btn-ghost btn-icon" onClick={() => setMonitorOpen(true)} aria-label="Edit free alert"><Pencil aria-hidden /></button>
          </li>
        </ul>
      )}
      <Sheet open={pushOpen} onClose={() => setPushOpen(false)} title="Instant alerts">
        <XPushForm push={push} ready={!!list?.find((x) => x.id === 'x')?.token} reload={load} onDone={() => setPushOpen(false)} />
      </Sheet>
      <Sheet open={monitorOpen} onClose={() => setMonitorOpen(false)} title="Free alert">
        {monitor && <XMonitorForm monitor={monitor} reload={load} onDone={() => setMonitorOpen(false)} />}
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing?.name ?? ''}>
        {editing && <XReadForm key={editing.id} x={editing} onDone={async () => { setEditing(null); await load(); }} />}
      </Sheet>
    </section>
  );
}

/** X tells Quilark the moment an account posts. Needs the official Bearer token above, plus the same app's secret. */
function XPushForm({ push, ready, reload, onDone }: { push: XPush | null; ready: boolean; reload: () => Promise<void>; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [alerts, setAlerts] = useState(String(push?.dailyCap ?? 50));

  async function run(work: () => Promise<unknown>, msg: string) {
    setBusy(true);
    setError('');
    try {
      const r = (await work()) as { warning?: string };
      toast(r?.warning ?? msg, !!r?.warning);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
      await reload().catch(() => undefined);
    }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(() => api('/api/admin/xpush', { method: 'PUT', json: { secret: f.get('secret'), enabled: f.get('enabled') === 'on', dailyCap: alerts } }), 'Saved.');
  }

  if (!ready) return <p className="muted">First save the Bearer token under X API (official).</p>;
  return (
    <form className="stack" onSubmit={save}>
      <a className="notice" href="https://console.x.com" target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open console.x.com</a>
      <Field label="API Key Secret or Client Secret" hint={push ? `Saved: ${push.masked}. Leave empty to keep it.` : 'From the same X app as the Bearer token.'}>
        <input className="input" name="secret" type="password" required={!push} autoComplete="off" spellCheck={false} maxLength={500} />
      </Field>
      <Field label="Alerts a day, everyone" hint={`At most about $${((Number(alerts) || 0) * ALERT_USD * 30).toFixed(2)} a month`} help="X bills each alert, about $0.005 (Dec 2026), replies and reposts included. The hourly check reads each post once more, as a backup, which X may bill too. At the limit, alerts stop until 00:00 UTC and accounts are checked hourly. Also set a spending limit in the X console.">
        <input className="input num" type="number" min={0} max={100000} required value={alerts} onChange={(e) => setAlerts(e.target.value)} inputMode="numeric" />
      </Field>
      <label className="row switch-row">
        <input type="checkbox" name="enabled" defaultChecked={push?.enabled ?? true} />
        <span>On</span>
        <HelpTip label="Instant alerts">Works for accounts added with X API (official) through Quilark&rsquo;s shared token. Turn on &ldquo;Right away&rdquo; in the automation too, or its posts are still spread over the day.</HelpTip>
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        {push && (confirmDelete
          ? <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run(() => api('/api/admin/xpush', { method: 'DELETE' }), 'Removed.')}>Remove instant alerts?</button>
          : <button type="button" className="btn btn-quiet" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden />Remove</button>)}
        <span className="spacer" />
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}

/** TwitterAPIs watches one account for free and tells Quilark about a minute after it posts. */
function XMonitorForm({ monitor, reload, onDone }: { monitor: XMonitor; reload: () => Promise<void>; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const accountId = String(new FormData(e.currentTarget).get('account')) || null;
    setBusy(true);
    setError('');
    try {
      await api('/api/admin/xmonitor', { method: 'PUT', json: { accountId } });
      toast(accountId ? 'Free alert is on.' : 'Free alert is off.');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
      await reload().catch(() => undefined);
    }
  }

  if (!monitor.accounts.length && !monitor.chosen) return <p className="muted">First add an X account with TwitterAPIs in Sources.</p>;
  const known = monitor.accounts.some((a) => a.id === monitor.chosen);
  return (
    <form className="stack" onSubmit={save}>
      <Field label="Account" help="TwitterAPIs watches one account for free and usually alerts within about a minute, with no promised speed. Its posts are still checked the normal way too, as a backup. Turn on “Right away” in the automation, or posts are still spread over the day.">
        <select className="select" name="account" defaultValue={known ? monitor.chosen! : ''}>
          <option value="">None</option>
          {monitor.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        <span className="spacer" />
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}

function XReadForm({ x, onDone }: { x: XRead; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const r = await api<{ warning?: string }>(`/api/admin/xread/${x.id}`, {
        method: 'PUT',
        json: { token: f.get('token'), enabled: f.get('enabled') === 'on', wsDailyCap: f.get('wsDailyCap'), dailyCap: f.get('dailyCap') },
      });
      toast(r.warning ?? 'Saved.', !!r.warning);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      const r = await api<{ warning?: string }>(`/api/admin/xread/${x.id}`, { method: 'DELETE' });
      toast(r.warning ?? 'Removed.', !!r.warning);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove.');
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save}>
      <a className="notice" href={x.keyUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open {new URL(x.keyUrl).hostname}</a>
      <p className="muted small">{x.note}{x.callUsd !== null && ' Prices: Dec 2026.'}</p>
      <Field label={x.keyLabel} hint={x.token ? `Saved: ${x.token.masked}. Leave empty to keep it.` : x.id === 'x' ? 'App-only Bearer token from your X app.' : 'Only the API key. Never your X password or cookies.'}>
        <input className="input" name="token" type="password" required={!x.token} autoComplete="off" spellCheck={false} maxLength={4000} />
      </Field>
      <div className="row row-wrap">
        <Field label="Reads a day per user" help="Per workspace, per UTC day. 0 stops shared reading for a user.">
          <input className="input" name="wsDailyCap" type="number" min={0} max={100000} required defaultValue={x.token?.wsDailyCap ?? x.defaults.ws} inputMode="numeric" />
        </Field>
        <Field label="Reads a day, everyone" help={x.callUsd ? `All users together, per UTC day. Your cost ceiling: ${x.defaults.all} reads a day is at most $${(x.callUsd * x.defaults.all * 30).toFixed(2)} a month. Checks are spread over the day to fit.` : 'All users together, per UTC day. Your cost ceiling: each read is up to ~$0.10 (a check of up to 20 posts).'}>
          <input className="input" name="dailyCap" type="number" min={0} max={1000000} required defaultValue={x.token?.dailyCap ?? x.defaults.all} inputMode="numeric" />
        </Field>
      </div>
      <label className="row switch-row">
        <input type="checkbox" name="enabled" defaultChecked={x.token?.enabled ?? true} />
        <span>On for users</span>
        <HelpTip label="On for users">Off: users add X accounts only with their own token; accounts already on the shared token stop until it&rsquo;s on again.</HelpTip>
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        {x.token && (confirmDelete
          ? <button type="button" className="btn btn-danger" onClick={remove} disabled={busy}>Remove the shared token?</button>
          : <button type="button" className="btn btn-quiet" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden />Remove</button>)}
        <span className="spacer" />
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}

function UsersPanel() {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [deleting, setDeleting] = useState<UserRow | null>(null);
  const [confirm, setConfirm] = useState('');
  const [share, setShare] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => { api<{ users: UserRow[]; priorityShare: number }>(`/api/admin/users?q=${encodeURIComponent(q)}`).then((r) => { setUsers(r.users); setShare(r.priorityShare); }).catch(() => setUsers([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);

  async function setPlan(u: UserRow, plan: UserRow['plan']) {
    try {
      await api(`/api/admin/users/${u.id}/plan`, { method: 'PUT', json: { plan } });
      setUsers((list) => list?.map((x) => (x.id === u.id ? { ...x, plan } : x)) ?? null);
      toast(`${u.email} is on ${plan === 'pro' ? 'Pro' : 'Free'}.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
  }

  async function saveShare(n: number) {
    const before = share;
    setShare(n);
    try {
      await api('/api/admin/priority-share', { method: 'PUT', json: { share: n } });
      toast(`Priority users go first in ${n}% of slots.`);
    } catch (e) {
      setShare(before);
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
  }

  async function setPriority(u: UserRow, priority: boolean) {
    try {
      await api(`/api/admin/users/${u.id}/priority`, { method: 'PUT', json: { priority } });
      setUsers((list) => list?.map((x) => (x.id === u.id ? { ...x, priority } : x)) ?? null);
      toast(priority ? `${u.email} goes first.` : `${u.email} waits in line.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
  }

  async function remove() {
    if (!deleting) return;
    try {
      await api(`/api/admin/users/${deleting.id}`, { method: 'DELETE', json: { confirm } });
      setUsers((u) => u?.filter((x) => x.id !== deleting.id) ?? null);
      setDeleting(null);
      toast('Account deleted.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed.', true);
    }
  }

  return (
    <section className="panel admin-card" aria-labelledby="h-users">
      <h2 id="h-users" className="row">Users <HelpTip label="Priority">Priority users get their stories written and posts sent first in your share of slots. In the rest, everyone else goes first. If one group has nothing waiting, the other gets the slot.</HelpTip></h2>
      {share !== null && (
        <label className="plan-pick share-pick">
          <span>Priority share</span>
          <select className="input" value={share} onChange={(e) => saveShare(Number(e.target.value))}>
            {[...new Set([50, 60, 70, 80, 90, 100, share])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}%</option>)}
          </select>
        </label>
      )}
      <label className="field">
        <span className="sr-only">Search by email</span>
        <span className="search"><Search aria-hidden /><input className="input" type="search" placeholder="Search email" value={q} onChange={(e) => setQ(e.target.value)} autoCapitalize="off" spellCheck={false} /></span>
      </label>
      {!users ? <p className="muted" aria-busy="true">Loading…</p> : users.length === 0 ? <p className="muted">No users found.</p> : (
        <ul className="list users-list">
          {users.map((u) => {
            const created = toMs(u.created);
            const seen = toMs(u.seen);
            return (
              <li key={u.id} className="list-row">
                <div className="list-main">
                  <div className="list-title" dir="auto">{u.email}{u.admin && <span className="chip">You</span>}</div>
                  <div className="list-sub">
                    {created && <span>Joined {ago(created)}</span>}
                    {seen && <span>Seen {ago(seen)}</span>}
                    <span className="num">{u.channels} ch · {u.sent7d} sent 7d</span>
                  </div>
                </div>
                <label className="plan-pick">
                  <span className="sr-only">Plan for {u.email}</span>
                  <select className="input" value={u.plan} onChange={(e) => setPlan(u, e.target.value as UserRow['plan'])}>
                    <option value="free">Free</option>
                    <option value="pro">Pro</option>
                  </select>
                </label>
                <button className="chip-btn" aria-pressed={u.priority} onClick={() => setPriority(u, !u.priority)} aria-label={`Priority for ${u.email}`}>Priority</button>
                {!u.admin && <button className="btn btn-ghost btn-icon" onClick={() => { setDeleting(u); setConfirm(''); }} aria-label={`Delete ${u.email}`}><Trash2 aria-hidden /></button>}
              </li>
            );
          })}
        </ul>
      )}
      <Sheet open={!!deleting} onClose={() => setDeleting(null)} title="Delete account">
        {deleting && (
          <div className="stack">
            <p>Deletes <b dir="auto">{deleting.email}</b> and everything in their workspace. This can’t be undone.</p>
            <Field label="Type their email to confirm">
              <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} />
            </Field>
            <div className="row"><span className="spacer" /><button className="btn btn-danger" onClick={remove} disabled={confirm.trim().toLowerCase() !== deleting.email.toLowerCase()}>Delete</button></div>
          </div>
        )}
      </Sheet>
    </section>
  );
}
