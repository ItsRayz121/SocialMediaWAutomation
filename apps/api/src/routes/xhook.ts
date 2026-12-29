import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { draftInstant } from '../data/automation';
import { unseal } from '../data/vault';
import { monitorSigned, takeMonitorAlert } from '../data/xmonitor';
import { syncXPush, takeXAlert, xPushRow, xSign } from '../data/xpush';

/** Called by TwitterAPIs' servers (data/xmonitor.ts). Never answers 410: that switches their webhook off. */
export const xMonitorHook = new Hono<AppEnv>();

xMonitorHook.post('/', async (c) => {
  const raw = await c.req.arrayBuffer();
  const ok = await monitorSigned(c.env, c.req.header('x-twitterapis-signature') ?? '', raw);
  if (ok === null) return c.json({ error: 'Not found' }, 404);
  if (!ok) return c.json({ error: 'Forbidden' }, 403);
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return c.json({ ok: true }); }
  const workspaces = await takeMonitorAlert(c.env, body);
  if (workspaces.length) await afterReply(c, draftInstant(c.env, workspaces));
  return c.json({ ok: true });
});

/** Called by X's servers (data/xpush.ts), never by a browser. */
export const xWebhook = new Hono<AppEnv>();

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Runs work after the answer. Tests have no execution context: there it is awaited. */
export async function afterReply(c: Context<AppEnv>, work: Promise<unknown>) {
  const p = work.catch((e) => console.error('after reply', e instanceof Error ? e.name : 'error'));
  try { c.executionCtx.waitUntil(p); } catch { await p; }
}

// X checks now and then that we hold the app's secret. Only its exact token format is signed.
xWebhook.get('/', async (c) => {
  const row = await xPushRow(c.env);
  if (!row) return c.json({ error: 'Not found' }, 404);
  const token = c.req.query('crc_token') ?? '';
  if (!/^[A-Za-z0-9_-]{48}$/.test(token)) return c.json({ error: 'Bad crc_token' }, 400);
  return c.json({ response_token: await xSign(await unseal(c.env, row.ciphertext), token) }, 200, { 'cache-control': 'no-store' });
});

xWebhook.post('/', async (c) => {
  const row = await xPushRow(c.env);
  if (!row) return c.json({ error: 'Not found' }, 404);
  const raw = await c.req.arrayBuffer();
  // One header is signed with the OAuth 2.0 Client Secret, the other with the API Key Secret: the admin saved either.
  const sigs = [c.req.header('x-twitter-webhooks-signature-oauth2'), c.req.header('x-twitter-webhooks-signature')].filter((s): s is string => !!s);
  if (!sigs.length) return c.json({ error: 'Forbidden' }, 403);
  const want = await xSign(await unseal(c.env, row.ciphertext), raw);
  if (!sigs.some((s) => same(s, want))) return c.json({ error: 'Forbidden' }, 403);
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return c.json({ ok: true }); }
  const { workspaces, full } = await takeXAlert(c.env, row, body);
  if (workspaces.length) await afterReply(c, draftInstant(c.env, workspaces));
  if (full) await afterReply(c, syncXPush(c.env));
  return c.json({ ok: true });
});
