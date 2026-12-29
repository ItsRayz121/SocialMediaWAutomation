import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import type { XProviderId } from '@autopilot/core';
import { call, signUp } from './helpers';
import { seal } from '../src/data/vault';
import { setSharedXRead } from '../src/data/xread';

afterEach(() => vi.unstubAllGlobals());

/** Sets the admin's shared X read token straight in the DB (no admin auth needed for the test). */
async function setShared(token: string, opts: { enabled?: boolean; wsDailyCap?: number; dailyCap?: number; provider?: XProviderId } = {}) {
  await setSharedXRead(env, opts.provider ?? 'x', {
    ciphertext: await seal(env, token), masked: `${token.slice(0, 3)}\u2022\u2022\u2022\u2022`,
    enabled: opts.enabled ?? true, wsDailyCap: opts.wsDailyCap ?? 1000, dailyCap: opts.dailyCap ?? 10000,
  });
}
const sourceSecret = (wsId: string) =>
  env.DB.prepare('SELECT s.secret_ciphertext AS c FROM source s JOIN workspace_source w ON w.source_id = s.id WHERE w.id = ?').bind(wsId).first<{ c: string | null }>();

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const addX = (cookie: string, body: Record<string, unknown>) => call('/api/sources/x', { method: 'POST', cookie, body: JSON.stringify(body) });

function stubX(opts: { timeline?: (u: URL) => Response } = {}) {
  const seen: { url: URL; auth: string | null }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
    const m = url.pathname.match(/^\/2\/users\/by\/username\/(\w+)$/);
    if (m && m[1] === 'limited') return json({ title: 'Too Many Requests' }, 429);
    if (m) return m[1] === 'ghost' ? json({ errors: [{ title: 'Not Found Error' }] }) : json({ data: { id: /^alice2?$/i.test(m[1]!) ? '111' : '222', username: m[1], name: m[1] } });
    if (/^\/2\/users\/\d+\/tweets$/.test(url.pathname)) return opts.timeline?.(url) ?? json({ meta: { result_count: 0 } });
    return new Response('nope', { status: 404 });
  }));
  return seen;
}

describe('X account sources', () => {
  it('adds handles with one token, reuses it, skips duplicates and unknown accounts', async () => {
    const { cookie } = await signUp();
    const seen = stubX();
    expect((await addX(cookie, { handles: '@alice' })).status).toBe(400); // no token yet
    expect((await addX(cookie, { handles: 'bad-name', apiKey: 't' })).status).toBe(400);
    const res = await addX(cookie, { handles: '@alice, x.com/ghost', apiKey: 'secret-token-1', include: ['ai'] });
    expect(res.status).toBe(201);
    const body: any = await res.json();
    expect(body.added).toHaveLength(1);
    expect(body.added[0]).toMatchObject({ label: 'X: @alice', api: 'x', include: ['ai'] });
    expect(body.added[0].url).toBeUndefined();
    expect(body.notFound).toEqual(['ghost']);
    expect(seen[0]!.auth).toBe('Bearer secret-token-1');
    expect(JSON.stringify(body)).not.toContain('secret-token-1');

    expect((await addX(cookie, { handles: 'ALICE' })).status).toBe(409);
    const again: any = await (await addX(cookie, { handles: 'bob alice' })).json(); // saved token
    expect(again.added.map((s: any) => s.label)).toEqual(['X: @bob']);
    expect(again.already).toEqual(['alice']);
    expect(seen.at(-1)!.auth).toBe('Bearer secret-token-1');
    const rows: any = await env.DB.prepare("SELECT url, catalog_id, title FROM source WHERE api = 'x' ORDER BY title").all();
    expect(rows.results.map((r: any) => r.url)).toContain('https://api.x.com/2/users/111/tweets');
  });

  it('reads new posts on refresh and asks only for newer ones next time', async () => {
    const { cookie } = await signUp();
    const id = '1866000000000000000';
    const seen = stubX({ timeline: (u) => (u.searchParams.get('since_id') ? json({ meta: { result_count: 0 } }) : json({ data: [{ id, text: 'Hello from X' }], meta: { newest_id: id, result_count: 1 } })) });
    const added: any = await (await addX(cookie, { handles: 'alice', apiKey: 'tok' })).json();
    const wsId = added.added[0].id;
    const r1: any = await (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(r1).toMatchObject({ ok: true, added: 1 });
    const inbox: any = await (await call('/api/inbox', { cookie })).json();
    expect(inbox.items[0]).toMatchObject({ title: 'Hello from X', url: `https://x.com/alice/status/${id}`, author: '@alice' });
    await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' });
    expect(seen.at(-1)!.url.searchParams.get('since_id')).toBe(id);
  });

  it('retries without picture fields on 400, and explains X errors without the token', async () => {
    const { cookie } = await signUp();
    let calls = 0;
    stubX({ timeline: (u) => { calls++; return u.searchParams.has('expansions') ? json({ title: 'Invalid Request' }, 400) : json({ meta: { result_count: 0 } }); } });
    const wsId = ((await (await addX(cookie, { handles: 'alice', apiKey: 'tok' })).json()) as any).added[0].id;
    const r: any = await (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(r.ok).toBe(true);
    expect(calls).toBe(2);

    stubX({ timeline: () => json({ title: 'Unauthorized' }, 401) });
    const bad: any = await (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/refused the token/);
  });

  it('replacing the token on one X source updates all of them', async () => {
    const { cookie } = await signUp();
    stubX();
    const a: any = await (await addX(cookie, { handles: 'alice bob', apiKey: 'old-token-1' })).json();
    await call(`/api/sources/${a.added[0].id}`, { method: 'PATCH', cookie, body: JSON.stringify({ apiKey: 'new-token-22' }) });
    const list: any = await (await call('/api/sources', { cookie })).json();
    const masks = new Set(list.sources.map((s: any) => s.masked));
    expect(masks.size).toBe(1);
    expect([...masks][0]).not.toBe(a.added[0].masked);
  });

  it('treats a renamed account (same id) as already added', async () => {
    const { cookie } = await signUp();
    stubX();
    await addX(cookie, { handles: 'alice', apiKey: 'tok' });
    const r = await addX(cookie, { handles: 'alice2' });
    expect(r.status).toBe(409);
    const both: any = await (await addX(cookie, { handles: 'alice2 bob' })).json();
    expect(both.added.map((s: any) => s.label)).toEqual(['X: @bob']);
    expect(both.already).toEqual(['alice2']);
  });

  it('drops since_id when X refuses it, and fails a 200 that only carries errors', async () => {
    const { cookie } = await signUp();
    const id = '1866000000000000000';
    stubX({ timeline: () => json({ data: [{ id, text: 'First' }], meta: { newest_id: id } }) });
    const wsId = ((await (await addX(cookie, { handles: 'alice', apiKey: 'tok' })).json()) as any).added[0].id;
    await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' });
    const seen = stubX({ timeline: (u) => (u.searchParams.has('since_id') ? json({ title: 'Invalid' }, 400) : json({ meta: { result_count: 0 } })) });
    const r: any = await (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(r.ok).toBe(true);
    expect(seen.filter((x) => x.url.pathname.endsWith('/tweets'))).toHaveLength(3);

    stubX({ timeline: () => json({ errors: [{ title: 'Authorization Error', detail: 'Sorry, you are not authorized to see the Post.' }] }) });
    const bad: any = await (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/not authorized/);
  });

  it('never follows a redirect with the token', async () => {
    const { cookie } = await signUp();
    const seen = stubX({ timeline: () => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }) });
    const wsId = ((await (await addX(cookie, { handles: 'alice', apiKey: 'tok' })).json()) as any).added[0].id;
    const r: any = await (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(r.ok).toBe(false);
    expect(seen.some((x) => x.url.hostname === 'evil.example')).toBe(false);
  });

  it('the hourly cron skips paused X accounts', async () => {
    const { cookie } = await signUp();
    stubX();
    const added: any = await (await addX(cookie, { handles: 'alice bob', apiKey: 'tok' })).json();
    const [paused, live] = added.added.map((s: any) => s.id);
    await call(`/api/sources/${paused}`, { method: 'PATCH', cookie, body: JSON.stringify({ enabled: false }) });
    const fetched = async (wsId: string) => ((await env.DB.prepare('SELECT s.last_fetched_at AS t FROM source s JOIN workspace_source w ON w.source_id = s.id WHERE w.id = ?').bind(wsId).first()) as any).t;
    const { runScheduled } = await import('../src/data/queue');
    for (let i = 0; i < 20 && !(await fetched(live)); i++) await runScheduled(env);
    expect(await fetched(live)).toBeTruthy();
    expect(await fetched(paused)).toBeNull();
  });

  it('keeps accounts found before X stops, and saves a new token even when nothing is new', async () => {
    const { cookie } = await signUp();
    stubX();
    const r: any = await (await addX(cookie, { handles: 'alice limited bob', apiKey: 'tok-one-1' })).json();
    expect(r.added.map((s: any) => s.label)).toEqual(['X: @alice']);
    expect(r.notDone).toEqual(['limited', 'bob']);
    expect(r.error).toMatch(/rate limit/);
    const res = await addX(cookie, { handles: 'alice', apiKey: 'tok-two-22' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toMatch(/token is saved/);
    const list: any = await (await call('/api/sources', { cookie })).json();
    expect(list.sources[0].masked).not.toBe(r.added[0].masked);
  });

  it('asks for the token again when the saved one cannot be read', async () => {
    const { cookie } = await signUp();
    stubX();
    await addX(cookie, { handles: 'alice', apiKey: 'tok' });
    await env.DB.prepare("UPDATE source SET secret_ciphertext = 'v9.broken' WHERE api = 'x' AND title = '@alice' AND owner_workspace_id IN (SELECT workspace_id FROM workspace_source WHERE label = 'X: @alice')").run();
    const res = await addX(cookie, { handles: 'bob' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/Use another/);
  });

  it('reads through the admin shared token when the user adds no token of their own', async () => {
    const { cookie } = await signUp();
    await setShared('shared-tok-1');
    const seen = stubX();
    const r: any = await (await addX(cookie, { handles: 'alice bob', useShared: true })).json();
    expect(r.added.map((s: any) => s.label)).toEqual(['X: @alice', 'X: @bob']);
    // Shared sources store no token of their own; they read through the shared one.
    expect(await sourceSecret(r.added[0].id)).toMatchObject({ c: null });
    const list: any = await (await call('/api/sources', { cookie })).json();
    expect(list.xShared).toEqual(['x']);
    expect(list.sources.every((s: any) => s.masked === undefined)).toBe(true);
    // A check uses the admin's token, not one the user gave.
    const refreshed: any = await (await call(`/api/sources/${r.added[0].id}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
    expect(refreshed.ok).toBe(true);
    expect(seen.at(-1)!.auth).toBe('Bearer shared-tok-1');
  });

  it('stops shared reads when the per-user daily cap is reached', async () => {
    const { cookie } = await signUp(); // a fresh workspace, so its xread:<ws> bucket starts empty
    await setShared('shared-tok-2', { wsDailyCap: 1 });
    stubX();
    const r: any = await (await addX(cookie, { handles: 'alice bob', useShared: true })).json();
    expect(r.added.map((s: any) => s.label)).toEqual(['X: @alice']); // only the first lookup fit under the cap
    expect(r.notDone).toEqual(['bob']);
    expect(r.error).toMatch(/00:00/);
  });

  it('refuses the shared token when the admin has it off', async () => {
    const { cookie } = await signUp();
    await setShared('shared-tok-3', { enabled: false });
    stubX();
    const res = await addX(cookie, { handles: 'alice', useShared: true });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/off/i);
    const list: any = await (await call('/api/sources', { cookie })).json();
    expect(list.xShared).toEqual([]);
  });

  it('switches a shared X source to an own token and back', async () => {
    const { cookie } = await signUp();
    await setShared('shared-tok-4');
    const seen = stubX();
    const wsId = ((await (await addX(cookie, { handles: 'alice', useShared: true })).json()) as any).added[0].id;
    expect(await sourceSecret(wsId)).toMatchObject({ c: null });
    // Paste an own token: the source now carries it and reads bill the user's own app.
    await call(`/api/sources/${wsId}`, { method: 'PATCH', cookie, body: JSON.stringify({ apiKey: 'my-own-token-1' }) });
    expect((await sourceSecret(wsId))!.c).not.toBeNull();
    await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' });
    expect(seen.at(-1)!.auth).toBe('Bearer my-own-token-1');
    // Switch back to the shared token.
    await call(`/api/sources/${wsId}`, { method: 'PATCH', cookie, body: JSON.stringify({ useShared: true }) });
    expect(await sourceSecret(wsId)).toMatchObject({ c: null });
    await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' });
    expect(seen.at(-1)!.auth).toBe('Bearer shared-tok-4');
  });

  it('a since_id refusal keeps pictures on the retry', async () => {
    const { cookie } = await signUp();
    const id = '1866000000000000000';
    stubX({ timeline: () => json({ data: [{ id, text: 'First' }], meta: { newest_id: id } }) });
    const wsId = ((await (await addX(cookie, { handles: 'alice', apiKey: 'tok' })).json()) as any).added[0].id;
    await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' });
    const seen = stubX({ timeline: (u) => (u.searchParams.has('since_id') ? json({ title: 'Invalid' }, 400) : json({ meta: { result_count: 0 } })) });
    await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' });
    const tl = seen.filter((x) => x.url.pathname.endsWith('/tweets'));
    expect(tl).toHaveLength(3);
    expect(tl[2]!.url.searchParams.has('expansions')).toBe(true);
  });
});

describe('shared X reading: caps, failures and limits', () => {
  const id = '1866000000000000000';
  const refresh = async (cookie: string, wsId: string): Promise<any> => (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
  const row = (wsId: string) => env.DB.prepare('SELECT s.fail_count, s.owner_workspace_id AS ws, s.last_error FROM source s JOIN workspace_source w ON w.source_id = s.id WHERE w.id = ?').bind(wsId).first<{ fail_count: number; ws: string; last_error: string | null }>();
  const used = async (bucket: string) => (await env.DB.prepare('SELECT count FROM rate_limit WHERE bucket = ?').bind(`xread:${bucket}`).first<{ count: number }>())?.count ?? 0;
  async function sharedAlice(token: string) {
    const { cookie } = await signUp();
    await setShared(token);
    stubX();
    const wsId = ((await (await addX(cookie, { handles: 'alice', useShared: true })).json()) as any).added[0].id as string;
    return { cookie, wsId, ws: (await row(wsId))!.ws };
  }

  it('only answers X bills use a read', async () => {
    const { cookie, wsId, ws } = await sharedAlice('shared-tok-10');
    expect(await used(ws)).toBe(1); // the lookup
    await addX(cookie, { handles: 'ghost', useShared: true });
    await refresh(cookie, wsId); // no new posts
    stubX({ timeline: () => json({ title: 'Unavailable' }, 503) });
    await refresh(cookie, wsId);
    expect(await used(ws)).toBe(1);
    stubX({ timeline: () => json({ data: [{ id, text: 'Hi' }], meta: { newest_id: id } }) });
    await refresh(cookie, wsId);
    expect(await used(ws)).toBe(2);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout'); })); // X may have billed this one
    await refresh(cookie, wsId);
    expect(await used(ws)).toBe(3);
  });

  it('a used-up cap or switched-off reading is no failure, and refused reads are not counted', async () => {
    const { cookie, wsId, ws } = await sharedAlice('shared-tok-11');
    await setShared('shared-tok-11', { wsDailyCap: 1 });
    for (let i = 0; i < 2; i++) expect((await refresh(cookie, wsId)).error).toMatch(/00:00/);
    expect(await used(ws)).toBe(1);
    await setShared('shared-tok-11', { dailyCap: 0 });
    const all = await used('all');
    expect((await refresh(cookie, wsId)).error).toMatch(/shared X reading limit/);
    expect(await used('all')).toBe(all);
    expect(await used(ws)).toBe(1);
    await setShared('shared-tok-11', { enabled: false });
    expect((await refresh(cookie, wsId)).error).toMatch(/off/);
    expect(await row(wsId)).toMatchObject({ fail_count: 0, last_error: expect.stringMatching(/off/) });
  });

  it('never tells a shared user to fix a token or credits they do not have', async () => {
    const { cookie, wsId } = await sharedAlice('shared-tok-12');
    for (const status of [401, 402, 403]) {
      stubX({ timeline: () => json({ title: 'No' }, status) });
      expect((await refresh(cookie, wsId)).error).toMatch(/Quilark.s X reading isn.t working/);
    }
    expect((await row(wsId))!.fail_count).toBe(3);
    const { wakeSharedXSources } = await import('../src/data/xread');
    await wakeSharedXSources(env, 'x');
    expect((await row(wsId))!.fail_count).toBe(0);
  });

  it('looks nobody up when the workspace is full, and adds only as many as fit', async () => {
    const { cookie, wsId, ws } = await sharedAlice('shared-tok-13');
    const fill = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const sid = `src_fill_${crypto.randomUUID()}`;
        await env.DB.batch([
          env.DB.prepare("INSERT INTO source (id, url, kind, title, owner_workspace_id, created_at) VALUES (?, ?, 'rss', 'x', ?, 0)").bind(sid, `https://f.example/${sid}`, ws),
          env.DB.prepare("INSERT INTO workspace_source (id, workspace_id, source_id, label, include_json, exclude_json, created_at) VALUES (?, ?, ?, 'x', '[]', '[]', 0)").bind(`ws_${sid}`, ws, sid),
        ]);
      }
    };
    expect(wsId).toBeTruthy();
    await fill(48); // 49 of 50
    let seen = stubX();
    const r: any = await (await addX(cookie, { handles: 'bob carol', useShared: true })).json();
    expect(r.added).toHaveLength(1);
    expect(r.notDone).toEqual(['carol']);
    expect(seen).toHaveLength(1);
    seen = stubX();
    const full = await addX(cookie, { handles: 'dave', useShared: true });
    expect(full.status).toBe(400);
    expect(((await full.json()) as any).error).toMatch(/Limit is 50/);
    expect(seen).toHaveLength(0);
  });

  it('does not claim a token was saved when there is no X account to save it on', async () => {
    const { cookie } = await signUp();
    stubX();
    const error = ((await (await addX(cookie, { handles: 'ghost', apiKey: 'tok' })).json()) as any).error;
    expect(error).toMatch(/No X account found/);
    expect(error).not.toMatch(/saved/);
  });
});

describe('TwitterAPIs, the second reader', () => {
  const T = 'twitterapis' as const;
  const post = (n: number, more: object = {}) => ({ id: `18660000000000000${String(n).padStart(2, '0')}`, text: `Post ${n}`, is_retweet: false, is_reply: false, ...more });
  function stubT(timeline: (u: URL) => Response = () => json({ tweets: [] })) {
    const seen: { url: URL; auth: string | null }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
      const name = url.searchParams.get('username');
      if (url.hostname === 'api.x.com') return json({ data: { id: '111', username: 'alice', name: 'alice' } });
      if (url.pathname === '/twitter/user/info') return name === 'ghost' ? json({ error: 'not_found' }, 404) : json({ user: { id: name === 'alice' ? '111' : String(name!.length * 1000 + name!.charCodeAt(0)), username: name, name } });
      if (url.pathname === '/twitter/user/tweets') return timeline(url);
      return new Response('nope', { status: 404 });
    }));
    return seen;
  }
  const refresh = async (cookie: string, wsId: string): Promise<any> => (await call(`/api/sources/${wsId}/refresh`, { method: 'POST', cookie, body: '{}' })).json();
  const wsOf = async (wsId: string) => (await env.DB.prepare('SELECT workspace_id AS w FROM workspace_source WHERE id = ?').bind(wsId).first<{ w: string }>())!.w;
  const used = async (ws: string) => (await env.DB.prepare('SELECT count FROM rate_limit WHERE bucket = ?').bind(`xread:twitterapis:${ws}`).first<{ count: number }>())?.count ?? 0;

  it('picks up a post the reader left out of an earlier answer, once', async () => {
    const { cookie } = await signUp();
    await setShared('ta-key-9', { provider: T });
    let page = [post(4), post(2)]; // a sample: 3 is missing
    stubT(() => json({ tweets: page }));
    const id = ((await (await addX(cookie, { provider: T, handles: 'alice', useShared: true })).json()) as any).added[0].id;
    expect((await refresh(cookie, id)).added).toBe(2);
    page = [post(5), post(4), post(3), post(2)];
    expect((await refresh(cookie, id)).added).toBe(2);
    expect((await refresh(cookie, id)).added).toBe(0);
  });

  it('reads new posts only, through the shared key, and counts every answer, empty ones too', async () => {
    const { cookie } = await signUp();
    await setShared('ta-key-1', { provider: T });
    let page = [post(2), post(1, { is_retweet: true })];
    const seen = stubT(() => json({ tweets: page }));
    const r: any = await (await addX(cookie, { provider: T, handles: 'alice', useShared: true })).json();
    const id = r.added[0].id;
    expect(r.added[0].api).toBe(T);
    const ws = await wsOf(id);
    expect(await refresh(cookie, id)).toMatchObject({ ok: true, added: 1 });
    expect(seen.at(-1)!.url.href).toBe('https://api.twitterapis.com/twitter/user/tweets?user_id=111');
    expect(seen.at(-1)!.auth).toBe('Bearer ta-key-1');
    page = [post(3), post(2)];
    expect(await refresh(cookie, id)).toMatchObject({ ok: true, added: 1 });
    page = [];
    await refresh(cookie, id);
    expect(await used(ws)).toBe(4); // lookup + three checks
    stubT(() => json({ error: 'upstream_unavailable' }, 503)); // not billed
    expect((await refresh(cookie, id)).error).toMatch(/TwitterAPIs is having trouble/);
    expect(await used(ws)).toBe(4);
    stubT(() => json({ error: 'not_found' }, 404)); // the docs don't say: counted
    await refresh(cookie, id);
    expect(await used(ws)).toBe(5);
  });

  it('stops at its own daily cap, apart from the X API one', async () => {
    const { cookie } = await signUp();
    await setShared('x-tok', { wsDailyCap: 0 });
    await setShared('ta-key-2', { provider: T, wsDailyCap: 2 });
    const seen = stubT();
    const id = ((await (await addX(cookie, { provider: T, handles: 'alice', useShared: true })).json()) as any).added[0].id;
    expect((await refresh(cookie, id)).ok).toBe(true);
    expect((await refresh(cookie, id)).error).toMatch(/today's 2 X reads/);
    expect(seen).toHaveLength(2);
  });

  it('asks by username when user_id alone is refused', async () => {
    const { cookie } = await signUp();
    const seen = stubT((u) => (u.searchParams.has('user_id') ? json({ error: 'bad_request' }, 400) : json({ tweets: [post(5)] })));
    const id = ((await (await addX(cookie, { provider: T, handles: 'alice', apiKey: 'own-key-1' })).json()) as any).added[0].id;
    expect(await refresh(cookie, id)).toMatchObject({ ok: true, added: 1 });
    expect(seen.at(-1)!.url.searchParams.get('username')).toBe('alice');
  });

  it('will not read one account through both providers', async () => {
    const { cookie } = await signUp();
    stubT();
    expect((await addX(cookie, { handles: 'alice', apiKey: 'x-token-1' })).status).toBe(201);
    expect((await addX(cookie, { provider: T, handles: 'alice', apiKey: 'ta-key-3' })).status).toBe(409);
  });

  it('spreads the daily cap over the day, and the cron waits that long', async () => {
    const { readerGaps } = await import('../src/data/xread');
    const gap = async (id: string) => (await readerGaps(env)).find((g) => g.id === id)!.shared;
    const { runScheduled } = await import('../src/data/queue');
    await env.DB.prepare("UPDATE workspace_source SET enabled = 0 WHERE source_id IN (SELECT id FROM source WHERE kind = 'api')").run(); // other tests' accounts
    const { cookie } = await signUp();
    await setShared('ta-key-4', { provider: T, wsDailyCap: 1000, dailyCap: 1000 });
    stubT();
    const r: any = await (await addX(cookie, { provider: T, handles: 'aa bb cc dd ee', useShared: true })).json();
    expect(r.added).toHaveLength(5);
    const H = 3_600_000;
    expect(await gap(T)).toBe(0.75 * H); // never more often than every 45 minutes on average
    await setShared('ta-key-4', { provider: T, wsDailyCap: 40, dailyCap: 40 });
    expect(await gap(T)).toBe(3 * H);
    await setShared('ta-key-4', { provider: T, wsDailyCap: 20, dailyCap: 40 });
    expect(await gap(T)).toBe(6 * H);
    await setShared('ta-key-4', { provider: T, wsDailyCap: 40, dailyCap: 40 });
    const age = (h: number) => env.DB.prepare("UPDATE source SET last_fetched_at = ? WHERE api = 'twitterapis'").bind(Date.now() - h * H).run();
    const reads = async () => { const seen = stubT(); for (let i = 0; i < 8; i++) await runScheduled(env); return seen.filter((s) => s.url.pathname === '/twitter/user/tweets').length; };
    await setShared('sd-key', { provider: 'socialdata', wsDailyCap: 1, dailyCap: 1 }); // another reader's cap changes nothing here
    expect(await gap(T)).toBe(3 * H);
    await age(1.9); // each wait is random, 2 to 4 hours here
    expect(await reads()).toBe(0);
    await age(4.1);
    expect(await reads()).toBe(5);
  });

  it('waits a random 30 to 60 minutes when the cap has room', async () => {
    const { runScheduled } = await import('../src/data/queue');
    await env.DB.prepare("UPDATE workspace_source SET enabled = 0 WHERE source_id IN (SELECT id FROM source WHERE kind = 'api')").run();
    const { cookie } = await signUp();
    await setShared('ta-key-5', { provider: T, wsDailyCap: 160, dailyCap: 160 });
    stubT();
    const wsId = ((await (await addX(cookie, { provider: T, handles: 'solo', useShared: true })).json()) as any).added[0].id;
    const sid = (await env.DB.prepare('SELECT source_id AS s FROM workspace_source WHERE id = ?').bind(wsId).first<{ s: string }>())!.s;
    // The last check's milliseconds pick the wait: 0 = 30 minutes, 500 = 45, 999 = 60.
    const checked = async (min: number, ms: number) => {
      const at = Math.floor((Date.now() - min * 60_000) / 1000) * 1000 + ms;
      await env.DB.prepare('UPDATE source SET last_fetched_at = ?, fail_count = 0 WHERE id = ?').bind(at, sid).run();
      const seen = stubT();
      await runScheduled(env);
      return seen.some((s) => s.url.pathname === '/twitter/user/tweets');
    };
    expect(await checked(29, 0)).toBe(false);
    expect(await checked(31, 0)).toBe(true);
    expect(await checked(43, 500)).toBe(false);
    expect(await checked(47, 500)).toBe(true);
    expect(await checked(58, 999)).toBe(false);
    expect(await checked(61, 999)).toBe(true);
  });

  it('feeds new accounts to the chosen automation, and pauses one whose last source is removed', async () => {
    const { cookie } = await signUp();
    stubT();
    const ws = (await env.DB.prepare('SELECT id FROM workspace ORDER BY created_at DESC, rowid DESC LIMIT 1').first<{ id: string }>())!.id;
    const first = ((await (await addX(cookie, { provider: T, handles: 'one', apiKey: 'ta-key-6' })).json()) as any).added[0].id;
    const mk = (id: string, ids: string[]) => env.DB.prepare(
      "INSERT INTO rule (id, workspace_id, name, source_ids_json, prompt_id, channel_ids_json, mode, last_scan_at, created_at, updated_at) VALUES (?, ?, 'R', ?, 'news-summary', '[]', 'auto', 0, 0, 0)",
    ).bind(id, ws, JSON.stringify(ids)).run();
    await mk('ru_pick', [first]);
    await mk('ru_all', []);
    const rule = async (id: string) => (await env.DB.prepare('SELECT source_ids_json AS ids, enabled, paused_reason AS why FROM rule WHERE id = ?').bind(id).first<any>())!;
    expect((await addX(cookie, { provider: T, handles: 'two', ruleId: 'ru_nope' })).status).toBe(400);
    const second = ((await (await addX(cookie, { provider: T, handles: 'two', ruleId: 'ru_pick' })).json()) as any).added[0].id;
    expect(JSON.parse((await rule('ru_pick')).ids)).toEqual([first, second]);
    await addX(cookie, { provider: T, handles: 'three', ruleId: 'ru_all' });
    expect((await rule('ru_all')).ids).toBe('[]'); // still every source
    await call(`/api/sources/${first}`, { method: 'DELETE', cookie });
    expect(await rule('ru_pick')).toMatchObject({ ids: JSON.stringify([second]), enabled: 1 });
    await call(`/api/sources/${second}`, { method: 'DELETE', cookie });
    expect(await rule('ru_pick')).toMatchObject({ enabled: 0, why: expect.stringMatching(/sources were removed/) });
    expect(await rule('ru_all')).toMatchObject({ enabled: 1 });
  });

  it('sends a POST reader its body, and retries SocialData by account id on a refused search', async () => {
    const { cookie } = await signUp();
    const seen: { url: string; method: string; body: string | null }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, method: init?.method ?? 'GET', body: (init?.body as string) ?? null });
      if (url.endsWith('/twitter/users')) return json({ code: 200, data: [{ id: '7001', screen_name: 'twex', name: 'T' }] });
      if (url.endsWith('/advanced_search/page')) return json({ code: 200, data: [{ tweet_id: '1866000000000000001', text: 'From Twex' }] });
      if (url.endsWith('/twitter/user/soc')) return json({ id_str: '7002', screen_name: 'soc', name: 'S' });
      if (url.includes('/twitter/search')) return json({ status: 'error' }, 422);
      if (url.endsWith('/twitter/user/7002/tweets')) return json({ tweets: [{ id_str: '1866000000000000002', full_text: 'From Social' }] });
      return new Response('nope', { status: 404 });
    }));
    const add = async (provider: string, handles: string) => ((await (await addX(cookie, { provider, handles, apiKey: `${provider}-key` })).json()) as any).added[0].id;
    expect(await refresh(cookie, await add('twexapi', 'twex'))).toMatchObject({ ok: true, added: 1 });
    expect(seen.at(-1)).toMatchObject({ method: 'POST', body: JSON.stringify({ searchTerms: ['from:twex'], sortBy: 'Latest' }) });
    expect(await refresh(cookie, await add('socialdata', 'soc'))).toMatchObject({ ok: true, added: 1 });
    expect(seen.at(-1)).toMatchObject({ method: 'GET' });
  });

  it('does not add a stranger when an all-digits handle is read as an account id', async () => {
    const { cookie } = await signUp();
    vi.stubGlobal('fetch', vi.fn(async () => json({ id_str: '12345', screen_name: 'stranger', name: 'S' })));
    const res = await addX(cookie, { provider: 'socialdata', handles: '12345', apiKey: 'sd-key-1' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/No X account found/);
  });

  it('tries a failed check again within the hour, and at once when the admin saves a working key', async () => {
    const { runScheduled } = await import('../src/data/queue');
    const { wakeSharedXSources } = await import('../src/data/xread');
    await env.DB.prepare("UPDATE workspace_source SET enabled = 0 WHERE source_id IN (SELECT id FROM source WHERE kind = 'api')").run();
    const { cookie } = await signUp();
    await setShared('gx-key', { provider: 'getxapi', wsDailyCap: 2, dailyCap: 2 }); // one account: every 12 hours
    let calls = 0;
    const down = (status: number) => vi.stubGlobal('fetch', vi.fn(async (u: any) => (String(u).includes('/user/info') ? json({ data: { id: '8001', userName: 'gx', name: 'G' } }) : (calls++, json({ tweets: [] }, status)))));
    down(503);
    const id = ((await (await addX(cookie, { provider: 'getxapi', handles: 'gx', useShared: true })).json()) as any).added[0].id;
    const ticks = async () => { for (let i = 0; i < 4; i++) await runScheduled(env); };
    const age = (h: number) => env.DB.prepare("UPDATE source SET last_fetched_at = ? WHERE api = 'getxapi'").bind(Date.now() - h * 3_600_000).run();
    await ticks();
    expect(calls).toBe(1);
    down(200);
    await age(1.1); // far less than 12 hours
    await ticks();
    expect(calls).toBe(2);
    await age(1.1); // it worked: back to the slow pace
    await ticks();
    expect(calls).toBe(2);
    await setShared('gx-key', { provider: 'getxapi', enabled: false });
    expect((await refresh(cookie, id)).error).toMatch(/off/);
    await setShared('gx-key-2', { provider: 'getxapi' });
    await wakeSharedXSources(env, 'getxapi');
    await ticks();
    expect(calls).toBe(3);
  });
});
