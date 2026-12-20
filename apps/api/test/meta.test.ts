import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { ORIGIN, signUp } from './helpers';
import { seal } from '../src/data/vault';

const SECRET = 'meta-app-secret-for-tests-01';
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function signed(payload: object, secret = SECRET) {
  const p = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(p))))}.${p}`;
}
// Meta posts a form with no Origin header: these routes skip the browser origin check.
const post = (path: string, signedRequest: string) =>
  app.request(`${ORIGIN}${path}`, { method: 'POST', body: new URLSearchParams({ signed_request: signedRequest }) }, env);

async function channelFor(cookie: string, accountId: string) {
  const me: any = await (await app.request(`${ORIGIN}/api/me`, { headers: { origin: ORIGIN, cookie } }, env)).json();
  const id = `ch_meta${Math.random().toString(16).slice(2, 10)}`;
  await env.DB.prepare(`INSERT INTO channel (id, workspace_id, kind, label, account, config_json, secret_ciphertext, secret_masked, created_at)
    VALUES (?, ?, 'instagram', 'IG', '@ada', ?, ?, 'signed in', ?)`)
    .bind(id, me.workspace.id, JSON.stringify({ accountId, appSource: 'shared' }), await seal(env, '{"access":"x"}'), Date.now()).run();
  return id;
}

describe('Meta callbacks', () => {
  it('deletes the person’s channels on a signed deletion request and reports a code', async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO platform_app (platform, client_id, secret_ciphertext, secret_masked, updated_at) VALUES ('instagram', 'igapp1', ?, 'x', ?)")
      .bind(await seal(env, SECRET), Date.now()).run();
    const { cookie } = await signUp();
    const id = await channelFor(cookie, '1784');
    const keep = await channelFor(cookie, '9999');

    expect((await post('/api/meta/data-deletion', await signed({ algorithm: 'HMAC-SHA256', user_id: '1784' }, 'wrong-secret-123456'))).status).toBe(400);
    expect((await post('/api/meta/data-deletion', 'garbage')).status).toBe(400);
    const good = await signed({ algorithm: 'HMAC-SHA256', user_id: '1' });
    expect((await post('/api/meta/data-deletion', `%%%!.${good.split('.')[1]}`)).status).toBe(400); // undecodable signature

    const r: any = await (await post('/api/meta/data-deletion', await signed({ algorithm: 'HMAC-SHA256', user_id: '1784', issued_at: 1 }))).json();
    expect(r.confirmation_code).toMatch(/^[a-f0-9]{20}$/);
    expect(r.url).toContain(`/data-deletion?code=${r.confirmation_code}`);
    expect(await env.DB.prepare('SELECT id FROM channel WHERE id = ?').bind(id).first()).toBeNull();
    expect(await env.DB.prepare('SELECT id FROM channel WHERE id = ?').bind(keep).first()).not.toBeNull();
    const st: any = await (await app.request(`${ORIGIN}/api/public/deletion/${r.confirmation_code}`, {}, env)).json();
    expect(st).toMatchObject({ status: 'done', removed: 1 });

    expect((await post('/api/meta/deauthorize', await signed({ algorithm: 'HMAC-SHA256', user_id: '9999' }))).status).toBe(200);
    expect(await env.DB.prepare('SELECT id FROM channel WHERE id = ?').bind(keep).first()).toBeNull();
    await env.DB.prepare("DELETE FROM platform_app WHERE platform = 'instagram'").run();
  });
});
