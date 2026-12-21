import { Hono } from 'hono';
import { createAuth } from '../auth';
import { audit } from '../data/audit';
import { allow } from '../data/rate-limit';
import { deleteUser, isPlaceholder } from '../data/telegram-account';
import type { AppEnv } from '../env';
import { newId } from '../ids';

export const account = new Hono<AppEnv>();

const emailOf = async (c: { env: AppEnv['Bindings'] }, id: string) =>
  (await c.env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(id).first<{ email: string }>())?.email ?? null;

/** Gives an account that started in Telegram an email and password, so it also opens on the website. Once only. */
account.post('/account/email', async (c) => {
  if (!(await allow(c.env, `addemail:${c.var.userId}`, 5, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isPlaceholder(email)) return c.json({ error: 'Enter a valid email.' }, 400);
  if (password.length < 10 || password.length > 128) return c.json({ error: 'Use 10 to 128 characters for the password.' }, 400);
  const old = await emailOf(c, c.var.userId);
  if (!old || !isPlaceholder(old)) return c.json({ error: 'This account already has an email.' }, 409);
  const taken = () => c.json({ error: 'That email already has an account. To use that one, sign in to it on the website and link Telegram there.' }, 409);
  if (await c.env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email).first()) return taken();
  const hash = await (await createAuth(c.env).$context).password.hash(password);
  const at = new Date().toISOString();
  try {
    // Both or neither, and only while the placeholder is still there (a double tap changes nothing).
    const [login] = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt)
         SELECT ?1, u.id, 'credential', u.id, ?2, ?3, ?3 FROM "user" u WHERE u.id = ?4 AND u.email = ?5`,
      ).bind(newId('ac'), hash, at, c.var.userId, old),
      c.env.DB.prepare('UPDATE "user" SET email = ?, emailVerified = 0, updatedAt = ? WHERE id = ? AND email = ?').bind(email, at, c.var.userId, old),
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
