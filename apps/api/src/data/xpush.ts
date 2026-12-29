import { clip, parseXTimeline, redact, toPlainText, X_CATALOG_ID, xAccountId, xErrorMessage, xTimelineBase } from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import { takeSlot } from './rate-limit';
import { addItems, type SourceRow } from './sources';
import { appUrl } from './telegram';
import { unseal } from './vault';
import { sharedXReadRow } from './xread';

/**
 * Instant alerts: X calls /api/x/webhook when a watched account posts (X Activity API, docs.x.com, Dec 2026). They
 * cover X accounts read through Quilark's shared official token. X bills each alert (~$0.005), replies and reposts
 * included, and can't filter them, so a daily cap drops every subscription until 00:00 UTC. The hourly check goes on
 * untouched, so an alert that never came is picked up there. It reads (and may bill) each post once more: worth it, as
 * X documents no retries and a skipped post would be gone for good.
 *
 * The app secret is a `platform_app` row like the read tokens; `client_id` holds X's webhook id.
 */
const SLOT = 'xpush';
const BUCKET = 'xpush:all';
const STATUS = 'xpush_status';
const DAY = 86_400_000;
/** Outside calls one sync may make (the free plan allows 50 a run). The hourly sync does the rest. */
const MAX_CHANGES = 30;

export interface XPush { ciphertext: string; masked: string; enabled: boolean; hookId: string; dailyCap: number }
/** `ids`: the accounts X alerts us about. `code`: X's answer when `error` is set. `refused`: accounts X won't watch. */
export interface XPushStatus { watching: number; ids: string[]; refused: string[]; error: string | null; code?: number; at: number }

export async function xPushRow(env: Env): Promise<XPush | null> {
  const r = await env.DB.prepare('SELECT client_id, secret_ciphertext, secret_masked, enabled, daily_cap FROM platform_app WHERE platform = ?').bind(SLOT)
    .first<{ client_id: string; secret_ciphertext: string; secret_masked: string; enabled: number; daily_cap: number }>();
  return r ? { ciphertext: r.secret_ciphertext, masked: r.secret_masked, enabled: !!r.enabled, hookId: r.client_id, dailyCap: r.daily_cap } : null;
}

export async function setXPush(env: Env, v: XPush): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO platform_app (platform, client_id, secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)
     ON CONFLICT(platform) DO UPDATE SET client_id = ?2, secret_ciphertext = ?3, secret_masked = ?4, enabled = ?5, ws_daily_cap = ?6, daily_cap = ?6, updated_at = ?7`,
  ).bind(SLOT, v.hookId, v.ciphertext, v.masked, v.enabled ? 1 : 0, v.dailyCap, now()).run();
}

const saveHook = (env: Env, id: string) => env.DB.prepare('UPDATE platform_app SET client_id = ? WHERE platform = ?').bind(id, SLOT).run();

export async function xAlertsToday(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT count FROM rate_limit WHERE bucket = ? AND window_start = ?').bind(BUCKET, Date.now() - (Date.now() % DAY)).first<{ count: number }>();
  return r?.count ?? 0;
}

export async function xPushStatus(env: Env): Promise<XPushStatus | null> {
  const r = await env.DB.prepare('SELECT value FROM app_setting WHERE key = ?').bind(STATUS).first<{ value: string }>();
  return r ? JSON.parse(r.value) : null;
}

async function saveStatus(env: Env, s: XPushStatus): Promise<XPushStatus> {
  await env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(STATUS, JSON.stringify(s), s.at).run();
  return s;
}

// ---------- X's side: one webhook, one subscription per account ----------

class XApiError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

async function xApi(token: string, method: string, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`https://api.x.com/2${path}`, {
      method, redirect: 'manual', signal: AbortSignal.timeout(12_000),
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new XApiError('X didn\u2019t answer. It tries again within the hour.');
  }
  const json: any = await res.json().catch(() => null);
  if (res.ok) return json ?? {};
  const e = json?.errors?.[0];
  const why = [e?.message, e?.detail, json?.detail, json?.title].find((s) => typeof s === 'string' && s);
  throw new XApiError([xErrorMessage(res.status), why && `X says: ${toPlainText(why)}`].filter(Boolean).join(' '), res.status);
}

/** The id of the webhook at our address: found, made, or checked again by X (marked invalid, or `recheck`: a new secret). */
async function ensureHook(env: Env, token: string, recheck: boolean): Promise<string> {
  const url = `${appUrl(env)}/api/x/webhook`;
  const hooks: any[] = (await xApi(token, 'GET', '/webhooks')).data ?? [];
  const mine = hooks.find((h) => h?.url === url);
  if (mine && mine.valid !== false && !recheck) return String(mine.id);
  const r = mine ? await xApi(token, 'PUT', `/webhooks/${mine.id}`) : await xApi(token, 'POST', '/webhooks', { url });
  const id = mine?.id ?? r.data?.id ?? r.id;
  if (!id || (r.data?.valid ?? r.valid) === false) throw new XApiError('X couldn\u2019t confirm Quilark\u2019s address. Check that the secret belongs to the same X app as the Bearer token.');
  return String(id);
}

/** X accounts that someone reads through the shared official token: id to @name. */
async function watched(env: Env): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare(
    `SELECT s.url, MAX(s.title) AS title FROM source s WHERE s.catalog_id = '${X_CATALOG_ID}' AND s.owner_workspace_id IS NOT NULL AND s.api = 'x' AND s.secret_ciphertext IS NULL
       AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = s.id AND w.enabled = 1) GROUP BY s.url`,
  ).all<{ url: string; title: string }>();
  return new Map(results.map((r) => [xAccountId(r.url) ?? '', r.title] as const).filter(([id]) => id));
}

/**
 * Makes X's subscriptions match the accounts in use. Runs hourly and after a change; does nothing until the admin has
 * set instant alerts up. Off, over the daily cap, or without the shared token on, it removes them all. `recheck` makes
 * X test the webhook again, which proves a new secret is right.
 */
export async function syncXPush(env: Env, recheck = false): Promise<XPushStatus | null> {
  const row = await xPushRow(env);
  if (!row) return null;
  const old = await xPushStatus(env);
  let ids = old?.ids ?? [];
  let watching = old?.watching ?? 0;
  const refused: string[] = [];
  let token = '';
  try {
    const read = await sharedXReadRow(env, 'x');
    if (!read) throw new XApiError('Add the X API Bearer token first.', 401);
    token = await unseal(env, read.ciphertext);
    const on = row.enabled && read.enabled;
    const hookId = on ? await ensureHook(env, token, recheck) : row.hookId;
    if (!hookId) return await saveStatus(env, { watching: 0, ids: [], refused, error: null, at: now() });
    // The app moved to another address: what the webhook at the old one still has is removed, or X goes on billing it.
    const stale = row.hookId && row.hookId !== hookId ? row.hookId : null;
    const all: any[] = (await xApi(token, 'GET', '/activity/subscriptions')).data ?? [];
    // Read after X's list, so an account added meanwhile isn't taken for a leftover.
    const want = on && (await xAlertsToday(env)) < row.dailyCap ? await watched(env) : new Map<string, string>();
    const have = new Set<string>();
    const extra: string[] = [];
    // Only the ones that call this webhook: the X app may be used for other things too.
    for (const s of all) {
      const hook = String(s?.webhook_id);
      if (s?.event_type !== 'post.create' || (hook !== hookId && hook !== stale)) continue;
      const uid = String(s.filter?.user_id);
      if (hook === hookId && want.has(uid) && !have.has(uid)) have.add(uid);
      else extra.push(String(s.subscription_id));
    }
    ids = [...have];
    watching = have.size + extra.length;
    let left = MAX_CHANGES;
    for (const id of extra) {
      if (left-- <= 0) break;
      await xApi(token, 'DELETE', `/activity/subscriptions/${encodeURIComponent(id)}`).catch((e) => {
        if (!(e instanceof XApiError && e.status === 404)) throw e; // another sync just removed it
      });
      watching--;
    }
    if (stale && left >= 0) await xApi(token, 'DELETE', `/webhooks/${stale}`).catch(() => undefined);
    if (hookId !== row.hookId && left >= 0) await saveHook(env, hookId);
    let why: XApiError | null = null;
    for (const [uid, name] of want) {
      if (have.has(uid)) continue;
      if (left-- <= 0) break;
      try {
        await xApi(token, 'POST', '/activity/subscriptions', { event_type: 'post.create', filter: { user_id: uid }, webhook_id: hookId, tag: 'quilark' });
      } catch (e) {
        if (!(e instanceof XApiError)) throw e;
        if (!/duplicate/i.test(e.message)) { // a duplicate: another sync just made it
          // About this account (suspended, protected): the others go on. Anything else would fail for them too.
          if (![400, 403, 404, 422].includes(e.status)) throw e;
          refused.push(name);
          why = e;
          continue;
        }
      }
      ids.push(uid);
      watching++;
    }
    if (why && !ids.length) throw why; // all of them: it's the app, not the accounts
    return await saveStatus(env, { watching, ids, refused, error: null, at: now() });
  } catch (e) {
    const msg = e instanceof XApiError ? e.message : 'Instant alerts could not be updated.';
    return saveStatus(env, { watching, ids, refused, error: clip(token ? redact(msg, [token]) : msg, 300), code: e instanceof XApiError ? e.status : 0, at: now() });
  }
}

const LEFT_AT_X = 'X no longer accepts the saved token, so alerts may still be on there. Delete that app\u2019s webhook in the X console, or X may go on billing them.';

/**
 * Takes the webhook and its subscriptions off X, with the token saved now. `error`: X refused, so nothing was given up.
 * `warning`: the token is dead, so it can't be done from here and mustn't block replacing or removing that token.
 */
export async function clearXPush(env: Env): Promise<{ error?: string; warning?: string }> {
  const row = await xPushRow(env);
  if (!row?.hookId) return {};
  await setXPush(env, { ...row, enabled: false });
  const s = await syncXPush(env);
  const dead = s?.code === 401;
  if (!dead && (s?.error || s?.watching)) return { error: s.error ?? 'Not all alerts are removed yet. Try again.' };
  const read = await sharedXReadRow(env, 'x');
  if (!dead && read) await xApi(await unseal(env, read.ciphertext), 'DELETE', `/webhooks/${row.hookId}`).catch(() => undefined); // free, and useless without subscriptions
  await setXPush(env, { ...row, hookId: '' });
  return dead ? { warning: LEFT_AT_X } : {};
}

/** Clears X's side, then forgets the saved secret. When X refuses, the row stays (off) to try again. */
export async function removeXPush(env: Env): Promise<{ error?: string; warning?: string }> {
  const r = await clearXPush(env);
  if (r.error) return r;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM platform_app WHERE platform = ?').bind(SLOT),
    env.DB.prepare('DELETE FROM app_setting WHERE key = ?').bind(STATUS),
  ]);
  return r;
}

/** Accounts whose posts arrive by alert right now. */
export async function instantIds(env: Env): Promise<Set<string>> {
  const s = await xPushStatus(env);
  return new Set(s && !s.error && (await xPushRow(env))?.enabled ? s.ids : []);
}

// ---------- X calling us ----------

/** base64 HMAC-SHA256, as X writes it: "sha256=...". */
export async function xSign(secret: string, body: string | ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, typeof body === 'string' ? new TextEncoder().encode(body) : body));
  return `sha256=${btoa(String.fromCharCode(...mac))}`;
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Replies and reposts trigger alerts too; the hourly check leaves them out, so this does as well. Quotes stay. */
function isOwnPost(p: any): boolean {
  if (p.in_reply_to_tweet_id || p.in_reply_to_post_id || p.in_reply_to_user_id) return false;
  if (list(p.referenced_tweets ?? p.referenced_posts).some((r) => /^(replied_to|retweeted|reposted)$/.test(r?.type))) return false;
  return !/^RT @\w+:/.test(p.text);
}

/**
 * Stores the post of one alert in every workspace that follows the account through the shared token. Returns the
 * workspaces that got it (none when it's a reply, a repost or one they had), and whether the daily cap is used up.
 */
export async function takeXAlert(env: Env, row: XPush, body: any): Promise<{ workspaces: string[]; full: boolean }> {
  const d = body?.data;
  const p = d?.payload;
  if (d?.event_type !== 'post.create' || !p || typeof p !== 'object') return { workspaces: [], full: false };
  const full = !(await takeSlot(env, BUCKET, row.dailyCap, DAY));
  const uid = String(p.author_id ?? d.filter?.user_id);
  const workspaces: string[] = [];
  if (!row.enabled || !/^\d{1,19}$/.test(uid) || typeof p.text !== 'string' || !isOwnPost(p)) return { workspaces, full };
  const { results } = await env.DB.prepare(
    `SELECT s.* FROM source s WHERE s.catalog_id = '${X_CATALOG_ID}' AND s.owner_workspace_id IS NOT NULL AND s.url = ? AND s.api = 'x' AND s.secret_ciphertext IS NULL
       AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = s.id AND w.enabled = 1) LIMIT 50`,
  ).bind(xTimelineBase('x', uid)).all<SourceRow>();
  for (const s of results) {
    const { items } = parseXTimeline('x', { data: [p], includes: d.includes }, s.title.replace(/^@/, ''));
    if (items.length && (await addItems(env, s.id, items))) workspaces.push(s.owner_workspace_id!);
  }
  return { workspaces, full };
}
