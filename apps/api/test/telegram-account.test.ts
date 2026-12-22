import { env } from 'cloudflare:test';
import { initDataHash } from '@autopilot/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/index';
import { setSwitch } from '../src/data/admin';
import { placeholderEmail } from '../src/data/telegram-account';
import { call, ORIGIN, signUp } from './helpers';

const texts: string[] = [];
beforeEach(() => {
  texts.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit = {}) => {
    texts.push(JSON.parse(String(init.body)).text ?? '');
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }));
});
afterEach(async () => { vi.unstubAllGlobals(); await setSwitch(env, 'signups_closed', false); });

const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;
let next = 5_000_000_000 + Math.floor(Math.random() * 1e9);
const person = () => next++;
const say = (id: number, text: string) => app.request(`${ORIGIN}/api/telegram/webhook`, {
  method: 'POST', body: JSON.stringify({ message: { chat: { id, type: 'private' }, from: { id, username: 'sam', first_name: 'Sam' }, text } }),
  headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': env.TG_WEBHOOK_SECRET! },
}, env);
const tap = (id: number, data: string, from = id) => app.request(`${ORIGIN}/api/telegram/webhook`, {
  method: 'POST', body: JSON.stringify({ callback_query: { id: 'q', data, from: { id: from, username: 'sam', first_name: 'Sam' }, message: { message_id: 5, chat: { id, type: 'private' } } } }),
  headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': env.TG_WEBHOOK_SECRET! },
}, env);
async function open(id: number) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, username: 'sam', first_name: 'Sam' }) });
  p.set('hash', await initDataHash(p, env.TG_BOT_TOKEN!));
  const r = await call('/api/auth/sign-in/telegram', { method: 'POST', headers: { 'cf-connecting-ip': `203.0.${id % 250}.${Math.floor(Math.random() * 250)}` }, body: JSON.stringify({ initData: p.toString() }) });
  return { status: r.status, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), initData: p.toString() };
}
const me = (cookie: string) => json(call('/api/me', { cookie }));
const accounts = async (id: number) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM "account" WHERE providerId = 'telegram' AND accountId = ?`).bind(String(id)).first<{ n: number }>())!.n;
const post = (path: string, cookie: string, body: unknown = {}) => call(path, { method: 'POST', cookie, body: JSON.stringify(body) });

describe('starting in Telegram', () => {
  it('makes one ready account on Start, and the app opens it', async () => {
    const id = person();
    await say(id, '/start');
    expect(texts.at(-1)).toContain('account is ready');
    const s = await open(id);
    expect(s.status).toBe(200);
    const m = await me(s.cookie);
    expect(m.user).toMatchObject({ name: 'Sam', email: null, telegramId: String(id) });
    expect((await json(call('/api/telegram', { cookie: s.cookie }))).linked.username).toBe('@sam');
    expect((await json(call('/api/channels', { cookie: s.cookie }))).channels[0].label).toBe('Telegram inbox');
    await say(id, '/start');
    expect(texts.at(-1)).toContain('Nothing needs you');
    expect(await accounts(id)).toBe(1);
  });

  it('makes it when the app is opened first, and gives each person their own', async () => {
    const [a, b] = [person(), person()];
    const [x, y] = [await open(a), await open(b)];
    expect((await me(x.cookie)).user.id).not.toBe((await me(y.cookie)).user.id);
    expect((await me((await open(a)).cookie)).user.id).toBe((await me(x.cookie)).user.id);
  });

  it('makes one account when Start and Open land together', async () => {
    const id = person();
    const [s] = await Promise.all([open(id), say(id, '/start'), open(id)]);
    expect(s!.status).toBe(200);
    expect(await accounts(id)).toBe(1);
  });

  it('makes nothing for other messages, or while sign-ups are closed', async () => {
    const id = person();
    await say(id, 'hi');
    expect(texts.at(-1)).toContain('Send /start');
    await setSwitch(env, 'signups_closed', true);
    await say(id, '/start');
    expect(texts.at(-1)).toContain('closed');
    expect((await open(id)).status).toBe(403);
    expect(await accounts(id)).toBe(0);
  });

  it('still opens after Unlink, and Start links it again', async () => {
    const id = person();
    const s = await open(id);
    await call('/api/telegram/link', { method: 'DELETE', cookie: s.cookie });
    const again = await open(id);
    expect((await me(again.cookie)).user.id).toBe((await me(s.cookie)).user.id);
    expect((await json(call('/api/telegram', { cookie: s.cookie }))).linked).toBeNull();
    await say(id, '/start');
    expect((await json(call('/api/telegram', { cookie: s.cookie }))).linked).toBeTruthy();
  });
});

describe('adding an email', () => {
  it('opens the same account on the website, once', async () => {
    const id = person();
    const s = await open(id);
    const email = `Tg${id}@Example.com`;
    expect((await post('/api/account/email', s.cookie, { email, password: 'short' })).status).toBe(400);
    expect((await post('/api/account/email', s.cookie, { email, password: 'correct-horse-battery' })).status).toBe(200);
    const r = await call('/api/auth/sign-in/email', { method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.77' }, body: JSON.stringify({ email, password: 'correct-horse-battery' }) });
    expect(r.status).toBe(200);
    const web = await me(r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
    expect(web.user).toMatchObject({ id: (await me(s.cookie)).user.id, email: email.toLowerCase(), emailVerified: false });
    expect((await me((await open(id)).cookie)).user.id).toBe(web.user.id);
    expect((await post('/api/account/email', s.cookie, { email: 'x@example.com', password: 'correct-horse-battery' })).status).toBe(409);
  });

  it('menu: Latest post resends the newest post clean, Post now explains what is missing', async () => {
    const stranger = person();
    await tap(stranger, 'last:menu');
    expect(texts.at(-1)).toBe('Send /start first.');
    const id = person();
    await say(id, '/start');
    await tap(id, 'now:menu');
    expect(texts.at(-1)).toContain('Turn on an automation first');
    await tap(id, 'last:menu');
    expect(texts.at(-1)).toBe('No posts yet. Tap Post now.');
    const ch = (await env.DB.prepare("SELECT c.id, c.workspace_id FROM channel c JOIN tg_link l ON l.workspace_id = c.workspace_id WHERE l.chat_id = ? AND c.kind = 'telegram'").bind(String(id)).first<{ id: string; workspace_id: string }>())!;
    const t = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO draft (id, workspace_id, title, source_url, created_at, updated_at) VALUES ('dr_menu1', ?, 'T', 'https://news.example/a', ?, ?)").bind(ch.workspace_id, t, t),
      env.DB.prepare("INSERT INTO post (id, workspace_id, draft_id, channel_id, platform, text, scheduled_at, next_at, status, created_at, updated_at) VALUES ('po_menu1', ?, 'dr_menu1', ?, 'telegram', ?, ?, ?, 'sent', ?, ?)")
        .bind(ch.workspace_id, ch.id, 'Big news today.\n\nRead more: https://news.example/a', t, t, t, t),
    ]);
    await tap(id, 'last:menu');
    expect(texts.at(-1)).toBe('Big news today.');
  });

  it('makes Unlink remove Telegram sign-in and other sessions, keeping this one', async () => {
    const id = person();
    const [s, other] = [await open(id), await open(id)];
    await post('/api/account/email', s.cookie, { email: `un${id}@example.com`, password: 'correct-horse-battery' });
    await call('/api/telegram/link', { method: 'DELETE', cookie: s.cookie });
    expect((await me(s.cookie)).user.telegramId).toBeNull();
    expect((await call('/api/me', { cookie: other.cookie })).status).toBe(401);
    expect((await me((await open(id)).cookie)).user.email).toBeNull(); // starts fresh, not in the old account
  });

  it('refuses an email that has an account, and the reserved domain', async () => {
    const u = await signUp();
    const s = await open(person());
    expect((await post('/api/account/email', s.cookie, { email: u.email, password: 'correct-horse-battery' })).status).toBe(409);
    expect((await me(s.cookie)).user.email).toBeNull();
    await expect(signUp(placeholderEmail('12345'))).rejects.toThrow('400');
  });
});

describe('linking a website account later', () => {
  const codeFor = async (cookie: string) => (await json(post('/api/telegram/link', cookie))).code as string;
  const linkByCode = async (cookie: string, id: number) => {
    const code = await codeFor(cookie);
    await say(id, `/start ${code}`);
    await tap(id, `link:${code}`);
  };

  it('changes nothing until Connect is tapped, and shows whose account it is', async () => {
    const [id, u] = [person(), await signUp()];
    await say(id, '/start');
    const mine = (await me((await open(id)).cookie)).user.id;
    const code = await codeFor(u.cookie);
    await say(id, `/start ${code}`);
    expect(texts.at(-1)).toMatch(/^Connect this Telegram to the Quilark account .{1,2}•••@example\.com\?/);
    expect((await me((await open(id)).cookie)).user.id).toBe(mine);
    await tap(id, `link:${code}`, id + 1); // someone else's tap
    expect((await json(call('/api/telegram', { cookie: u.cookie }))).linked).toBeNull();
    await tap(id, `nolink:${code}`);
    expect((await me((await open(id)).cookie)).user.id).toBe(mine);
    expect((await json(call('/api/telegram', { cookie: u.cookie }))).linked).toBeNull();
  });

  it('No gives a newcomer their own account', async () => {
    const [id, u] = [person(), await signUp()];
    const code = await codeFor(u.cookie);
    await say(id, `/start ${code}`);
    expect(await accounts(id)).toBe(0);
    await tap(id, `nolink:${code}`);
    expect(texts.at(-1)).toContain('account is ready');
    expect((await me((await open(id)).cookie)).user.email).toBeNull();
  });

  it('never joins a stranger’s account that has no email', async () => {
    const [bad, id] = [person(), person()];
    const code = await codeFor((await open(bad)).cookie);
    await say(id, `/start ${code}`);
    expect(texts.at(-1)).toContain('someone else’s');
    expect((await me((await open(id)).cookie)).user.telegramId).toBe(String(id));
    // Its own person can still use it, e.g. after Unlink.
    await say(bad, `/start ${code}`);
    expect(texts.at(-1)).toContain('Linked to your account');
  });

  it('replaces an untouched Telegram account', async () => {
    const id = person();
    await say(id, '/start');
    const u = await signUp();
    await linkByCode(u.cookie, id);
    expect(texts.at(-1)).toContain('Linked to');
    expect((await me((await open(id)).cookie)).user.email).toBe(u.email);
    expect(await accounts(id)).toBe(0);
  });

  it('never removes one with work in it', async () => {
    const id = person();
    const s = await open(id);
    await post('/api/drafts', s.cookie);
    const u = await signUp();
    await linkByCode(u.cookie, id);
    expect(texts.at(-1)).toContain('already has its own');
    expect((await post('/api/telegram/link/app', u.cookie, { initData: s.initData })).status).toBe(409);
    expect((await me((await open(id)).cookie)).user.email).toBeNull();
    expect((await json(call('/api/telegram', { cookie: u.cookie }))).linked).toBeNull();
  });
});

it('deletes an account without an email by typing DELETE', async () => {
  const id = person();
  const s = await open(id);
  const del = (confirm: string) => call('/api/account', { method: 'DELETE', cookie: s.cookie, body: JSON.stringify({ confirm }) });
  expect((await del(placeholderEmail(String(id)))).status).toBe(400);
  expect((await del('DELETE')).status).toBe(200);
  expect(await accounts(id)).toBe(0);
});
