import { clip, parseXTimeline, redact, toPlainText, X_CATALOG_ID, xAccountId, xErrorMessage, xTimelineBase } from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import { addItems, type SourceRow } from './sources';
import { appUrl } from './telegram';
import { seal, unseal } from './vault';
import { sharedXReadRow } from './xread';

/**
 * The free alert: TwitterAPIs watches one account per TwitterAPIs customer at no cost and calls /api/x/monitor about a
 * minute after a post (docs.twitterapis.com, Dec 2026; no promised speed). The admin picks the account in Admin, from
 * those read through the shared TwitterAPIs key. The normal checks go on, so a missed alert is picked up there.
 *
 * The choice and what is set up at TwitterAPIs are two `app_setting` rows, so a sync can't overwrite a newer choice.
 */
const CHOICE = 'xmonitor';
const STATE = 'xmonitor_state';
const API = 'https://api.twitterapis.com/twitter';
/** An alert older than this is a replay: they retry for 21 minutes. */
const MAX_AGE = 24 * 3_600_000;

/** `secret`: sealed, signs their calls; they show it once. `uid`: the account alerts are on for now. */
interface State { hookId: string; secret: string; tested: boolean; monitorId: string; uid: string | null; error: string | null; at: number }
const EMPTY: State = { hookId: '', secret: '', tested: false, monitorId: '', uid: null, error: null, at: 0 };

const get = async (env: Env, key: string) => (await env.DB.prepare('SELECT value FROM app_setting WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
const put = (env: Env, key: string, value: string) =>
  env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, value, now()).run();

async function readState(env: Env): Promise<State | null> {
  const v = await get(env, STATE);
  return v ? { ...EMPTY, ...JSON.parse(v) } : null;
}

/** Accounts someone reads through the shared TwitterAPIs key: the ones that can be picked. */
export async function monitorable(env: Env): Promise<{ id: string; name: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.url, MAX(s.title) AS title FROM source s WHERE s.catalog_id = '${X_CATALOG_ID}' AND s.owner_workspace_id IS NOT NULL AND s.api = 'twitterapis' AND s.secret_ciphertext IS NULL
       AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = s.id AND w.enabled = 1) GROUP BY s.url ORDER BY title COLLATE NOCASE`,
  ).all<{ url: string; title: string }>();
  return results.map((r) => ({ id: xAccountId(r.url) ?? '', name: r.title })).filter((a) => a.id);
}

/** For the admin panel. */
export async function monitorStatus(env: Env) {
  const [chosen, s, accounts] = [await get(env, CHOICE), await readState(env), await monitorable(env)];
  return { accounts, chosen: chosen || null, on: !!s?.uid && s.uid === chosen && !s.error, error: s?.error ?? null };
}

/** The account whose posts arrive by the free alert right now. */
export async function monitoredId(env: Env): Promise<string | null> {
  const s = await readState(env);
  return s && !s.error ? s.uid : null;
}

export async function chooseMonitor(env: Env, uid: string | null): Promise<string | null> {
  await put(env, CHOICE, uid ?? '');
  return syncMonitor(env);
}

// ---------- TwitterAPIs' side: one webhook, one monitor ----------

class MonitorError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

async function call(key: string, method: string, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method, redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/json', authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new MonitorError('TwitterAPIs didn\u2019t answer. Tries again within the hour.');
  }
  const json: any = await res.json().catch(() => null);
  if (res.ok) return json ?? {};
  if (json?.error === 'customer_slot_limit_reached') throw new MonitorError('Your free TwitterAPIs alert is already in use. Remove the other monitor on its site.', 403);
  if (json?.error === 'capacity_unavailable') throw new MonitorError('TwitterAPIs has no room for free alerts now. Tries again within the hour.', 503);
  const why = typeof json?.message === 'string' && json.message;
  const known = [401, 402, 429].includes(res.status) || res.status >= 500;
  throw new MonitorError([known ? xErrorMessage(res.status, false, 'twitterapis').replace(' in Edit', '') : `TwitterAPIs answered ${res.status}.`, why && `It says: ${toPlainText(why)}`].filter(Boolean).join(' '), res.status);
}

const remove = (key: string, path: string) => call(key, 'DELETE', path).catch((e) => {
  if (!(e instanceof MonitorError && e.status === 404)) throw e; // already gone
});
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const enc = encodeURIComponent;

/**
 * Makes TwitterAPIs match the choice. Runs hourly and after a change; does nothing until an account was picked once.
 * Only touches the webhook at our address and the monitors that call it. Returns the error, if any.
 */
export async function syncMonitor(env: Env): Promise<string | null> {
  const chosen = await get(env, CHOICE);
  if (chosen === null) return null;
  const s = (await readState(env)) ?? { ...EMPTY };
  if (!chosen && !s.hookId && !s.monitorId) return null;
  const save = () => put(env, STATE, JSON.stringify({ ...s, at: now() } satisfies State));
  let key = '';
  try {
    const read = await sharedXReadRow(env, 'twitterapis');
    if (!read) throw new MonitorError('Add the TwitterAPIs key first.');
    key = await unseal(env, read.ciphertext);
    const account = chosen && read.enabled ? (await monitorable(env)).find((a) => a.id === chosen) : undefined;
    const url = `${appUrl(env)}/api/x/monitor`;
    const [hooks, monitors] = await Promise.all([
      call(key, 'GET', '/webhook').then((j) => list(j.webhooks).filter((h) => h?.url === url)),
      call(key, 'GET', '/monitor').then((j) => list(j.monitors)),
    ]);
    const ours = new Set(hooks.map((h) => String(h.id)));
    const mine = monitors.filter((m) => m?.id === s.monitorId || list(m?.webhook_ids).some((id) => ours.has(String(id))));

    const subject = account && `from:${account.name.replace(/^@/, '').toLowerCase()}`;
    const keep = subject ? mine.find((m) => String(m.subject).toLowerCase() === subject) : undefined;
    // Monitors go before webhooks: one left without its webhook would call every other webhook of the account.
    for (const m of mine) if (m !== keep) await remove(key, `/monitor/${enc(m.id)}`);
    if (!keep) { s.monitorId = ''; s.uid = null; }

    if (!account) {
      for (const h of hooks) await remove(key, `/webhook/${enc(h.id)}`);
      Object.assign(s, EMPTY);
      await save();
      return null;
    }

    // A webhook whose secret we don't hold, or that they switched off, is replaced.
    const live = hooks.find((h) => String(h.id) === s.hookId && h.status === 'active' && s.secret);
    if (!live) {
      const h = await call(key, 'POST', '/webhook', { url });
      if (!h.id || typeof h.secret !== 'string' || !h.secret) throw new MonitorError('TwitterAPIs sent something unexpected.');
      Object.assign(s, { hookId: String(h.id), secret: await seal(env, h.secret), tested: false });
      await save(); // shown once: kept before anything else can fail
    }
    const hookIds = [s.hookId];
    if (!keep) {
      const m = await call(key, 'POST', '/monitor', { handle: account.name.replace(/^@/, ''), webhook_ids: hookIds, include_replies: false });
      if (!m.id) throw new MonitorError('TwitterAPIs sent something unexpected.');
      s.monitorId = String(m.id);
      await save();
    } else {
      if (keep.status !== 'active' || list(keep.webhook_ids).map(String).join() !== s.hookId) {
        await call(key, 'POST', `/monitor/${enc(keep.id)}`, { status: 'active', webhook_ids: hookIds });
      }
      s.monitorId = String(keep.id);
    }
    for (const h of hooks) if (String(h.id) !== s.hookId) await remove(key, `/webhook/${enc(h.id)}`);
    // They call us with a signed test message: proves the address and the secret. Tried again hourly until it works.
    if (!s.tested) {
      const t = await call(key, 'POST', `/webhook/${enc(s.hookId)}/test`).catch((e) => {
        if (e instanceof MonitorError && e.status === 502) return { delivered: false };
        throw e;
      });
      if (t.delivered !== true) throw new MonitorError('TwitterAPIs\u2019 test message didn\u2019t reach Quilark. Tries again within the hour.');
      s.tested = true;
    }
    s.uid = account.id;
    s.error = null;
    await save();
    return null;
  } catch (e) {
    const msg = e instanceof MonitorError ? e.message : 'The free alert could not be updated.';
    s.error = clip(key ? redact(msg, [key]) : msg, 300);
    await save();
    return s.error;
  }
}

/** Before the key is removed: takes everything off TwitterAPIs. It costs nothing, so a failure doesn't block. */
export async function removeMonitor(env: Env): Promise<void> {
  if ((await get(env, CHOICE)) === null) return;
  await chooseMonitor(env, null);
  await env.DB.prepare('DELETE FROM app_setting WHERE key IN (?, ?)').bind(CHOICE, STATE).run();
}

// ---------- TwitterAPIs calling us ----------

const hex = (b: string) => (/^([0-9a-f]{2})+$/i.test(b) ? new Uint8Array(b.match(/../g)!.map((x) => parseInt(x, 16))) : null);

/** Checks "t=<time>,v1=<hex HMAC-SHA256 of `time.body`>". Null when nothing is set up. */
export async function monitorSigned(env: Env, header: string, body: ArrayBuffer): Promise<boolean | null> {
  const s = await readState(env);
  if (!s?.secret) return null;
  const t = header.match(/(?:^|,)\s*t=(\d{1,16})(?:,|$)/)?.[1];
  const mac = hex(header.match(/(?:^|,)\s*v1=([0-9a-f]{64})(?:,|$)/i)?.[1] ?? '');
  if (!t || !mac) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(await unseal(env, s.secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const head = enc.encode(`${t}.`);
  const msg = new Uint8Array(head.length + body.byteLength);
  msg.set(head);
  msg.set(new Uint8Array(body), head.length);
  return crypto.subtle.verify('HMAC', key, mac, msg);
}

/** Stores the post of one alert wherever the account is read through the shared key. Returns the workspaces that got it. */
export async function takeMonitorAlert(env: Env, body: any): Promise<string[]> {
  const p = body?.tweet;
  const uid = await get(env, CHOICE);
  if (body?.event !== 'tweet.created' || !p || typeof p !== 'object' || !uid) return [];
  // They watch a @name, which a stranger can take over after a rename.
  const author = p.author?.id ?? p.user?.id;
  if (typeof author === 'string' && author !== uid) return [];
  const { results } = await env.DB.prepare(
    `SELECT s.* FROM source s WHERE s.catalog_id = '${X_CATALOG_ID}' AND s.owner_workspace_id IS NOT NULL AND s.url = ? AND s.api = 'twitterapis' AND s.secret_ciphertext IS NULL
       AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = s.id AND w.enabled = 1) LIMIT 50`,
  ).bind(xTimelineBase('twitterapis', uid)).all<SourceRow>();
  const workspaces: string[] = [];
  for (const s of results) {
    const name = s.title.replace(/^@/, '');
    if (String(body.handle).toLowerCase() !== name.toLowerCase()) continue;
    const items = parseXTimeline('twitterapis', { tweets: [p] }, name).items.filter((i) => (i.publishedAt ?? 0) > now() - MAX_AGE);
    if (items.length && (await addItems(env, s.id, items))) workspaces.push(s.owner_workspace_id!);
  }
  return workspaces;
}
