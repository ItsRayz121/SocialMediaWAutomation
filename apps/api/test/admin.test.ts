import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { ORIGIN, signUp } from './helpers';
import { pkceFromState } from '@autopilot/core';

afterEach(() => vi.unstubAllGlobals());

const ADMIN = `boss${Date.now()}@example.com`;
const adminEnv = { ...env, ADMIN_EMAIL: ` ${ADMIN.toUpperCase()} ` }; // trimmed and case-insensitive
const SECRET = 'x-client-secret-do-not-leak-1';
const ACCESS = 'X-ACCESS-token-do-not-leak';

function req(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set('origin', ORIGIN);
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.body) headers.set('content-type', 'application/json');
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, adminEnv);
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

let adminCookie = '';
async function asAdmin() {
  if (!adminCookie) adminCookie = (await signUp(ADMIN)).cookie;
  return adminCookie;
}

describe('admin access', () => {
  it('is only for the ADMIN_EMAIL account; everyone else gets 404', async () => {
    const boss = await asAdmin();
    const other = await signUp();
    expect(((await (await req('/api/me', { cookie: boss })).json()) as any).isAdmin).toBe(true);
    expect(((await (await req('/api/me', { cookie: other.cookie })).json()) as any).isAdmin).toBeUndefined();
    expect((await req('/api/admin/overview', { cookie: other.cookie })).status).toBe(404);
    expect((await req('/api/admin/apps/xoauth', { method: 'PUT', cookie: other.cookie, body: '{}' })).status).toBe(404);
    // No ADMIN_EMAIL set: nobody is admin.
    expect((await app.request(`${ORIGIN}/api/admin/overview`, { headers: { origin: ORIGIN, cookie: boss } }, env)).status).toBe(404);
    const o: any = await (await req('/api/admin/overview', { cookie: boss })).json();
    expect(o.users).toBeGreaterThanOrEqual(2);
    expect(o.switches).toEqual({ signups_closed: false, free_ai_paused: false });
  });

  it('lists users and deletes another account only with its email typed', async () => {
    const boss = await asAdmin();
    const victim = await signUp();
    const list: any = await (await req(`/api/admin/users?q=${encodeURIComponent(victim.email)}`, { cookie: boss })).json();
    expect(list.users).toHaveLength(1);
    const id = list.users[0].id;
    expect((await req(`/api/admin/users/${id}`, { method: 'DELETE', cookie: boss, body: JSON.stringify({ confirm: 'nope' }) })).status).toBe(400);
    expect((await req(`/api/admin/users/${id}`, { method: 'DELETE', cookie: boss, body: JSON.stringify({ confirm: victim.email }) })).status).toBe(200);
    expect((await req('/api/me', { cookie: victim.cookie })).status).toBe(401);
  });

  it('closes sign-ups and pauses the free model', async () => {
    const boss = await asAdmin();
    await req('/api/admin/switches', { method: 'PUT', cookie: boss, body: JSON.stringify({ signups_closed: true, free_ai_paused: true }) });
    const blocked = await req('/api/auth/sign-up/email', {
      method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.9' }, body: JSON.stringify({ email: `late${Date.now()}@example.com`, password: 'correct-horse-battery', name: 'Late' }),
    });
    expect(blocked.status).toBe(403);
    const AI = { run: vi.fn(async () => ({ response: 'hi' })) };
    const p: any = await (await app.request(`${ORIGIN}/api/platform-ai`, { headers: { origin: ORIGIN, cookie: boss } }, { ...adminEnv, AI })).json();
    expect(p.available).toBe(false);
    await req('/api/admin/switches', { method: 'PUT', cookie: boss, body: JSON.stringify({ signups_closed: false, free_ai_paused: false }) });
    expect(AI.run).not.toHaveBeenCalled();
  });
});

describe('plans', () => {
  it('admin moves a user to Pro, which raises their daily free-model allowance', async () => {
    const boss = await asAdmin();
    const u = await signUp();
    const limits = async () => ((await (await req('/api/platform-ai', { cookie: u.cookie })).json()) as any).limits;
    expect(await limits()).toEqual({ text: 25, image: 4 });
    const list: any = await (await req(`/api/admin/users?q=${encodeURIComponent(u.email)}`, { cookie: boss })).json();
    expect(list.users[0].plan).toBe('free');
    const id = list.users[0].id;
    expect((await req(`/api/admin/users/${id}/plan`, { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ plan: 'pro' }) })).status).toBe(404);
    expect((await req(`/api/admin/users/${id}/plan`, { method: 'PUT', cookie: boss, body: JSON.stringify({ plan: 'gold' }) })).status).toBe(400);
    expect((await req(`/api/admin/users/${id}/plan`, { method: 'PUT', cookie: boss, body: JSON.stringify({ plan: 'pro' }) })).status).toBe(200);
    expect(await limits()).toEqual({ text: 75, image: 12 });
    expect(((await (await req('/api/me', { cookie: u.cookie })).json()) as any).workspace.plan).toBe('pro');
  });
});

describe('priority', () => {
  it('admin turns priority on for every workspace a user owns', async () => {
    const boss = await asAdmin();
    const u = await signUp();
    const find = async () => ((await (await req(`/api/admin/users?q=${encodeURIComponent(u.email)}`, { cookie: boss })).json()) as any).users[0];
    const before = await find();
    expect(before.priority).toBe(false);
    const put = (cookie: string, body: unknown) => req(`/api/admin/users/${before.id}/priority`, { method: 'PUT', cookie, body: JSON.stringify(body) });
    expect((await put(u.cookie, { priority: true })).status).toBe(404);
    expect((await put(boss, { priority: 'yes' })).status).toBe(400);
    expect((await put(boss, { priority: true })).status).toBe(200);
    expect((await find()).priority).toBe(true);
    expect((await put(boss, { priority: false })).status).toBe(200);
    expect((await find()).priority).toBe(false);
  });

  it('admin sets the priority share (0–100), 80 by default', async () => {
    const boss = await asAdmin();
    const u = await signUp();
    const share = async () => ((await (await req('/api/admin/users', { cookie: boss })).json()) as any).priorityShare;
    expect(await share()).toBe(80);
    const put = (cookie: string, body: unknown) => req('/api/admin/priority-share', { method: 'PUT', cookie, body: JSON.stringify(body) });
    expect((await put(u.cookie, { share: 60 })).status).toBe(404);
    for (const bad of [101, -1, 50.5, '70']) expect((await put(boss, { share: bad })).status).toBe(400);
    expect((await put(boss, { share: 60 })).status).toBe(200);
    expect(await share()).toBe(60);
    expect((await put(boss, { share: 80 })).status).toBe(200);
  });
});

describe('shared sign-in apps', () => {
  it('lets a user sign in to X with Quilark’s app (PKCE), posts, and enforces the daily cap', async () => {
    const boss = await asAdmin();
    const bad = await req('/api/admin/apps/xoauth', { method: 'PUT', cookie: boss, body: JSON.stringify({ clientId: 'abcd1234', clientSecret: SECRET, wsDailyCap: -1 }) });
    expect(bad.status).toBe(400);
    expect((await req('/api/admin/apps/xoauth', { method: 'PUT', cookie: boss, body: JSON.stringify({ clientId: 'quilark-x-client', clientSecret: SECRET, wsDailyCap: 1, dailyCap: 50 }) })).status).toBe(200);
    const apps: any = await (await req('/api/admin/apps', { cookie: boss })).json();
    const x = apps.apps.find((a: any) => a.id === 'xoauth');
    expect(x.app).toMatchObject({ clientId: 'quilark-x-client', enabled: true, wsDailyCap: 1 });
    expect(JSON.stringify(apps)).not.toContain(SECRET);

    const u = await signUp();
    const mine: any = await (await req('/api/oauth/apps', { cookie: u.cookie })).json();
    expect(mine.platforms.find((p: any) => p.id === 'xoauth')).toMatchObject({ shared: true, app: null });

    const start: any = await (await req('/api/oauth/xoauth/start', { method: 'POST', cookie: u.cookie, body: '{}' })).json();
    const url = new URL(start.url);
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe('quilark-x-client');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const state = url.searchParams.get('state')!;
    const { verifier, challenge } = await pkceFromState(state);
    expect(url.searchParams.get('code_challenge')).toBe(challenge);

    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u2: string, init: RequestInit = {}) => {
      const s = String(u2);
      calls.push({ url: s, init });
      if (s === 'https://api.x.com/2/oauth2/token') return json({ access_token: ACCESS, refresh_token: 'X-REFRESH-0123456789', expires_in: 7200 });
      if (s === 'https://api.x.com/2/users/me') return json({ data: { id: '42', username: 'ada' } });
      if (s === 'https://api.x.com/2/tweets') return json({ data: { id: '777' } }, 201);
      return json({ error: 'unexpected' }, 404);
    }));
    const cb = await app.request(`${ORIGIN}/api/oauth/callback/xoauth?${new URLSearchParams({ code: 'c1', state })}`, { headers: { cookie: u.cookie } }, adminEnv);
    const loc = new URL(cb.headers.get('location')!, ORIGIN);
    const grant = loc.searchParams.get('grant')!;
    expect(grant).toBeTruthy();
    const tokenCall = calls.find((c) => c.url.endsWith('/oauth2/token'))!;
    expect(String(tokenCall.init.body)).toContain(`code_verifier=${verifier}`);
    expect(new Headers(tokenCall.init.headers).get('authorization')).toBe(`Basic ${btoa(`quilark-x-client:${SECRET}`)}`);

    const ch: any = await (await req(`/api/oauth/grants/${grant}`, { method: 'POST', cookie: u.cookie, body: JSON.stringify({ accountId: '42' }) })).json();
    expect(ch.account).toBe('@ada');
    expect(ch.config.appSource).toBe('shared');

    const publish = async (text: string) => {
      const d: any = await (await req('/api/drafts', { method: 'POST', cookie: u.cookie, body: '{}' })).json();
      await req(`/api/drafts/${d.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, platforms: ['x'], variants: { x: text } }) });
      return (await (await req(`/api/drafts/${d.id}/publish`, { method: 'POST', cookie: u.cookie, body: JSON.stringify({ channelIds: [ch.id] }) })).json()) as any;
    };
    const first = await publish('Hello X');
    expect(first.posts[0].status).toBe('sent');
    const tweet = calls.find((c) => c.url.endsWith('/2/tweets'))!;
    expect(JSON.parse(String(tweet.init.body))).toEqual({ text: 'Hello X' });

    // Cap is 1 per workspace per day.
    const second = await publish('Again');
    expect(second.posts[0].status).toBe('failed');
    expect(second.posts[0].error).toContain('today');
    expect(calls.filter((c) => c.url.endsWith('/2/tweets'))).toHaveLength(1);

    const ov: any = await (await req('/api/admin/overview', { cookie: boss })).json();
    expect(ov.sharedPostsToday.xoauth).toBe(1);

    // Turned off: no new sign-ins.
    await req('/api/admin/apps/xoauth', { method: 'PUT', cookie: boss, body: JSON.stringify({ enabled: false }) });
    expect((await req('/api/oauth/xoauth/start', { method: 'POST', cookie: u.cookie, body: '{}' })).status).toBe(400);
    await req('/api/admin/apps/xoauth', { method: 'DELETE', cookie: boss });
  });

  it('gives the cap back when a post fails at the network', async () => {
    const boss = await asAdmin();
    await req('/api/admin/apps/linkedin', { method: 'PUT', cookie: boss, body: JSON.stringify({ clientId: 'quilark-li', clientSecret: SECRET, wsDailyCap: 1 }) });
    const u = await signUp();
    const start: any = await (await req('/api/oauth/linkedin/start', { method: 'POST', cookie: u.cookie, body: '{}' })).json();
    const state = new URL(start.url).searchParams.get('state')!;
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(async (u2: string) => {
      const s = String(u2);
      if (s.includes('accessToken')) return json({ access_token: ACCESS, expires_in: 5_184_000 });
      if (s.includes('userinfo')) return json({ sub: 'li-9', name: 'Ada' });
      if (s.includes('/rest/posts')) return fail ? json({ message: 'bad' }, 400) : json({}, 201);
      return json({}, 404);
    }));
    const cb = await app.request(`${ORIGIN}/api/oauth/callback/linkedin?${new URLSearchParams({ code: 'c', state })}`, { headers: { cookie: u.cookie } }, adminEnv);
    const grant = new URL(cb.headers.get('location')!, ORIGIN).searchParams.get('grant')!;
    const ch: any = await (await req(`/api/oauth/grants/${grant}`, { method: 'POST', cookie: u.cookie, body: JSON.stringify({ accountId: 'li-9' }) })).json();
    const publish = async () => {
      const d: any = await (await req('/api/drafts', { method: 'POST', cookie: u.cookie, body: '{}' })).json();
      await req(`/api/drafts/${d.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, platforms: ['linkedin'], variants: { linkedin: 'Hi' } }) });
      return (await (await req(`/api/drafts/${d.id}/publish`, { method: 'POST', cookie: u.cookie, body: JSON.stringify({ channelIds: [ch.id] }) })).json()) as any;
    };
    expect((await publish()).posts[0].status).toBe('failed');
    fail = false;
    expect((await publish()).posts[0].status).toBe('sent'); // the failed one didn't use the only slot
    await req('/api/admin/apps/linkedin', { method: 'DELETE', cookie: boss });
    await env.DB.prepare("DELETE FROM rate_limit WHERE bucket LIKE 'shared:%'").run();
  });
});

describe('admin X reading', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('keeps one key per provider, never shows it, and reports the TwitterAPIs balance', async () => {
    const boss = await asAdmin();
    vi.stubGlobal('fetch', vi.fn(async (u: any) => (String(u) === 'https://api.twitterapis.com/account/me' ? json({ email: 'private@example.com', credits_remaining: 0.48 }) : json({}, 404))));
    const put = (p: string, b: object) => req(`/api/admin/xread/${p}`, { method: 'PUT', cookie: boss, body: JSON.stringify(b) });
    expect((await put('nope', { token: 'k' })).status).toBe(404);
    expect((await put('twitterapis', {})).status).toBe(400);
    expect((await put('twitterapis', { token: 'ta-secret-key-123' })).status).toBe(200);
    const text = await (await req('/api/admin/xread', { cookie: boss })).text();
    expect(text).not.toContain('ta-secret-key-123');
    expect(text).not.toContain('private@example.com');
    const [x, t] = JSON.parse(text).providers;
    expect(JSON.parse(text).providers).toHaveLength(6);
    expect(x).toMatchObject({ id: 'x', token: null, balanceUsd: null });
    expect(t).toMatchObject({ id: 'twitterapis', balanceUsd: 0.48, token: { enabled: true, wsDailyCap: 160, dailyCap: 160 } });
    expect((await req('/api/admin/xread/twitterapis', { method: 'DELETE', cookie: boss })).status).toBe(200);
    expect(((await (await req('/api/admin/xread', { cookie: boss })).json()) as any).providers[1].token).toBeNull();
  });
});
