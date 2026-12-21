import { env } from 'cloudflare:test';
import { initDataHash } from '@autopilot/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../src/index';
import { ensureWebhook, notify } from '../src/data/telegram';
import { call, ORIGIN, signUp } from './helpers';

afterEach(() => vi.unstubAllGlobals());

const TOKEN = env.TG_BOT_TOKEN!;
const live = { ...env, APP_URL: 'https://quilark.example' };
let calls: { method: string; body: any }[] = [];
function stubBot(status = 200) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => {
    calls.push({ method: String(u).split('/').pop()!, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(status === 200 ? { ok: true, result: { message_id: 1 } } : { ok: false, description: 'Forbidden: bot was blocked by the user' }), { status });
  }));
}
const hook = (update: unknown) => app.request(`${ORIGIN}/api/telegram/webhook`, {
  method: 'POST', body: JSON.stringify(update), headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': env.TG_WEBHOOK_SECRET! },
}, live);
const say = (chat: number, text: string) => hook({ message: { chat: { id: chat, type: 'private' }, from: { username: 'sam' }, text } });
const tap = (chat: number, data: string) => hook({ callback_query: { id: 'q', data, from: { id: chat, username: 'sam' }, message: { message_id: 5, chat: { id: chat, type: 'private' }, text: '' } } });
const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;
const chatId = () => 1_000_000 + Math.floor(Math.random() * 1e9);

async function initData(id: number, over: { at?: number; token?: string } = {}) {
  const p = new URLSearchParams({ auth_date: String(Math.floor((over.at ?? Date.now()) / 1000)), query_id: 'q', user: JSON.stringify({ id, username: 'sam' }) });
  p.set('hash', await initDataHash(p, over.token ?? TOKEN));
  return p.toString();
}
const signIn = (data: string, ip = `203.0.113.${Math.floor(Math.random() * 250)}`) => call('/api/auth/sign-in/telegram', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify({ initData: data }) });

async function linked() {
  const u = await signUp();
  const chat = chatId();
  stubBot();
  const { code } = await json(call('/api/telegram/link', { method: 'POST', cookie: u.cookie, body: '{}' }));
  await say(chat, `/start ${code}`);
  await tap(chat, `link:${code}`);
  return { ...u, chat, ws: (await env.DB.prepare('SELECT workspace_id FROM tg_link WHERE chat_id = ?').bind(String(chat)).first<{ workspace_id: string }>())!.workspace_id };
}

describe('bot menu', () => {
  it('answers with buttons that open the app, never with /stop', async () => {
    const u = await linked();
    const hello = calls.at(-1)!.body;
    expect(hello.text).toMatch(/^Linked to u1?.*•••@example\.com/);
    expect(hello.text).not.toContain('/stop');
    const urls = hello.reply_markup.inline_keyboard.flat().map((b: any) => b.web_app.url);
    expect(urls).toEqual(['https://quilark.example/open', 'https://quilark.example/open?to=%2Fautomations', 'https://quilark.example/open?to=%2Fstudio', 'https://quilark.example/open?to=%2Fsettings']);
    await say(u.chat, 'hi');
    expect(calls.at(-1)!.body.text).toContain('Nothing needs you right now.');
    await say(chatId(), 'hi');
    expect(calls.at(-1)!.body.text).toContain('Send /start');
  });

  it('registers the menu button and no stop command', async () => {
    stubBot();
    await env.DB.prepare("DELETE FROM app_setting WHERE key = 'tg_webhook'").run();
    expect(await ensureWebhook(live)).toBe(true);
    expect(calls.find((c) => c.method === 'setWebhook')!.body.allowed_updates).toContain('my_chat_member');
    expect(JSON.stringify(calls.find((c) => c.method === 'setMyCommands')!.body)).not.toContain('stop');
    expect(calls.find((c) => c.method === 'setChatMenuButton')!.body.menu_button.web_app.url).toBe('https://quilark.example/open');
    expect(await ensureWebhook(live)).toBe(false);
  });
});

describe('staying linked', () => {
  it('keeps the link when the bot is blocked, stops sending, and comes back on its own', async () => {
    const u = await linked();
    const status = async () => (await json(call('/api/telegram', { cookie: u.cookie }))).linked;
    stubBot(403);
    expect(await notify(env, u.ws, 'x')).toBeNull();
    expect(await status()).toMatchObject({ blocked: true });
    stubBot();
    expect(await notify(env, u.ws, 'x')).toBeNull();
    expect(calls).toHaveLength(0);
    await say(u.chat, '/start');
    expect(await status()).toMatchObject({ blocked: false });
    expect(await notify(env, u.ws, 'x')).toBe(1);
    const member = (s: string) => hook({ my_chat_member: { chat: { id: u.chat, type: 'private' }, new_chat_member: { status: s } } });
    await member('kicked');
    expect((await status()).blocked).toBe(true);
    await member('member');
    expect((await status()).blocked).toBe(false);
  });

  it('logs an unlink from Settings', async () => {
    const u = await linked();
    await call('/api/telegram/link', { method: 'DELETE', cookie: u.cookie });
    expect(await env.DB.prepare("SELECT 1 FROM audit_log WHERE workspace_id = ? AND action = 'telegram.unlink'").bind(u.ws).first()).toBeTruthy();
  });
});

describe('opening the app inside Telegram', () => {
  it('signs the linked account in', async () => {
    const u = await linked();
    const r = await signIn(await initData(u.chat));
    expect(r.status).toBe(200);
    const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    expect((await json(call('/api/me', { cookie }))).user.email).toBe(u.email);
  });

  it('refuses forged, old and ambiguous data', async () => {
    const u = await linked();
    expect((await signIn(await initData(u.chat, { token: '1:other' }))).status).toBe(401);
    expect((await signIn((await initData(u.chat)).replace(String(u.chat), String(u.chat + 1)))).status).toBe(401);
    expect((await signIn(await initData(u.chat, { at: Date.now() - 11 * 60_000 }))).status).toBe(401);
    expect((await signIn('')).status).toBe(401);
    const b = await signUp();
    expect((await call('/api/telegram/link/app', { method: 'POST', cookie: b.cookie, body: JSON.stringify({ initData: await initData(u.chat) }) })).status).toBe(200);
    expect((await signIn(await initData(u.chat))).status).toBe(401); // two accounts share the chat
  });

  it('links in one tap from inside Telegram', async () => {
    const u = await signUp();
    const chat = chatId();
    const link = (d: string) => call('/api/telegram/link/app', { method: 'POST', cookie: u.cookie, body: JSON.stringify({ initData: d }) });
    expect((await link(await initData(chat, { token: '1:other' }))).status).toBe(400);
    expect((await link(await initData(chat))).status).toBe(200);
    expect((await json(call('/api/telegram', { cookie: u.cookie }))).linked).toMatchObject({ username: '@sam', blocked: false });
    expect((await json(call('/api/channels', { cookie: u.cookie }))).channels[0].label).toBe('Telegram inbox');
  });
});

describe('pictures from a page', () => {
  it('lists a page\'s pictures and hands over only real images', async () => {
    const u = await signUp();
    vi.stubGlobal('fetch', vi.fn(async (x: string) => (String(x).endsWith('.png')
      ? new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]))
      : new Response('<title>Hi</title><meta property="og:image" content="/a.png">', { headers: { 'content-type': 'text/html' } }))));
    const get = (p: string) => call(p, { cookie: u.cookie });
    expect(await json(get('/api/images/site?url=example.com/post'))).toMatchObject({ site: 'example.com', images: [{ url: 'https://example.com/a.png', kind: 'main' }] });
    const file = await get('/api/images/site/file?url=https%3A%2F%2Fexample.com%2Fa.png');
    expect(file.headers.get('content-type')).toBe('image/png');
    expect((await get('/api/images/site/file?url=https%3A%2F%2Fexample.com%2Fpage')).status).toBe(400);
    expect((await get('/api/images/site?url=http%3A%2F%2F127.0.0.1%2F')).status).toBe(502);
    expect((await get('/api/images/site?url=https%3A%2F%2Fnews.google.com%2Frss%2Farticles%2Fx')).status).toBe(400);
    expect((await call('/api/images/site/file?url=https%3A%2F%2Fexample.com%2Fa.png')).status).toBe(401);
  });
});
