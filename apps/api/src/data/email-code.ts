import type { Env } from '../env';
import { newId } from '../ids';
import { sendCodeEmail } from './email';
import { allow } from './rate-limit';

/**
 * Proves an address with a 6-digit code typed into the same signed-in account. An emailed link can't do this safely: it
 * would confirm (and open) whichever account asked for it, including one a stranger made with someone else's address.
 */
const TTL = 10 * 60_000;
const idOf = (userId: string) => `email-code:${userId}`;

async function sealCode(env: Env, userId: string, email: string, code: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.BETTER_AUTH_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`email-code\n${userId}\n${email}\n${code}`)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Sends a new code, replacing the last one. Returns an error to show, or null. */
export async function sendEmailCode(env: Env, userId: string, email: string): Promise<string | null> {
  const hour = 60 * 60_000;
  if (!(await allow(env, `ecode:u:${userId}`, 5, hour)) || !(await allow(env, `ecode:to:${email}`, 5, hour))) return 'Too many codes. Try again in an hour.';
  // 32 random bits over a million codes: the bias is far too small to matter.
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0');
  const at = new Date();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM "verification" WHERE identifier = ?').bind(idOf(userId)),
    env.DB.prepare('INSERT INTO "verification" (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(newId('vf'), idOf(userId), await sealCode(env, userId, email, code), new Date(at.getTime() + TTL).toISOString(), at.toISOString(), at.toISOString()),
  ]);
  try { await sendCodeEmail(env, email, code); } catch { return 'Could not send the email. Try again later.'; }
  return null;
}

/** True once for the right code. Ten tries an hour, so a code can't be guessed. */
export async function useEmailCode(env: Env, userId: string, email: string, code: unknown): Promise<boolean> {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return false;
  if (!(await allow(env, `ecode:try:${userId}`, 10, 60 * 60_000))) return false;
  const r = await env.DB.prepare('DELETE FROM "verification" WHERE identifier = ? AND value = ? AND expiresAt > ?')
    .bind(idOf(userId), await sealCode(env, userId, email, code.trim()), new Date().toISOString()).run();
  return r.meta.changes > 0;
}
