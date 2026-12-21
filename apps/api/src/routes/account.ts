import { Hono } from 'hono';
import { createAuth } from '../auth';
import { audit } from '../data/audit';
import { emailOn } from '../data/email';
import { sendEmailCode, useEmailCode } from '../data/email-code';
import { allow } from '../data/rate-limit';
import { deleteUser, isPlaceholder } from '../data/telegram-account';
import type { AppEnv } from '../env';
import { newId } from '../ids';

export const account = new Hono<AppEnv>();

const emailOf = async (c: { env: AppEnv['Bindings'] }, id: string) =>
  (await c.env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(id).first<{ email: string }>())?.email ?? null;

const cleanEmail = (v: unknown) => {
  const email = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isPlaceholder(email) ? null : email;
};
const TAKEN = 'That email already has an account. To use that one, sign in to it on the website and link Telegram there.';
/** In use, or the admin's address while nothing can prove it (same answer, so it can't be used to find that address). */
const isTaken = async (env: AppEnv['Bindings'], email: string) =>
  (!emailOn(env) && email === (env.ADMIN_EMAIL ?? '').trim().toLowerCase()) || !!(await env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email).first());

/** Emails a code: to the address being added, or to the account's own address while it isn't confirmed. */
account.post('/account/email/code', async (c) => {
  if (!emailOn(c.env)) return c.json({ error: 'Email is not set up on this server.' }, 400);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const own = await emailOf(c, c.var.userId);
  if (!own) return c.json({ error: 'Not found' }, 404);
  const adding = isPlaceholder(own);
  const email = adding ? cleanEmail(body.email) : own;
  if (!email) return c.json({ error: 'Enter a valid email.' }, 400);
  if (adding && (await isTaken(c.env, email))) return c.json({ error: TAKEN }, 409);
  const error = await sendEmailCode(c.env, c.var.userId, email);
  return error ? c.json({ error }, 429) : c.json({ ok: true });
});

const WRONG_CODE = 'That code is wrong or expired.';

/** Confirms the account's own address. */
account.post('/account/email/verify', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const own = await emailOf(c, c.var.userId);
  if (!own || isPlaceholder(own) || !(await useEmailCode(c.env, c.var.userId, own, body.code))) return c.json({ error: WRONG_CODE }, 400);
  await c.env.DB.prepare('UPDATE "user" SET emailVerified = 1, updatedAt = ? WHERE id = ? AND email = ?').bind(new Date().toISOString(), c.var.userId, own).run();
  return c.json({ ok: true });
});

/**
 * Gives an account that started in Telegram an email and password, so it also opens on the website. Once only. When the
 * server can send email, the address must first be proven with a code (POST /account/email/code).
 */
account.post('/account/email', async (c) => {
  if (!(await allow(c.env, `addemail:${c.var.userId}`, 5, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const email = cleanEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email) return c.json({ error: 'Enter a valid email.' }, 400);
  if (password.length < 10 || password.length > 128) return c.json({ error: 'Use 10 to 128 characters for the password.' }, 400);
  const old = await emailOf(c, c.var.userId);
  if (!old || !isPlaceholder(old)) return c.json({ error: 'This account already has an email.' }, 409);
  const taken = () => c.json({ error: TAKEN }, 409);
  if (await isTaken(c.env, email)) return taken();
  const proven = emailOn(c.env);
  if (proven && !(await useEmailCode(c.env, c.var.userId, email, body.code))) return c.json({ error: WRONG_CODE }, 400);
  const hash = await (await createAuth(c.env).$context).password.hash(password);
  const at = new Date().toISOString();
  try {
    // Both or neither, and only while the placeholder is still there (a double tap changes nothing).
    const [login] = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt)
         SELECT ?1, u.id, 'credential', u.id, ?2, ?3, ?3 FROM "user" u WHERE u.id = ?4 AND u.email = ?5`,
      ).bind(newId('ac'), hash, at, c.var.userId, old),
      c.env.DB.prepare('UPDATE "user" SET email = ?, emailVerified = ?, updatedAt = ? WHERE id = ? AND email = ?').bind(email, proven ? 1 : 0, at, c.var.userId, old),
    ]);
    if (!login!.meta.changes) return c.json({ error: 'This account already has an email.' }, 409);
  } catch (e) {
    if (e instanceof Error && /UNIQUE/i.test(e.message)) return taken();
    throw e;
  }
  await audit(c.env, c.var.workspaceId, c.var.userId, 'account.email').run();
  return c.json({ ok: true });
});

/**
 * Deletes the signed-in user and every workspace they own, with everything in it (channels, keys, drafts, media,
 * rules and the Telegram link go with the workspace). The user types their email to confirm, or DELETE without one.
 */
account.delete('/account', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const email = await emailOf(c, c.var.userId);
  if (!email) return c.json({ error: 'Not found' }, 404);
  const want = isPlaceholder(email) ? 'delete' : email.toLowerCase();
  if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== want) {
    return c.json({ error: isPlaceholder(email) ? 'Type DELETE to confirm.' : 'Type your email to confirm.' }, 400);
  }
  await deleteUser(c.env, c.var.userId);
  return c.json({ ok: true });
});
