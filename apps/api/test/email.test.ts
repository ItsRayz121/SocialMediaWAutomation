import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { initDataHash } from '@autopilot/core';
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

const codeIn = (mail: any) => /\b\d{6}\b/.exec(mail.text)![0];
const cookieOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const post = (path: string, cookie: string, body: unknown) => req(path, { method: 'POST', cookie, body: JSON.stringify(body) });
const verified = async (email: string) => (await env.DB.prepare('SELECT emailVerified AS v FROM "user" WHERE email = ?').bind(email).first<{ v: number }>())?.v;
let seq = 0;
async function register() {
  const email = `c${Date.now()}${seq++}@example.com`;
  return { email, cookie: cookieOf(await req('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'C' }) })) };
}
async function telegramUser(id = 7_000_000_000 + Math.floor(Math.random() * 1e9)) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'Sam' }) });
  p.set('hash', await initDataHash(p, env.TG_BOT_TOKEN!));
  return { id, cookie: cookieOf(await req('/api/auth/sign-in/telegram', { method: 'POST', body: JSON.stringify({ initData: p.toString() }) })) };
}

describe('account email', () => {
  it('is off without a key: config says so and reset is refused', async () => {
    const cfg: any = await (await req('/api/public/config', {}, env)).json();
    expect(cfg).toEqual({ email: false, signupsOpen: true, bot: 'quilark_test_bot' });
    const r = await req('/api/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', redirectTo: '/reset-password' }) }, env);
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it('confirms an address with a code typed into the account, never with a link', async () => {
    const sent = mailbox();
    const { email, cookie } = await register();
    expect(sent).toHaveLength(0);
    expect((await req('/api/auth/send-verification-email', { method: 'POST', cookie, body: JSON.stringify({ email }) })).status).toBeGreaterThanOrEqual(400);
    expect((await post('/api/account/email/code', cookie, { email: 'other@example.com' })).status).toBe(200);
    expect(sent.map((m) => m.to)).toEqual([[email]]); // always its own address
    expect(sent[0].text).not.toMatch(/https?:/);
    const code = codeIn(sent[0]);
    const other = await register();
    expect((await post('/api/account/email/verify', other.cookie, { code })).status).toBe(400);
    expect((await post('/api/account/email/verify', cookie, { code: code === '000000' ? '000001' : '000000' })).status).toBe(400);
    expect(await verified(email)).toBe(0);
    expect((await post('/api/account/email/verify', cookie, { code })).status).toBe(200);
    expect(await verified(email)).toBe(1);
    expect((await post('/api/account/email/verify', cookie, { code })).status).toBe(400); // once
  });

  it('adds an email to a Telegram account only with the code sent to that email', async () => {
    const sent = mailbox();
    const tg = await telegramUser();
    const [mine, victim] = [`m${tg.id}@example.com`, `v${tg.id}@example.com`];
    const add = (email: string, code?: string) => post('/api/account/email', tg.cookie, { email, code, password: 'correct-horse-battery' });
    expect((await add(victim)).status).toBe(400);
    await post('/api/account/email/code', tg.cookie, { email: mine });
    const code = codeIn(sent.at(-1));
    expect((await add(victim, code)).status).toBe(400); // a code for one address proves no other
    expect(await verified(victim)).toBeUndefined();
    expect((await add(mine, code)).status).toBe(200);
    expect(await verified(mine)).toBe(1);
  });

  it('gives the account back to the owner of the address on a reset: Telegram and all sessions go', async () => {
    const tg = await telegramUser();
    const email = `owner${tg.id}@example.com`;
    // Added while email was off, so nobody proved it.
    expect((await req('/api/account/email', { method: 'POST', cookie: tg.cookie, body: JSON.stringify({ email, password: 'correct-horse-battery' }) }, env)).status).toBe(200);
    const sent = mailbox();
    await req('/api/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email, redirectTo: `${env.BETTER_AUTH_URL}/reset-password` }) });
    const hop = await app.request(linkIn(sent[0]), {}, mailEnv);
    const token = new URL(hop.headers.get('location')!, ORIGIN).searchParams.get('token')!;
    expect((await req('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ newPassword: 'a-brand-new-password', token }) })).status).toBe(200);
    expect((await req('/api/me', { cookie: tg.cookie })).status).toBe(401);
    const again = await telegramUser(tg.id);
    expect(((await (await req('/api/me', { cookie: again.cookie })).json()) as any).user.email).toBeNull(); // a new, empty account
    expect(await verified(email)).toBe(1);
  });

  it('won’t let the admin address be claimed while nothing can prove it', async () => {
    const tg = await telegramUser();
    const e2 = { ...env, ADMIN_EMAIL: `Boss${tg.id}@example.com` };
    const r = await req('/api/account/email', { method: 'POST', cookie: tg.cookie, body: JSON.stringify({ email: `boss${tg.id}@example.com`, password: 'correct-horse-battery' }) }, e2);
    expect(r.status).toBe(409);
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
