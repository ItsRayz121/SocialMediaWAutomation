import type { Env } from '../env';
import { now } from '../ids';
import { emailOn } from './email';

/**
 * The one admin is the account whose email matches the ADMIN_EMAIL Worker secret. It is a secret (not a var) so the
 * address never appears in the public repo. Until account email is set up there is no verification, so register the
 * admin account before setting the secret; once email is on, the admin must also have confirmed the address.
 */
export async function isAdmin(env: Env, userId: string): Promise<boolean> {
  const want = (env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  if (!want) return false;
  const u = await env.DB.prepare('SELECT email, emailVerified FROM "user" WHERE id = ?').bind(userId).first<{ email: string; emailVerified: number }>();
  if (!u || u.email.trim().toLowerCase() !== want) return false;
  // Once account email works, the admin must have confirmed the address: that closes the "register it first" gap.
  return emailOn(env) ? !!u.emailVerified : true;
}

/** Server-wide switches the admin can flip. Stored in app_setting as '1' / '0'. */
export const SWITCHES = ['signups_closed', 'free_ai_paused'] as const;
export type Switch = (typeof SWITCHES)[number];

export async function getSwitch(env: Env, key: Switch): Promise<boolean> {
  const r = await env.DB.prepare('SELECT value FROM app_setting WHERE key = ?').bind(key).first<{ value: string }>();
  return r?.value === '1';
}

export async function setSwitch(env: Env, key: Switch, on: boolean) {
  await env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(key, on ? '1' : '0', now()).run();
}

/**
 * Priority share: the percent of writing and sending slots where priority users go first. In the other slots everyone
 * else goes first. A group with nothing waiting gives its slots to the other, so no slot is wasted.
 */
export const PRIORITY_SHARE_KEY = 'priority_share';
export const DEFAULT_PRIORITY_SHARE = 80;

export async function getPriorityShare(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT value FROM app_setting WHERE key = ?').bind(PRIORITY_SHARE_KEY).first<{ value: string }>();
  const n = r ? Number(r.value) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : DEFAULT_PRIORITY_SHARE;
}

export async function setPriorityShare(env: Env, share: number) {
  await env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(PRIORITY_SHARE_KEY, String(share), now()).run();
}

/**
 * Whether priority users go first in the minute holding t. Minute × 37 mod 100 visits every value 0–99 once in any
 * 100 minutes (37 and 100 share no factor), so exactly `share` of every 100 minutes favour priority, spread out.
 */
export const priorityFirst = (share: number, t: number) => (Math.floor(t / 60_000) * 37) % 100 < share;

/** SQL for a row's workspace priority (1 or 0). */
export const priorityOf = (wsCol: string) => `(SELECT priority FROM workspace WHERE workspace.id = ${wsCol})`;

/** ORDER BY term: priority workspaces first, or last. */
export const priorityOrder = (wsCol: string, first: boolean) => `${priorityOf(wsCol)} ${first ? 'DESC' : 'ASC'}`;
