import { Hono } from 'hono';
import type { OAuthPlatform } from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { sharedAppRow } from '../data/oauth';
import { appUrl } from '../data/telegram';
import { unseal } from '../data/vault';
import { now } from '../ids';

/**
 * Meta's server-to-server callbacks for Quilark's shared Facebook, Instagram and Threads apps (App Dashboard ›
 * settings): "Data deletion request" and "Deauthorize". Both send a `signed_request` signed with the app secret.
 * We remove every channel that posts as that Meta user and answer with a code the person can look up.
 */
export const meta = new Hono<AppEnv>();

const META: OAuthPlatform[] = ['facebook', 'instagram', 'threads'];

const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
};

async function hmac(secret: string, msg: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.reduce((d, x, i) => d | (x ^ b[i]!), 0) === 0;

/** Checks the signature against each shared Meta app's secret. Returns the Meta user id and which app sent it. */
export async function verifySignedRequest(env: Env, signed: string): Promise<{ userId: string; platform: OAuthPlatform } | null> {
  const [sig, payload] = signed.split('.');
  if (!sig || !payload || signed.length > 4096) return null;
  let data: any;
  try { data = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch { return null; }
  if (data?.algorithm?.toUpperCase() !== 'HMAC-SHA256' || !data.user_id) return null;
  let want: Uint8Array;
  try { want = fromB64url(sig); } catch { return null; }
  for (const p of META) {
    const app = await sharedAppRow(env, p);
    if (!app) continue;
    if (same(await hmac(await unseal(env, app.secretCiphertext), payload), want)) return { userId: String(data.user_id), platform: p };
  }
  return null;
}

/** Removes channels made through Quilark's Meta apps that post as this user. Returns how many. */
async function removeFor(env: Env, userId: string): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM channel WHERE kind IN ('facebook', 'instagram', 'threads')
       AND json_extract(config_json, '$.appSource') = 'shared'
       AND (json_extract(config_json, '$.accountId') = ?1 OR json_extract(config_json, '$.metaUserId') = ?1)`,
  ).bind(userId).all<{ id: string }>();
  if (results.length) await env.DB.batch(results.map((r) => env.DB.prepare('DELETE FROM channel WHERE id = ?').bind(r.id)));
  return results.length;
}

const randomCode = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function signedFrom(c: { req: { parseBody: () => Promise<Record<string, unknown>> } }) {
  const body = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
  return typeof body.signed_request === 'string' ? body.signed_request : '';
}

meta.post('/data-deletion', async (c) => {
  const v = await verifySignedRequest(c.env, await signedFrom(c));
  if (!v) return c.json({ error: 'Bad signature.' }, 400);
  const removed = await removeFor(c.env, v.userId);
  const code = randomCode();
  await c.env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?)')
    .bind(`deletion:${code}`, JSON.stringify({ at: now(), removed, platform: v.platform }), now()).run();
  return c.json({ url: `${appUrl(c.env).replace(/\/+$/, '')}/data-deletion?code=${code}`, confirmation_code: code });
});

meta.post('/deauthorize', async (c) => {
  const v = await verifySignedRequest(c.env, await signedFrom(c));
  if (!v) return c.json({ error: 'Bad signature.' }, 400);
  await removeFor(c.env, v.userId);
  return c.json({ ok: true });
});

/** Status for the code Meta shows the person (linked from /data-deletion). */
export async function deletionStatus(env: Env, code: string) {
  if (!/^[a-f0-9]{20}$/.test(code)) return null;
  const r = await env.DB.prepare('SELECT value FROM app_setting WHERE key = ?').bind(`deletion:${code}`).first<{ value: string }>();
  return r ? (JSON.parse(r.value) as { at: number; removed: number }) : null;
}
