import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { ORIGIN } from './helpers';

afterEach(() => vi.unstubAllGlobals());

const mailEnv = { ...env, RESEND_API_KEY: 're_test_key_not_real', EMAIL_FROM: 'Quilark <hello@example.com>' };
let ip = 0;
function req(path: string, init: RequestInit & { cookie?: string } = {}, e: object = mailEnv) {
  const headers = new Headers(init.headers);
  headers.set('origin', ORIGIN);
  headers.set('cf-connecting-ip', `192.0.2.${(ip++ % 250) + 1}`);
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.body) headers.set('content-type', 'application/json');
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, e);
}
/** Captures what would go to Resend. */
function mailbox() {
  const sent: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (String(url) === 'https://api.resend.com/emails') { sent.push(JSON.parse(String(init.body))); return new Response('{"id":"e1"}', { status: 200 }); }
    return new Response('{}', { status: 404 });
  }));
  return sent;
}
const linkIn = (mail: any) => /https?:\/\/\S+/.exec(mail.text)![0];

describe('account email', () => {
  it('is off without a key: config says so and reset is refused', async () => {
    const cfg: any = await (await req('/api/public/config', {}, env)).json();
    expect(cfg).toEqual({ email: false, signupsOpen: true, bot: 'quilark_test_bot' });
    const r = await req('/api/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', redirectTo: '/reset-password' }) }, env);
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it('sends a verification link on sign-up, and the link confirms the address', async () => {
    const sent = mailbox();
    const email = `v${Date.now()}@example.com`;
    const up = await req('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'V' }) });
    expect(up.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([email]);
    const link = linkIn(sent[0]);
    expect(link.startsWith(`${env.BETTER_AUTH_URL}/api/auth/verify-email?token=`)).toBe(true);
    await app.request(link, { headers: { 'cf-connecting-ip': '192.0.2.250' } }, mailEnv);
    const row: any = await env.DB.prepare('SELECT emailVerified FROM "user" WHERE email = ?').bind(email).first();
    expect(row.emailVerified).toBe(1);
  });

  it('resets a password with the emailed token and signs out old sessions', async () => {
    const sent = mailbox();
    const email = `r${Date.now()}@example.com`;
    const up = await req('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'R' }) });
    const cookie = (up.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    const ask = await req('/api/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email, redirectTo: `${env.BETTER_AUTH_URL}/reset-password` }) });
    expect(ask.status).toBe(200);
    const mail = sent.find((m) => m.subject.includes('Reset'));
    const hop = await app.request(linkIn(mail), {}, mailEnv); // Better Auth checks the token, then redirects with it
    const to = new URL(hop.headers.get('location')!, ORIGIN);
    expect(to.pathname).toBe('/reset-password');
    const token = to.searchParams.get('token')!;
    expect((await req('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ newPassword: 'a-brand-new-password', token }) })).status).toBe(200);
    expect((await req('/api/me', { cookie })).status).toBe(401);
    const signIn = await req('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email, password: 'a-brand-new-password' }) });
    expect(signIn.status).toBe(200);
    // Unknown emails get the same answer and no mail.
    const n = sent.length;
    expect((await req('/api/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email: 'nobody@example.com', redirectTo: '/reset-password' }) })).status).toBe(200);
    expect(sent).toHaveLength(n);
  });

  it('needs a confirmed address for admin once email is on', async () => {
    mailbox();
    const email = `adm${Date.now()}@example.com`;
    const up = await req('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'A' }) });
    const cookie = (up.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    const e2 = { ...mailEnv, ADMIN_EMAIL: email };
    expect((await req('/api/admin/overview', { cookie }, e2)).status).toBe(404);
    await env.DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE email = ?').bind(email).run();
    expect((await req('/api/admin/overview', { cookie }, e2)).status).toBe(200);
  });
});
