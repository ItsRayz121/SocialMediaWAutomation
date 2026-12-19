import { Hono } from 'hono';
import type { AppEnv } from '../env';

export const account = new Hono<AppEnv>();

/**
 * Deletes the signed-in user and every workspace they own, with everything in it (channels, keys, drafts, media,
 * rules and the Telegram link go with the workspace). The user must type their email to confirm.
 */
account.delete('/account', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const user = await c.env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(c.var.userId).first<{ email: string }>();
  if (!user) return c.json({ error: 'Not found' }, 404);
  if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== user.email.toLowerCase()) {
    return c.json({ error: 'Type your email to confirm.' }, 400);
  }
  const { results } = await c.env.DB.prepare('SELECT id FROM workspace WHERE owner_id = ?').bind(c.var.userId).all<{ id: string }>();
  await c.env.DB.batch([
    ...results.map((w) => c.env.DB.prepare('DELETE FROM audit_log WHERE workspace_id = ?').bind(w.id)),
    c.env.DB.prepare('DELETE FROM workspace WHERE owner_id = ?').bind(c.var.userId),
    c.env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(c.var.userId),
  ]);
  return c.json({ ok: true });
});
