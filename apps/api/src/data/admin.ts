import type { Env } from '../env';
import { now } from '../ids';

/**
 * The one admin is the account whose email matches the ADMIN_EMAIL Worker secret. It is a secret (not a var) so the
 * address never appears in the public repo: there is no email verification, so an attacker who knew it could
 * register it first if the admin had not. Register the admin account before setting the secret.
 */
export async function isAdmin(env: Env, userId: string): Promise<boolean> {
  const want = (env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  if (!want) return false;
  const u = await env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(userId).first<{ email: string }>();
  return !!u && u.email.trim().toLowerCase() === want;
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
