import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { seal } from '../src/data/vault';
import { syncMonitor } from '../src/data/xmonitor';
import { setSharedXRead } from '../src/data/xread';
import { ORIGIN, signUp } from './helpers';

const ADMIN = `mon${Date.now()}@example.com`;
const adminEnv = { ...env, ADMIN_EMAIL: ADMIN };
const KEY = 'ta-key-do-not-leak';
const HOOK = `${ORIGIN}/api/x/monitor`;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const req = (path: string, method = 'GET', cookie = '', body?: unknown) =>
  app.request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, adminEnv);

async function sign(secret: string, raw: string, t = String(Math.floor(Date.now() / 1000))) {
  const e = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', e.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, e.encode(`${t}.${raw}`)));
  return `t=${t},v1=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
async function deliver(body: unknown, secret: string, sig?: string) {
  const raw = JSON.stringify(body);
  return app.request(HOOK, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'x-twitterapis-signature': sig ?? (await sign(secret, raw)) } }, adminEnv);
}

let boss = '';
let n = 0;
/** TwitterAPIs as its docs describe it: one free monitor, secrets shown once, a signed test message. */
function stub(over: { full?: boolean; testFails?: boolean; down?: boolean } = {}) {
  const x = { hooks: [] as any[], monitors: [] as any[], secrets: {} as Record<string, string>, calls: [] as string[], ai: 0, sent: 0, over };
  vi.stubGlobal('fetch', vi.fn(async (u: any, init: RequestInit = {}) => {
    const url = new URL(String(u instanceof Request ? u.url : u));
    const method = init.method ?? 'GET';
    if (url.hostname === 'api.groq.com') { x.ai++; return json({ choices: [{ message: { content: 'Clear short update about the story.' } }] }); }
    if (url.hostname === 'api.telegram.org') { if (url.pathname.endsWith('/sendMessage')) x.sent++; return json({ ok: true, result: { message_id: 9, title: 'News' } }); }
    if (url.hostname !== 'api.twitterapis.com') return json({}, 404);
    const p = url.pathname.replace('/twitter', '');
    if (p === '/user/info') { const h = url.searchParams.get('username')!; return json({ user: { id: h === 'alice' ? '111' : '222', username: h, name: h } }); }
    if (p === '/user/tweets') return json({ tweets: [] });
    if (url.pathname === '/account/me') return json({ credits_remaining: 1 });
    x.calls.push(`${method} ${p}`);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    if (x.over.down) return json({ error: 'server_error', message: `oops ${KEY}` }, 500);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const id = p.split('/')[2];
    if (method === 'GET') return p === '/webhook' ? json({ webhooks: x.hooks, count: x.hooks.length }) : json({ monitors: x.monitors, count: x.monitors.length });
    if (method === 'DELETE') {
      const k = p.startsWith('/webhook') ? 'hooks' : 'monitors';
      if (!x[k].some((h) => h.id === id)) return json({ error: 'not_found' }, 404);
      x[k] = x[k].filter((h) => h.id !== id);
      return json({ deleted: true, id });
    }
    if (p === '/webhook') { const h = { id: `wh${++n}`, url: body.url, status: 'active' }; x.secrets[h.id] = `whsec_${n}`; x.hooks.push(h); return json({ ...h, secret: x.secrets[h.id] }, 201); }
    if (p === '/monitor') {
      if (x.over.full || x.monitors.length) return json({ error: 'customer_slot_limit_reached', message: 'limit' }, 403);
      const m = { id: `mo${++n}`, subject: `from:${body.handle.toLowerCase()}`, status: 'active', webhook_ids: body.webhook_ids, include_replies: body.include_replies };
      x.monitors.push(m);
      return json(m, 201);
    }
    if (p.endsWith('/test')) {
      const r = await deliver({ event: 'webhook.test' }, x.secrets[id!]!);
      return r.status === 200 && !x.over.testFails ? json({ id, delivered: true, status_code: 200, error: null }) : json({ id, delivered: false, status_code: r.status }, 502);
    }
    Object.assign(x.monitors.find((m) => m.id === id), body);
    return json({ id });
  }));
  return x;
}

let pid = 0n;
const postId = (ageMs = 0) => (((BigInt(Date.now() - ageMs) - 1288834974657n) << 22n) + pid++).toString();
const alert = (id: string, text: string, over: Record<string, unknown> = {}, handle = 'alice') => ({ event: 'tweet.created', monitor_id: 'm', handle, tweet: { id, text, ...over } });
const pick = (accountId: string | null) => req('/api/admin/xmonitor', 'PUT', boss, { accountId });
const status = async () => ((await (await req('/api/admin/xread', 'GET', boss)).json()) as any).monitor;
const titles = async (cookie: string) => ((await (await req('/api/inbox', 'GET', cookie)).json()) as any).items.map((i: any) => i.title);
const flags = async (cookie: string) => Object.fromEntries(((await (await req('/api/sources', 'GET', cookie)).json()) as any).sources.map((s: any) => [s.title, s.instant]));
const addX = async (cookie: string, handles: string) => ((await (await req('/api/sources/x', 'POST', cookie, { provider: 'twitterapis', handles, useShared: true })).json()) as any).added as { id: string }[];
const secretOf = (x: ReturnType<typeof stub>) => x.secrets[x.hooks[0].id]!;

beforeEach(async () => {
  boss ||= (await signUp(ADMIN)).cookie;
  await env.DB.batch([
    env.DB.prepare('UPDATE rule SET enabled = 0'),
    env.DB.prepare("UPDATE automation_run SET status = 'skipped' WHERE status IN ('pending', 'drafting')"),
    env.DB.prepare("DELETE FROM source WHERE catalog_id = 'x-account'"),
    env.DB.prepare("DELETE FROM platform_app WHERE platform LIKE 'x%'"),
    env.DB.prepare("DELETE FROM app_setting WHERE key LIKE 'xmonitor%'"),
  ]);
  await setSharedXRead(env, 'twitterapis', { ciphertext: await seal(env, KEY), masked: 'x', enabled: true, wsDailyCap: 1000, dailyCap: 1000 });
});
afterEach(() => vi.unstubAllGlobals());

describe('free TwitterAPIs alert', () => {
  it('watches the picked account, switches to another, and cleans up', async () => {
    const x = stub();
    const u = await signUp();
    await addX(u.cookie, 'alice bob');
    expect(x.calls).toEqual([]); // nothing until an account is picked
    expect((await pick('999')).status).toBe(400);
    expect((await req('/api/admin/xmonitor', 'PUT', u.cookie, { accountId: '111' })).status).toBe(404);

    expect((await pick('111')).status).toBe(200);
    expect(x.hooks).toMatchObject([{ url: HOOK }]);
    expect(x.monitors).toMatchObject([{ subject: 'from:alice', webhook_ids: [x.hooks[0].id], include_replies: false }]);
    expect(await flags(u.cookie)).toEqual({ '@alice': true, '@bob': false });
    expect(await status()).toMatchObject({ chosen: '111', on: true, error: null });
    x.calls.length = 0;
    await syncMonitor(env); // the hourly run only looks
    expect(x.calls.sort()).toEqual(['GET /monitor', 'GET /webhook']);

    expect((await pick('222')).status).toBe(200); // the one free slot is handed over
    expect(x.monitors).toMatchObject([{ subject: 'from:bob' }]);
    expect(x.hooks).toHaveLength(1);
    expect((await pick(null)).status).toBe(200);
    expect([x.monitors, x.hooks]).toEqual([[], []]);
    expect(await flags(u.cookie)).toEqual({ '@alice': false, '@bob': false });
  });

  it('stops when the account is no longer followed, and starts again when it is', async () => {
    const x = stub();
    const u = await signUp();
    const [a] = await addX(u.cookie, 'alice');
    await pick('111');
    await req(`/api/sources/${a!.id}`, 'PATCH', u.cookie, { enabled: false });
    expect([x.monitors, x.hooks]).toEqual([[], []]);
    await req(`/api/sources/${a!.id}`, 'PATCH', u.cookie, { enabled: true });
    expect(x.monitors).toHaveLength(1);
    expect((await req('/api/admin/xread/twitterapis', 'DELETE', boss)).status).toBe(200);
    expect([x.monitors, x.hooks]).toEqual([[], []]);
  });

  it('leaves the customer\u2019s own webhooks and monitors alone', async () => {
    const x = stub();
    x.hooks.push({ id: 'own', url: 'https://other.example/h', status: 'active' });
    const u = await signUp();
    await addX(u.cookie, 'alice');
    await pick('111');
    await pick(null);
    expect(x.hooks.map((h) => h.id)).toEqual(['own']);
    x.monitors.push({ id: 'ownm', subject: 'from:alice', status: 'active', webhook_ids: ['own'] });
    const r = await pick('111');
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).error).toContain('already in use');
    expect(x.monitors.map((m) => m.id)).toEqual(['ownm']);
  });

  it('repairs a switched-off webhook, a paused monitor and a failed test, and never shows the secrets', async () => {
    const x = stub({ testFails: true });
    const u = await signUp();
    await addX(u.cookie, 'alice');
    expect((await pick('111')).status).toBe(502);
    expect(await status()).toMatchObject({ on: false, error: expect.stringContaining('test message') });
    expect(await syncMonitor(env)).toContain('test message'); // still said an hour later
    x.over.testFails = false;
    expect(await syncMonitor(env)).toBeNull();
    expect(x.hooks).toHaveLength(1);

    x.hooks[0].status = 'disabled';
    x.monitors[0].status = 'paused';
    expect(await syncMonitor(env)).toBeNull();
    expect(x.hooks).toMatchObject([{ status: 'active' }]);
    expect(x.monitors).toMatchObject([{ status: 'active', webhook_ids: [x.hooks[0].id] }]);

    x.over.down = true;
    expect(await syncMonitor(env)).not.toContain(KEY);
    const text = await (await req('/api/admin/xread', 'GET', boss)).text();
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('whsec');
    const saved = await env.DB.prepare("SELECT value FROM app_setting WHERE key = 'xmonitor_state'").first<{ value: string }>();
    expect(saved!.value).not.toContain('whsec');
  });

  it('takes signed alerts only, each post once, without replies, reposts, old posts or other accounts', async () => {
    expect((await deliver(alert(postId(), 'Too soon'), 'x')).status).toBe(404);
    const x = stub();
    const u = await signUp();
    await addX(u.cookie, 'alice');
    await pick('111');
    const s = secretOf(x);
    const id = postId();
    const good = await sign(s, JSON.stringify(alert(id, 'News')));
    expect((await deliver(alert(id, 'News'), 'wrong')).status).toBe(403);
    expect((await deliver(alert(id, 'Changed'), s, good)).status).toBe(403);
    expect((await deliver(alert(id, 'News'), s, '')).status).toBe(403);
    expect((await deliver(alert(id, 'News'), s, good)).status).toBe(200);
    await deliver(alert(id, 'News'), s);
    await deliver(alert(postId(), 'A reply', { is_reply: true }), s);
    await deliver(alert(postId(), 'RT @x: words'), s);
    await deliver(alert(postId(30 * 3_600_000), 'Replayed'), s);
    await deliver(alert(postId(), 'Someone else', {}, 'bob'), s);
    await deliver(alert(postId(), 'New owner of the name', { author: { id: '5' } }), s);
    expect((await deliver({ event: 'tweet.created', tweet: null }, s)).status).toBe(200);
    expect(await titles(u.cookie)).toEqual(['News']);
  });

  async function user() {
    const u = await signUp();
    await env.DB.prepare(`UPDATE workspace SET plan = 'pro' WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)`).bind(u.email).run();
    const send = async (path: string, body: unknown, method = 'POST') => (await req(path, method, u.cookie, body)).json() as Promise<any>;
    const k = await send('/api/keys', { provider: 'groq', apiKey: ['gsk', 'TESTKEY0123456789'].join('_') });
    await send('/api/model-settings/draft', { chain: [{ keyId: k.id, model: 'llama-test' }] }, 'PUT');
    const ch = await send('/api/channels', { kind: 'telegram', label: 'News', fields: { botToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0', chatId: '@mynews' } });
    const ws = (await env.DB.prepare('SELECT w.id, w.owner_id AS o FROM workspace w JOIN "user" u ON u.id = w.owner_id WHERE u.email = ?').bind(u.email).first<{ id: string; o: string }>())!;
    await env.DB.prepare('INSERT INTO tg_link (workspace_id, user_id, chat_id, created_at) VALUES (?, ?, ?, 0)').bind(ws.id, ws.o, `7${Date.now()}`).run();
    const rule = (over: Record<string, unknown>) => send('/api/automations', { name: 'Now', channelIds: [ch.id], promptId: 'news-summary', mode: 'approve', tz: 'UTC', dailyCap: 6, unslop: false, ...over });
    return { ...u, ws: ws.id, rule };
  }
  const runs = async (ruleId: string) => (await env.DB.prepare('SELECT item_title AS t, status, reason FROM automation_run WHERE rule_id = ? ORDER BY created_at, rowid').bind(ruleId).all<{ t: string; status: string; reason: string | null }>()).results;

  it('writes the post and sends it to Telegram at once for a "Right away" rule', async () => {
    const x = stub();
    const u = await user();
    await addX(u.cookie, 'alice');
    await pick('111');
    const rule = await u.rule({ instant: true });
    x.sent = 0;
    await deliver(alert(postId(), 'Big news'), secretOf(x));
    expect((await runs(rule.id)).map((r) => [r.t, r.status])).toEqual([['Big news', 'awaiting']]);
    expect([x.ai, x.sent]).toEqual([1, 1]);
  });
});
