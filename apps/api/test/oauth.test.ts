import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { call, ORIGIN, signUp } from './helpers';
import { runScheduled } from '../src/routes/publish';
import { watchExpiry, signedMediaUrl } from '../src/data/oauth';
import { pollTiming } from '@autopilot/core';

afterEach(() => vi.unstubAllGlobals());
beforeAll(() => { pollTiming.ms = 0; });

const SECRET = 'client-secret-do-not-leak-123';
const ACCESS = 'ACCESS-token-do-not-leak-456';
const PAGE = 'PAGE-token-do-not-leak-789';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const post = (cookie: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie, body: JSON.stringify(body) });
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });

type Call = { url: string; init: RequestInit };
/** Stubs every platform the tests touch. */
function stubPlatforms(over: { refreshed?: string } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => {
    const url = String(u);
    calls.push({ url, init });
    if (url.includes('linkedin.com/oauth/v2/accessToken')) return json({ access_token: ACCESS, expires_in: 5_184_000 });
    if (url.includes('api.linkedin.com/v2/userinfo')) return json({ sub: 'li-123', name: 'Ada Lovelace' });
    if (url.includes('api.linkedin.com/rest/posts')) return json({}, 201, { 'x-restli-id': 'urn:li:share:1' });
    if (url.includes('graph.facebook.com/v27.0/oauth/access_token')) return json({ access_token: ACCESS, expires_in: 5_184_000 });
    if (url.includes('graph.facebook.com/v27.0/me?fields=id')) return json({ id: '5150' });
    if (url.includes('graph.facebook.com/v27.0/me/accounts')) return json({ data: [{ id: '111', name: 'My Page', access_token: PAGE }] });
    if (url.includes('graph.facebook.com/v27.0/111/feed')) return json({ id: '111_9' });
    if (url.includes('reddit.com/api/v1/access_token')) return json({ access_token: over.refreshed ?? ACCESS, refresh_token: 'REFRESH-token-0123456', expires_in: 3600 });
    if (url.includes('oauth.reddit.com/api/v1/me')) return json({ name: 'ada' });
    if (url.includes('oauth.reddit.com/api/submit')) return json({ json: { errors: [], data: { name: 't3_1', url: 'https://reddit.com/r/tech/1' } } });
    if (url.includes('api.pinterest.com/v5/oauth/token')) return json({ access_token: ACCESS, refresh_token: 'pinr-0123456789', expires_in: 2_592_000, refresh_token_expires_in: 5_184_000 }); // gitleaks:allow (fake test fixture)
    if (url.includes('api.pinterest.com/v5/boards')) return json({ items: [{ id: '55', name: 'Robots' }] });
    if (url.includes('api.instagram.com/oauth/access_token')) return json({ access_token: 'short-ig-token-123' });
    if (url.includes('graph.instagram.com/access_token')) return json({ access_token: ACCESS, expires_in: 5_184_000 });
    if (url.includes('graph.instagram.com/v27.0/me')) return json({ user_id: '9', username: 'ada' });
    if (url.endsWith('/9/media')) return json({ id: 'c1' });
    if (url.includes('/c1?')) return json({ status_code: 'FINISHED' });
    if (url.endsWith('/9/media_publish')) return json({ id: 'm1' });
    return json({ error: 'unexpected' }, 404);
  }));
  return calls;
}

async function addApp(cookie: string, platform: string) {
  const r = await call(`/api/oauth/apps/${platform}`, { method: 'PUT', cookie, body: JSON.stringify({ clientId: `${platform}-client-1`, clientSecret: SECRET }) });
  expect(r.status).toBe(200);
}
const callback = (cookie: string, platform: string, q: Record<string, string>) =>
  app.request(`${ORIGIN}/api/oauth/callback/${platform}?${new URLSearchParams(q)}`, { headers: { cookie } }, env);

/** Runs start → platform → callback and returns the grant id from the redirect. */
async function signIn(cookie: string, platform: string) {
  await addApp(cookie, platform);
  const start: any = await (await post(cookie, `/api/oauth/${platform}/start`)).json();
  const state = new URL(start.url).searchParams.get('state')!;
  stubPlatforms();
  const res = await callback(cookie, platform, { code: 'auth-code-1', state });
  vi.unstubAllGlobals();
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get('location')!, ORIGIN);
  expect(loc.pathname).toBe('/channels');
  return { grant: loc.searchParams.get('grant')!, loc };
}

async function draftFor(cookie: string, platform: string, text: string, media: string[] = []) {
  const d: any = await (await post(cookie, '/api/drafts', {})).json();
  const r: any = await (await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie, body: JSON.stringify({ revision: d.revision, platforms: [platform], variants: { [platform]: text }, media }) })).json();
  return r;
}

describe('developer apps', () => {
  it('saves an app, shows the redirect URL and never returns the secret', async () => {
    const u = await signUp();
    expect((await call('/api/oauth/apps/linkedin', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ clientId: 'x', clientSecret: 'y' }) })).status).toBe(400);
    expect((await call('/api/oauth/apps/myspace', { method: 'PUT', cookie: u.cookie, body: '{}' })).status).toBe(404);
    await addApp(u.cookie, 'linkedin');
    const text = await (await call('/api/oauth/apps', { cookie: u.cookie })).text();
    expect(text).not.toContain(SECRET);
    const li = JSON.parse(text).platforms.find((p: any) => p.id === 'linkedin');
    expect(li).toMatchObject({ app: { clientId: 'linkedin-client-1' }, redirectUri: 'http://localhost:8787/api/oauth/callback/linkedin' });
    const row: any = await env.DB.prepare("SELECT secret_ciphertext FROM oauth_app WHERE platform = 'linkedin' AND client_id = 'linkedin-client-1'").first();
    expect(row.secret_ciphertext).not.toContain(SECRET);
  });

  it('needs the app before starting', async () => {
    const u = await signUp();
    expect((await post(u.cookie, '/api/oauth/linkedin/start')).status).toBe(400);
  });
});

describe('sign-in flow', () => {
  it('LinkedIn: start, callback, pick, post; tokens stay sealed', async () => {
    const u = await signUp();
    await addApp(u.cookie, 'linkedin');
    const start: any = await (await post(u.cookie, '/api/oauth/linkedin/start')).json();
    const url = new URL(start.url);
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:8787/api/oauth/callback/linkedin');
    const state = url.searchParams.get('state')!;
    expect(await env.DB.prepare('SELECT 1 FROM oauth_state WHERE state_hash = ?').bind(state).first()).toBeNull(); // only the hash is stored

    const calls = stubPlatforms();
    const res = await callback(u.cookie, 'linkedin', { code: 'auth-code-1', state });
    const grant = new URL(res.headers.get('location')!, ORIGIN).searchParams.get('grant')!;
    expect(grant).toMatch(/^og_/);
    expect(new URLSearchParams(String(calls[0]!.init.body)).get('client_secret')).toBe(SECRET);
    // State is single use.
    expect(new URL((await callback(u.cookie, 'linkedin', { code: 'x', state })).headers.get('location')!, ORIGIN).searchParams.get('oauth')).toBe('error');

    const g = await (await call(`/api/oauth/grants/${grant}`, { cookie: u.cookie })).text();
    expect(g).not.toContain(ACCESS);
    expect(JSON.parse(g).accounts).toEqual([{ id: 'li-123', name: 'Ada Lovelace' }]);
    const ch = await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'li-123' });
    expect(ch.status).toBe(201);
    const channel: any = await ch.json();
    expect(channel).toMatchObject({ kind: 'linkedin', label: 'Ada Lovelace', platform: 'linkedin' });
    expect(channel.tokenExpiresAt).toBeGreaterThan(Date.now() + 50 * 86_400_000);
    expect(JSON.stringify(channel)).not.toContain(ACCESS);
    expect((await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'li-123' })).status).toBe(404); // used up

    const d = await draftFor(u.cookie, 'linkedin', 'Hello (LinkedIn)');
    const sent = stubPlatforms();
    const r: any = await (await post(u.cookie, `/api/drafts/${d.id}/publish`, { channelIds: [channel.id] })).json();
    expect(r.posts[0]).toMatchObject({ status: 'sent', resultUrl: 'https://www.linkedin.com/feed/update/urn:li:share:1/' });
    const body = JSON.parse(String(sent.find((c) => c.url.includes('/rest/posts'))!.init.body));
    expect(body).toMatchObject({ author: 'urn:li:person:li-123', commentary: 'Hello \\(LinkedIn\\)' });
  });

  it('rejects a callback from another signed-in user and needs a session', async () => {
    const a = await signUp();
    const b = await signUp();
    await addApp(a.cookie, 'linkedin');
    const start: any = await (await post(a.cookie, '/api/oauth/linkedin/start')).json();
    const state = new URL(start.url).searchParams.get('state')!;
    expect((await callback('', 'linkedin', { code: 'c', state })).headers.get('location')).toBe('/sign-in');
    stubPlatforms();
    const res = await callback(b.cookie, 'linkedin', { code: 'c', state });
    expect(new URL(res.headers.get('location')!, ORIGIN).searchParams.get('oauth')).toBe('error');
    // b can't read or use a's grant either.
    const { grant } = await signIn(a.cookie, 'linkedin');
    expect((await call(`/api/oauth/grants/${grant}`, { cookie: b.cookie })).status).toBe(404);
    expect((await post(b.cookie, `/api/oauth/grants/${grant}`, { accountId: 'li-123' })).status).toBe(404);
  });

  it('a denied sign-in comes back as denied', async () => {
    const u = await signUp();
    await addApp(u.cookie, 'linkedin');
    const start: any = await (await post(u.cookie, '/api/oauth/linkedin/start')).json();
    const res = await callback(u.cookie, 'linkedin', { error: 'access_denied', state: new URL(start.url).searchParams.get('state')! });
    expect(new URL(res.headers.get('location')!, ORIGIN).searchParams.get('oauth')).toBe('denied');
  });

  it('reconnecting the same account renews the channel instead of adding one', async () => {
    const u = await signUp();
    const first = await signIn(u.cookie, 'linkedin');
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${first.grant}`, { accountId: 'li-123' })).json();
    await env.DB.prepare('UPDATE channel SET token_warned_at = 1, last_error = ? WHERE id = ?').bind('expired', ch.id).run();
    const second = await signIn(u.cookie, 'linkedin');
    const again = await post(u.cookie, `/api/oauth/grants/${second.grant}`, { accountId: 'li-123' });
    expect(again.status).toBe(200);
    expect(((await again.json()) as any).id).toBe(ch.id);
    const row: any = await env.DB.prepare('SELECT token_warned_at, last_error FROM channel WHERE id = ?').bind(ch.id).first();
    expect(row).toEqual({ token_warned_at: null, last_error: null });
  });

  it('Facebook posts with the page token, not the user token', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'facebook');
    stubPlatforms();
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: '111' })).json();
    expect(ch.tokenExpiresAt).toBeNull();
    expect(ch.config.metaUserId).toBe('5150'); // kept for Meta's data-deletion callback
    const d = await draftFor(u.cookie, 'facebook', 'Page news');
    const calls = stubPlatforms();
    await post(u.cookie, `/api/drafts/${d.id}/publish`, { channelIds: [ch.id] });
    const feed = calls.find((c) => c.url.endsWith('/111/feed'))!;
    expect(new URLSearchParams(String(feed.init.body)).get('access_token')).toBe(PAGE);
  });

  it('Reddit needs a subreddit, and a typo does not burn the sign-in', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'reddit');
    expect((await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'ada', target: 'not a sub!' })).status).toBe(400);
    const ok = await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'ada', target: 'r/tech' });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ account: 'u/ada → r/tech', config: { subreddit: 'tech' } });
  });
});

describe('tokens and images', () => {
  it('refreshes a Reddit token that is about to run out before posting', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'reddit');
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'ada', target: 'tech' })).json();
    const before: any = await env.DB.prepare('SELECT secret_ciphertext FROM channel WHERE id = ?').bind(ch.id).first();
    // Make the stored token look expired.
    const { seal } = await import('../src/data/vault');
    await env.DB.prepare('UPDATE channel SET secret_ciphertext = ? WHERE id = ?')
      .bind(await seal(env, JSON.stringify({ access: 'old-access-123456', refresh: 'REFRESH-token-0123456', expiresAt: Date.now() - 1000 })), ch.id).run();
    const d = await draftFor(u.cookie, 'reddit', 'Title line\nBody');
    const calls = stubPlatforms({ refreshed: 'NEW-access-token-99999' });
    const r: any = await (await post(u.cookie, `/api/drafts/${d.id}/publish`, { channelIds: [ch.id] })).json();
    expect(r.posts[0].status).toBe('sent');
    expect(new URLSearchParams(String(calls[0]!.init.body)).get('grant_type')).toBe('refresh_token');
    const submit = calls.find((c) => c.url.includes('/api/submit'))!;
    expect(new Headers(submit.init.headers).get('authorization')).toBe('Bearer NEW-access-token-99999');
    const after: any = await env.DB.prepare('SELECT secret_ciphertext FROM channel WHERE id = ?').bind(ch.id).first();
    expect(after.secret_ciphertext).not.toBe(before.secret_ciphertext);
    expect(after.secret_ciphertext).not.toContain('NEW-access');
  });

  it('a network hiccup while renewing a token retries later instead of asking to reconnect', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'reddit');
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'ada', target: 'tech' })).json();
    const { seal } = await import('../src/data/vault');
    await env.DB.prepare('UPDATE channel SET secret_ciphertext = ? WHERE id = ?')
      .bind(await seal(env, JSON.stringify({ access: 'old-access-123456', refresh: 'REFRESH-token-0123456', expiresAt: Date.now() - 1000 })), ch.id).run();
    const { freshSecret } = await import('../src/data/oauth');
    const row: any = await env.DB.prepare('SELECT * FROM channel WHERE id = ?').bind(ch.id).first();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })));
    await expect(freshSecret(env, row)).rejects.toMatchObject({ retryable: true });
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'invalid_grant' }, 400)));
    await expect(freshSecret(env, row)).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('Connect it again') });
  });

  it('Pinterest refuses a draft with no image', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'pinterest');
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: '55' })).json();
    const d = await draftFor(u.cookie, 'pinterest', 'A pin');
    const r = await post(u.cookie, `/api/drafts/${d.id}/publish`, { channelIds: [ch.id] });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toBe('Pinterest needs an image.');
  });

  it('Instagram gets a signed link to the upload, and the link serves only that image for an hour', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'instagram');
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: '9' })).json();
    const m: any = await (await call('/api/media/upload?kind=upload', { method: 'POST', cookie: u.cookie, headers: { 'content-type': 'image/png' }, body: PNG })).json();
    const d = await draftFor(u.cookie, 'instagram', 'Caption', [m.id]);
    const calls = stubPlatforms();
    // PNG upload: Instagram wants JPEG, so the post fails with a clear message.
    const r: any = await (await post(u.cookie, `/api/drafts/${d.id}/publish`, { channelIds: [ch.id] })).json();
    expect(r.posts[0]).toMatchObject({ status: 'failed', error: 'Instagram needs a JPEG image.' });
    expect(calls).toHaveLength(0);

    await env.DB.prepare("UPDATE media SET mime = 'image/jpeg' WHERE id = ?").bind(m.id).run();
    const d2 = await draftFor(u.cookie, 'instagram', 'Caption', [m.id]);
    const calls2 = stubPlatforms();
    const r2: any = await (await post(u.cookie, `/api/drafts/${d2.id}/publish`, { channelIds: [ch.id] })).json();
    expect(r2.posts[0].status).toBe('sent');
    const link = new URLSearchParams(String(calls2[0]!.init.body)).get('image_url')!;
    expect(link).toMatch(new RegExp(`^http://localhost:8787/m/${m.id}/\\d+/[\\w-]+\\.jpg$`));
    vi.unstubAllGlobals();

    const got = await app.request(link, {}, env);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
    const parts = new URL(link).pathname.split('/');
    expect((await app.request(`${ORIGIN}/m/${parts[2]}/${Number(parts[3]) + 60}/${parts[4]}`, {}, env)).status).toBe(404);
    const other: any = await (await call('/api/media/upload?kind=upload', { method: 'POST', cookie: u.cookie, headers: { 'content-type': 'image/png' }, body: PNG })).json();
    expect((await app.request(`${ORIGIN}/m/${other.id}/${parts[3]}/${parts[4]}`, {}, env)).status).toBe(404);
    const old = await signedMediaUrl(env, m.id, 'image/jpeg');
    vi.useFakeTimers({ now: Date.now() + 2 * 3_600_000, toFake: ['Date'] });
    expect((await app.request(old, {}, env)).status).toBe(404);
    vi.useRealTimers();
  });

  it('warns once on Telegram when a LinkedIn sign-in is about to end', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'linkedin');
    const ch: any = await (await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'li-123' })).json();
    const ws: any = await env.DB.prepare('SELECT workspace_id FROM channel WHERE id = ?').bind(ch.id).first();
    await env.DB.prepare("INSERT INTO tg_link (workspace_id, user_id, chat_id, username, created_at) SELECT ?, owner_id, '777', 'me', ? FROM workspace WHERE id = ?")
      .bind(ws.workspace_id, Date.now(), ws.workspace_id).run();
    // Others from earlier tests must not get in the way: push them out of the window.
    await env.DB.prepare('UPDATE channel SET token_expires_at = ? WHERE token_expires_at IS NOT NULL').bind(Date.now() + 365 * 86_400_000).run();
    await env.DB.prepare('UPDATE channel SET token_expires_at = ? WHERE id = ?').bind(Date.now() + 3 * 86_400_000 - 1000, ch.id).run();
    const sent: Call[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u2: string, init: RequestInit = {}) => { sent.push({ url: String(u2), init }); return json({ ok: true, result: { message_id: 1 } }); }));
    expect(await watchExpiry(env)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]!.init.body)).text).toContain('stops posting in 3 days');
    expect(await watchExpiry(env)).toBe(0);
    expect(sent).toHaveLength(1);
    // The cron runs it on idle ticks.
    await env.DB.prepare("UPDATE post SET status = 'canceled' WHERE status IN ('queued', 'sending')").run();
    expect(await runScheduled(env)).toMatchObject({ expiry: 0 });
  });
});

describe('delete account', () => {
  it('needs the email typed, then removes the user and everything in their workspace', async () => {
    const u = await signUp();
    const { grant } = await signIn(u.cookie, 'linkedin');
    await post(u.cookie, `/api/oauth/grants/${grant}`, { accountId: 'li-123' });
    const ws: any = await env.DB.prepare('SELECT w.id FROM workspace w JOIN "user" x ON x.id = w.owner_id WHERE x.email = ?').bind(u.email).first();
    expect((await call('/api/account', { method: 'DELETE', cookie: u.cookie, body: JSON.stringify({ confirm: 'nope@example.com' }) })).status).toBe(400);
    const r = await call('/api/account', { method: 'DELETE', cookie: u.cookie, body: JSON.stringify({ confirm: u.email.toUpperCase() }) });
    expect(r.status).toBe(200);
    for (const table of ['channel', 'oauth_app', 'draft', 'audit_log']) {
      expect(await env.DB.prepare(`SELECT 1 FROM ${table} WHERE workspace_id = ?`).bind(ws.id).first()).toBeNull();
    }
    expect(await env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(u.email).first()).toBeNull();
    expect((await call('/api/me', { cookie: u.cookie })).status).toBe(401);
  });
});
