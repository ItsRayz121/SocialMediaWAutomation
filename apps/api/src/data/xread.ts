import type { Env } from '../env';
import { now } from '../ids';
import { refund, takeSlot } from './rate-limit';

/**
 * One X read token the admin sets, shared by everyone who reads X accounts (so a user just adds handles, no token of
 * their own). It is stored in the `platform_app` table under this synthetic platform id, reusing that table's sealed
 * secret and two daily caps; `client_id` is unused. A source with its own sealed token ignores this and bills its own
 * X app instead. Reads through this shared token bill the owner of this token (Quilark's X developer app).
 */
export const XREAD_PLATFORM = 'xread';
const DAY = 86_400_000;

export interface SharedXRead {
  ciphertext: string;
  masked: string;
  enabled: boolean;
  wsDailyCap: number; // reads a user may make through the shared token per UTC day
  dailyCap: number; // reads everyone together may make per UTC day (the cost ceiling)
}

export async function sharedXReadRow(env: Env): Promise<SharedXRead | null> {
  const r = await env.DB.prepare(
    'SELECT secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap FROM platform_app WHERE platform = ?',
  ).bind(XREAD_PLATFORM).first<{ secret_ciphertext: string; secret_masked: string; enabled: number; ws_daily_cap: number; daily_cap: number }>();
  return r ? { ciphertext: r.secret_ciphertext, masked: r.secret_masked, enabled: !!r.enabled, wsDailyCap: r.ws_daily_cap, dailyCap: r.daily_cap } : null;
}

export async function setSharedXRead(
  env: Env,
  v: { ciphertext: string; masked: string; enabled: boolean; wsDailyCap: number; dailyCap: number },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO platform_app (platform, client_id, secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap, updated_at)
     VALUES (?, '', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(platform) DO UPDATE SET secret_ciphertext = excluded.secret_ciphertext, secret_masked = excluded.secret_masked,
       enabled = excluded.enabled, ws_daily_cap = excluded.ws_daily_cap, daily_cap = excluded.daily_cap, updated_at = excluded.updated_at`,
  ).bind(XREAD_PLATFORM, v.ciphertext, v.masked, v.enabled ? 1 : 0, v.wsDailyCap, v.dailyCap, now()).run();
}

/** A new or switched-on token: accounts that failed on the old one are checked within the hour, not after the 6-hour wait. */
export async function wakeSharedXSources(env: Env): Promise<void> {
  await env.DB.prepare('UPDATE source SET fail_count = 0 WHERE owner_workspace_id IS NOT NULL AND api = ? AND secret_ciphertext IS NULL AND fail_count > 0')
    .bind('x').run();
}

export async function deleteSharedXRead(env: Env): Promise<void> {
  await env.DB.prepare('DELETE FROM platform_app WHERE platform = ?').bind(XREAD_PLATFORM).run();
}

/** Reads used today (UTC) through the shared token, everyone together, for the admin panel. */
export async function sharedReadsToday(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT count FROM rate_limit WHERE bucket = ? AND window_start = ?')
    .bind('xread:all', Date.now() - (Date.now() % DAY)).first<{ count: number }>();
  return r?.count ?? 0;
}

/**
 * Takes one read from both daily caps before a billable X call through the shared token. Returns a function that hands
 * both back when X answered with nothing it bills (an error, or no posts), or a reason when a cap is reached. When no
 * answer arrived X may have billed it, so the slot stays used.
 */
export async function takeReadQuota(
  env: Env,
  ws: string,
  shared: SharedXRead,
): Promise<{ ok: true; refund: () => Promise<void> } | { ok: false; error: string }> {
  const wsBucket = `xread:${ws}`;
  const allBucket = 'xread:all';
  if (!(await takeSlot(env, wsBucket, shared.wsDailyCap, DAY))) {
    return { ok: false, error: `You've used today's ${shared.wsDailyCap} X reads through Quilark. More X posts arrive after 00:00 UTC, or add your own X token in Edit.` };
  }
  if (!(await takeSlot(env, allBucket, shared.dailyCap, DAY))) {
    await refund(env, wsBucket, DAY);
    return { ok: false, error: 'Quilark has reached today\u2019s shared X reading limit. More X posts arrive after 00:00 UTC, or add your own X token in Edit.' };
  }
  return { ok: true, refund: async () => { await refund(env, wsBucket, DAY); await refund(env, allBucket, DAY); } };
}
