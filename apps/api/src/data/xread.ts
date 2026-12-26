import { X_CATALOG_ID, X_OWN_HOURS, X_PROVIDERS, xProvider, type XProviderId } from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import { safeFetch } from './fetch';
import { refund, takeSlot } from './rate-limit';
import { unseal } from './vault';

/**
 * One X read token per provider the admin sets, shared by everyone who reads X accounts (so a user just adds handles, no token of
 * their own). It is stored in the `platform_app` table under a synthetic platform id, reusing that table's sealed
 * secret and two daily caps; `client_id` is unused. A source with its own sealed token ignores this and bills its own
 * X app instead. Reads through this shared token bill the owner of this token (Quilark's X developer app).
 */
const slot = (provider: XProviderId) => (provider === 'x' ? 'xread' : `xread:${provider}`);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface SharedXRead {
  ciphertext: string;
  masked: string;
  enabled: boolean;
  wsDailyCap: number; // reads a user may make through the shared token per UTC day
  dailyCap: number; // reads everyone together may make per UTC day (the cost ceiling)
}

export async function sharedXReadRow(env: Env, provider: XProviderId): Promise<SharedXRead | null> {
  const r = await env.DB.prepare(
    'SELECT secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap FROM platform_app WHERE platform = ?',
  ).bind(slot(provider)).first<{ secret_ciphertext: string; secret_masked: string; enabled: number; ws_daily_cap: number; daily_cap: number }>();
  return r ? { ciphertext: r.secret_ciphertext, masked: r.secret_masked, enabled: !!r.enabled, wsDailyCap: r.ws_daily_cap, dailyCap: r.daily_cap } : null;
}

export async function setSharedXRead(
  env: Env,
  provider: XProviderId,
  v: { ciphertext: string; masked: string; enabled: boolean; wsDailyCap: number; dailyCap: number },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO platform_app (platform, client_id, secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap, updated_at)
     VALUES (?, '', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(platform) DO UPDATE SET secret_ciphertext = excluded.secret_ciphertext, secret_masked = excluded.secret_masked,
       enabled = excluded.enabled, ws_daily_cap = excluded.ws_daily_cap, daily_cap = excluded.daily_cap, updated_at = excluded.updated_at`,
  ).bind(slot(provider), v.ciphertext, v.masked, v.enabled ? 1 : 0, v.wsDailyCap, v.dailyCap, now()).run();
}

/** Providers whose shared token is on, in the order they're listed. */
export async function sharedXProviders(env: Env): Promise<XProviderId[]> {
  const { results } = await env.DB.prepare("SELECT platform FROM platform_app WHERE (platform = 'xread' OR platform LIKE 'xread:%') AND enabled = 1").all<{ platform: string }>();
  const on = new Set(results.map((r) => r.platform));
  return X_PROVIDERS.map((p) => p.id).filter((id) => on.has(slot(id)));
}

/** A new or switched-on token: accounts whose last check failed or was refused are checked on the next ticks. */
export async function wakeSharedXSources(env: Env, provider: XProviderId): Promise<void> {
  await env.DB.prepare('UPDATE source SET fail_count = 0, last_fetched_at = NULL WHERE owner_workspace_id IS NOT NULL AND api = ? AND secret_ciphertext IS NULL AND last_ok = 0')
    .bind(provider).run();
}

export async function deleteSharedXRead(env: Env, provider: XProviderId): Promise<void> {
  await env.DB.prepare('DELETE FROM platform_app WHERE platform = ?').bind(slot(provider)).run();
}

/** Reads used today (UTC) through the shared token, everyone together, for the admin panel. */
export async function sharedReadsToday(env: Env, provider: XProviderId): Promise<number> {
  const r = await env.DB.prepare('SELECT count FROM rate_limit WHERE bucket = ? AND window_start = ?')
    .bind(`${slot(provider)}:all`, Date.now() - (Date.now() % DAY)).first<{ count: number }>();
  return r?.count ?? 0;
}

/**
 * Takes one read from both daily caps before a billable X call through the shared token. Returns a function that hands
 * both back when X answered with nothing it bills (an error, or no posts), or a reason when a cap is reached. When no
 * answer arrived X may have billed it, so the slot stays used.
 */
export async function takeReadQuota(
  env: Env,
  provider: XProviderId,
  ws: string,
  shared: SharedXRead,
): Promise<{ ok: true; refund: () => Promise<void> } | { ok: false; error: string }> {
  const wsBucket = `${slot(provider)}:${ws}`;
  const allBucket = `${slot(provider)}:all`;
  if (!(await takeSlot(env, wsBucket, shared.wsDailyCap, DAY))) {
    return { ok: false, error: `You've used today's ${shared.wsDailyCap} X reads through Quilark. More X posts arrive after 00:00 UTC, or add your own X token in Edit.` };
  }
  if (!(await takeSlot(env, allBucket, shared.dailyCap, DAY))) {
    await refund(env, wsBucket, DAY);
    return { ok: false, error: 'Quilark has reached today\u2019s shared X reading limit. More X posts arrive after 00:00 UTC, or add your own X token in Edit.' };
  }
  return { ok: true, refund: async () => { await refund(env, wsBucket, DAY); await refund(env, allBucket, DAY); } };
}

/**
 * Whether an error answer cost nothing, so its slot can be handed back. X never bills errors. The unofficial readers
 * say so for most, but some bill a 404 and others don't say (Dec 2026), so 403 and 404 keep their slot.
 */
export const errorUnbilled = (provider: XProviderId, status: number) => status > 0 && (provider === 'x' || (status !== 403 && status !== 404));

/** With room in the cap, an account is checked every 30 to 60 minutes, so 45 on average (32 a day). */
const FASTEST = 45 * 60_000;

/**
 * Average time between checks of an account, per unofficial reader. They bill empty checks too, so a shared key's daily
 * cap is spread over the day (5 accounts on 40 reads a day: one check each about every 3 hours) and can't be gone by the
 * morning. Each wait on a shared key is random, from 2/3 to 4/3 of this (see refreshKeyedSources).
 */
export async function readerGaps(env: Env): Promise<{ id: XProviderId; own: number; shared: number }[]> {
  const [rows, use] = await env.DB.batch<any>([
    env.DB.prepare("SELECT platform, ws_daily_cap, daily_cap FROM platform_app WHERE platform LIKE 'xread:%' AND enabled = 1"),
    env.DB.prepare(
      `SELECT api, SUM(n) AS total, MAX(n) AS most FROM (
         SELECT s.api, COUNT(*) AS n FROM source s WHERE s.catalog_id = '${X_CATALOG_ID}' AND s.owner_workspace_id IS NOT NULL AND s.secret_ciphertext IS NULL
           AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = s.id AND w.enabled = 1) GROUP BY s.api, s.owner_workspace_id)
       GROUP BY api`, // the literal lets SQLite use the index of migration 0021 instead of reading every source
    ),
  ]);
  const own = X_OWN_HOURS * HOUR;
  const spread = (n: number, cap: number) => (cap > 0 ? (DAY * n) / cap : DAY);
  return X_PROVIDERS.filter((p) => p.callUsd).map(({ id }) => {
    const row = rows!.results.find((r) => r.platform === slot(id));
    const n = use!.results.find((r) => r.api === id);
    if (!row) return { id, own, shared: own };
    return { id, own, shared: Math.min(DAY, Math.max(FASTEST, spread(n?.total ?? 0, row.daily_cap), spread(n?.most ?? 0, row.ws_daily_cap))) };
  });
}

/** Where each reader tells what's left on a key, for free, in dollars. TwexAPI has a call too, but doesn't document its answer. */
const BALANCE: Partial<Record<XProviderId, { url: string; usd: (j: any) => unknown }>> = {
  twitterapis: { url: 'https://api.twitterapis.com/account/me', usd: (j) => j?.credits_remaining },
  socialdata: { url: 'https://api.socialdata.tools/user/balance', usd: (j) => j?.balance_usd },
  tweetapi: { url: 'https://api.tweetapi.com/tw-v2/account/usage', usd: (j) => j?.data?.availableUnits * xProvider('tweetapi').callUsd! },
  getxapi: { url: 'https://api.getxapi.com/account/me', usd: (j) => j?.balance_total ?? j?.credits_remaining },
};

/** Dollars left on a shared key, or null when it can't be read. */
export async function readerBalance(env: Env, provider: XProviderId, s: SharedXRead): Promise<number | null> {
  const b = BALANCE[provider];
  if (!b) return null;
  try {
    const key = await unseal(env, s.ciphertext);
    const res = await safeFetch(b.url, {
      headers: { accept: 'application/json', ...(provider === 'tweetapi' ? { 'x-api-key': key } : { authorization: `Bearer ${key}` }) },
      allowHttp: false, redirects: false, timeoutMs: 5000,
    });
    const n = b.usd(JSON.parse(res.body));
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
