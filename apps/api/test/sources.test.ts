import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { signIngest } from '@autopilot/core';
import app from '../src/index';
import { call, signUp, ORIGIN } from './helpers';

afterEach(() => vi.unstubAllGlobals());

const RSS = (items: { t: string; l: string; d?: string }[]) =>
  `<rss version="2.0"><channel><title>Feed</title>${items.map((i) => `<item><title>${i.t}</title><link>${i.l}</link><description>${i.d ?? ''}</description></item>`).join('')}</channel></rss>`;
const resp = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'application/rss+xml' }, ...init });

async function signed(method: 'GET' | 'POST', path: string, body = '', opts: { ts?: number; secret?: string; sig?: string } = {}) {
  const ts = opts.ts ?? Date.now();
  const sig = opts.sig ?? (await signIngest(opts.secret ?? env.INGEST_SECRET!, ts, method, path, body));
  // No origin, no cookie: the fetcher is not a browser.
  return app.request(`${ORIGIN}${path}`, { method, body: method === 'POST' ? body : undefined, headers: { 'content-type': 'application/json', 'x-ingest-timestamp': String(ts), 'x-ingest-signature': sig } }, env);
}

async function connect(cookie: string, body: Record<string, unknown>) {
  return call('/api/sources/connect', { method: 'POST', cookie, body: JSON.stringify(body) });
}

async function sourceIdOf(wsSourceId: string) {
  const r: any = await env.DB.prepare('SELECT source_id FROM workspace_source WHERE id = ?').bind(wsSourceId).first();
  return r.source_id as string;
}

async function ingest(sourceId: string, items: { title: string; url: string; summary?: string; guid?: string }[]) {
  const body = JSON.stringify({ results: [{ sourceId, ok: true, items: items.map((i) => ({ guid: i.guid ?? i.url, summary: '', ...i })) }] });
  return signed('POST', '/api/ingest', body);
}

describe('catalogue', () => {
  it('lists, searches and marks connected', async () => {
    const { cookie } = await signUp();
    const all: any = await (await call('/api/catalog', { cookie })).json();
    expect(all.sources.length).toBeGreaterThan(150);
    expect(all.topics).toContain('tech');
    const verge: any = await (await call('/api/catalog?q=verge', { cookie })).json();
    expect(verge.sources.map((s: any) => s.id)).toContain('verge');
    expect((await connect(cookie, { catalogId: 'verge' })).status).toBe(201);
    const after: any = await (await call('/api/catalog?q=verge', { cookie })).json();
    expect(after.sources.find((s: any) => s.id === 'verge').connected).toBe(true);
  });
});

describe('connect', () => {
  it('connects once, validates template params, needs a key for keyed APIs', async () => {
    const { cookie } = await signUp();
    expect((await connect(cookie, { catalogId: 'verge', include: 'ai, apple', exclude: ['rumor'] })).status).toBe(201);
    expect((await connect(cookie, { catalogId: 'verge' })).status).toBe(409);
    expect((await connect(cookie, { catalogId: 'nope' })).status).toBe(400);
    expect((await connect(cookie, { catalogId: 'reddit', params: { subreddit: '../../x' } })).status).toBe(400);
    expect((await connect(cookie, { catalogId: 'reddit', params: { subreddit: 'technology' } })).status).toBe(201);
    expect((await connect(cookie, { catalogId: 'guardian-api', params: { query: 'climate' } })).status).toBe(400);
    const list: any = await (await call('/api/sources', { cookie })).json();
    expect(list.sources).toHaveLength(2);
    const v = list.sources.find((s: any) => s.catalogId === 'verge');
    expect(v.include).toEqual(['ai', 'apple']);
    expect(v.exclude).toEqual(['rumor']);
  });

  it('stores keyed-API keys encrypted and shows them masked', async () => {
    const { cookie } = await signUp();
    const key = ['gdn', 'KEYKEYKEY987654321'].join('-');
    const res = await connect(cookie, { catalogId: 'guardian-api', params: { query: 'climate' }, apiKey: key });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain('KEYKEYKEY98');
    const s = JSON.parse(text);
    expect(s.masked).toMatch(/4321$/);
    const row: any = await env.DB.prepare('SELECT secret_ciphertext, url FROM source WHERE id = ?').bind(await sourceIdOf(s.id)).first();
    expect(row.secret_ciphertext).not.toContain('KEYKEYKEY98');
    expect(row.url).not.toContain('KEYKEYKEY98');
    expect(await (await call('/api/sources', { cookie })).text()).not.toContain('KEYKEYKEY98');
  });

  it('adds a custom URL but refuses private or non-http URLs', async () => {
    const { cookie } = await signUp();
    const add = (url: string) => call('/api/sources/custom', { method: 'POST', cookie, body: JSON.stringify({ url, kind: 'rss', label: 'Mine' }) });
    expect((await add('http://10.0.0.5/feed')).status).toBe(400);
    expect((await add('http://localhost/feed')).status).toBe(400);
    expect((await add('javascript:alert(1)')).status).toBe(400);
    expect((await add('https://blog.example.org/feed.xml')).status).toBe(201);
  });
});

describe('isolation', () => {
  it("hides another workspace's sources and items (404)", async () => {
    const a = await signUp();
    const b = await signUp();
    const s: any = await (await connect(a.cookie, { catalogId: 'ars' })).json();
    await ingest(await sourceIdOf(s.id), [{ title: 'Secret A item', url: 'https://ars.example/1' }]);
    const inboxA: any = await (await call('/api/inbox', { cookie: a.cookie })).json();
    const itemId = inboxA.items[0].id;
    expect((await call(`/api/sources/${s.id}`, { method: 'PATCH', cookie: b.cookie, body: JSON.stringify({ label: 'x' }) })).status).toBe(404);
    expect((await call(`/api/sources/${s.id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
    expect((await call(`/api/sources/${s.id}/refresh`, { method: 'POST', cookie: b.cookie })).status).toBe(404);
    expect((await call(`/api/inbox/${itemId}/state`, { method: 'PUT', cookie: b.cookie, body: JSON.stringify({ state: 'saved' }) })).status).toBe(404);
    const inboxB: any = await (await call('/api/inbox', { cookie: b.cookie })).json();
    expect(inboxB.items).toHaveLength(0);
  });
});

describe('discover', () => {
  it('finds a feed from a page and previews items', async () => {
    const { cookie } = await signUp();
    vi.stubGlobal('fetch', vi.fn(async (u: string | URL | Request) => {
      const url = String(u instanceof Request ? u.url : u);
      if (url === 'https://site.example/') return resp('<html><head><link rel="alternate" type="application/rss+xml" href="/rss"></head></html>', { headers: { 'content-type': 'text/html' } });
      if (url === 'https://site.example/rss') return resp(RSS([{ t: 'Hello', l: 'https://site.example/hello' }]));
      return new Response('nope', { status: 404 });
    }));
    const res = await call('/api/sources/discover', { method: 'POST', cookie, body: JSON.stringify({ url: 'https://site.example/' }) });
    expect(res.status).toBe(200);
    const d: any = await res.json();
    expect(d).toMatchObject({ kind: 'rss', url: 'https://site.example/rss' });
    expect(d.items[0].title).toBe('Hello');
  });

  it('refuses a redirect to a private address', async () => {
    const { cookie } = await signUp();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } })));
    const res = await call('/api/sources/discover', { method: 'POST', cookie, body: JSON.stringify({ url: 'https://evil.example/' }) });
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toMatch(/private/i);
  });
});

describe('ingest', () => {
  it('rejects missing, wrong, stale and replayed-for-other-path signatures', async () => {
    const body = JSON.stringify({ results: [] });
    expect((await app.request(`${ORIGIN}/api/ingest`, { method: 'POST', body, headers: { 'content-type': 'application/json' } }, env)).status).toBe(401);
    expect((await signed('POST', '/api/ingest', body, { secret: 'wrong-secret' })).status).toBe(401);
    expect((await signed('POST', '/api/ingest', body, { ts: Date.now() - 10 * 60_000 })).status).toBe(401);
    const sig = await signIngest(env.INGEST_SECRET!, Date.now(), 'GET', '/api/ingest/due', '');
    expect((await signed('POST', '/api/ingest', body, { sig })).status).toBe(401);
    expect((await signed('POST', '/api/ingest', body)).status).toBe(200);
  });

  it('lists due public sources only, stores plain text, dedupes', async () => {
    const { cookie } = await signUp();
    const pub: any = await (await connect(cookie, { catalogId: 'wired' })).json();
    const priv: any = await (await connect(cookie, { catalogId: 'newsapi', params: { query: 'xyz' }, apiKey: ['na', 'abcdefgh12345678'].join('_') })).json();
    const due: any = await (await signed('GET', '/api/ingest/due')).json();
    const ids = due.sources.map((s: any) => s.id);
    expect(ids).toContain(await sourceIdOf(pub.id));
    expect(ids).not.toContain(await sourceIdOf(priv.id));
    expect(JSON.stringify(due)).not.toContain('abcdefgh');

    const sid = await sourceIdOf(pub.id);
    const r1: any = await (await ingest(sid, [{ title: '<script>alert(1)</script><b>Big</b> news', url: 'https://wired.example/1', summary: '<img src=x onerror=alert(1)>Body' }])).json();
    expect(r1.added).toBe(1);
    const r2: any = await (await ingest(sid, [{ title: 'Big news', url: 'https://wired.example/1' }])).json();
    expect(r2.added).toBe(0);
    const inbox: any = await (await call('/api/inbox', { cookie })).json();
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0].title).toBe('Big news');
    expect(inbox.items[0].summary).toBe('Body');

    // Items for a private (keyed) source can't be pushed by the fetcher.
    const r3: any = await (await ingest(await sourceIdOf(priv.id), [{ title: 'Injected', url: 'https://x.example/1' }])).json();
    expect(r3.added).toBe(0);
  });
});

describe('inbox', () => {
  it('filters by keywords, search, dismiss and saved', async () => {
    const { cookie } = await signUp();
    const s: any = await (await connect(cookie, { catalogId: 'engadget', include: ['phone', 'laptop'], exclude: ['rumor'] })).json();
    await ingest(await sourceIdOf(s.id), [
      { title: 'New phone launched', url: 'https://e.example/1' },
      { title: 'Laptop rumor roundup', url: 'https://e.example/2' },
      { title: 'Car review', url: 'https://e.example/3' },
      { title: 'Cheap laptop deals', url: 'https://e.example/4' },
    ]);
    const list = async (qs = '') => ((await (await call(`/api/inbox${qs}`, { cookie })).json()) as any).items as any[];
    expect((await list()).map((i) => i.title).sort()).toEqual(['Cheap laptop deals', 'New phone launched']);
    expect((await list('?q=deals')).map((i) => i.title)).toEqual(['Cheap laptop deals']);
    const phone = (await list()).find((i) => i.title === 'New phone launched');
    const deal = (await list()).find((i) => i.title === 'Cheap laptop deals');
    expect((await call(`/api/inbox/${phone.id}/state`, { method: 'PUT', cookie, body: JSON.stringify({ state: 'dismissed' }) })).status).toBe(200);
    expect((await call(`/api/inbox/${deal.id}/state`, { method: 'PUT', cookie, body: JSON.stringify({ state: 'saved' }) })).status).toBe(200);
    expect((await call(`/api/inbox/${deal.id}/state`, { method: 'PUT', cookie, body: JSON.stringify({ state: 'bogus' }) })).status).toBe(400);
    expect((await list()).map((i) => i.title)).toEqual(['Cheap laptop deals']);
    const saved = await list('?view=saved');
    expect(saved.map((i) => i.title)).toEqual(['Cheap laptop deals']);
    expect(saved[0].state).toBe('saved');

    // Changing keywords applies immediately.
    await call(`/api/sources/${s.id}`, { method: 'PATCH', cookie, body: JSON.stringify({ include: [], exclude: [] }) });
    expect(await list()).toHaveLength(3);
  });
});

describe('refresh', () => {
  it('fetches now, then rate limits', async () => {
    const { cookie } = await signUp();
    const s: any = await (await connect(cookie, { catalogId: 'polygon' })).json();
    vi.stubGlobal('fetch', vi.fn(async () => resp(RSS([{ t: 'Fresh', l: 'https://p.example/1' }]))));
    const r: any = await (await call(`/api/sources/${s.id}/refresh`, { method: 'POST', cookie })).json();
    expect(r).toMatchObject({ ok: true, added: 1 });
    const list: any = await (await call('/api/sources', { cookie })).json();
    expect(list.sources[0].health.ok).toBe(true);
    let last = 200;
    for (let i = 0; i < 6; i++) last = (await call(`/api/sources/${s.id}/refresh`, { method: 'POST', cookie })).status;
    expect(last).toBe(429);
  });

  it('sends the key to the API but never echoes it in errors', async () => {
    const { cookie } = await signUp();
    const key = ['na', 'SECRETKEY12345678'].join('_');
    const s: any = await (await connect(cookie, { catalogId: 'newsapi', params: { query: 'mars' }, apiKey: key })).json();
    const seen: Headers[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ status: 'error', message: `Your API key ${key} is invalid` }), { status: 401 });
    }));
    const res = await call(`/api/sources/${s.id}/refresh`, { method: 'POST', cookie });
    const text = await res.text();
    expect(seen[0]!.get('x-api-key')).toBe(key);
    expect(text).not.toContain('SECRETKEY');
    expect(JSON.parse(text).ok).toBe(false);
    expect(await (await call('/api/sources', { cookie })).text()).not.toContain('SECRETKEY');
  });
});

describe('delete', () => {
  it('removes the connection and a private source with its key', async () => {
    const { cookie } = await signUp();
    const s: any = await (await connect(cookie, { catalogId: 'gnews', params: { query: 'xyz' }, apiKey: ['gn', 'abcdefgh12345678'].join('_') })).json();
    const sid = await sourceIdOf(s.id);
    expect((await call(`/api/sources/${s.id}`, { method: 'DELETE', cookie })).status).toBe(204);
    expect(await env.DB.prepare('SELECT id FROM source WHERE id = ?').bind(sid).first()).toBeNull();
    const list: any = await (await call('/api/sources', { cookie })).json();
    expect(list.sources).toHaveLength(0);
  });
});
