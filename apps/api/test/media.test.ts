import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { call, signUp, ORIGIN } from './helpers';
import app from '../src/index';

afterEach(() => vi.unstubAllGlobals());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const png64 = btoa(String.fromCharCode(...PNG));
const OPENAI_KEY = ['sk', 'proj', 'IMAGETEST0123456789abcdef'].join('-');
const post = (cookie: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie, body: JSON.stringify(body) });

function upload(cookie: string, bytes: Uint8Array, kind = 'upload', type = 'image/png') {
  return call(`/api/media/upload?kind=${kind}`, { method: 'POST', cookie, headers: { 'content-type': type }, body: bytes });
}

describe('stock search', () => {
  it('lists providers without exposing app keys', async () => {
    const u = await signUp();
    const r: any = await (await call('/api/images/providers', { cookie: u.cookie })).json();
    const ids = r.stock.map((p: any) => p.id);
    expect(ids).toContain('openverse');
    expect(ids).toContain('wikimedia');
    expect(ids).not.toContain('pexels'); // no app key in tests
    expect(r.ai).toBe(false);
    expect(r.prompts.length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(r)).not.toMatch(/key=/i);
  });

  it('normalises provider results and refuses unknown or keyless providers', async () => {
    const u = await signUp();
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ results: [{ id: 'a', title: 'Fox', url: 'https://live.staticflickr.com/a.jpg', thumbnail: 'https://api.openverse.org/t/a', license: 'by', license_version: '4.0', creator: 'Jo' }] }), { status: 200 });
    }));
    const res = await call('/api/images/stock?provider=openverse&q=red%20fox', { cookie: u.cookie });
    expect(res.status).toBe(200);
    const j: any = await res.json();
    expect(j.images[0]).toMatchObject({ id: 'a', license: 'CC BY 4.0', creator: 'Jo' });
    expect(urls[0]).toContain('api.openverse.org');
    expect((await call('/api/images/stock?provider=pexels&q=fox', { cookie: u.cookie })).status).toBe(400);
    expect((await call('/api/images/stock?provider=evil&q=fox', { cookie: u.cookie })).status).toBe(400);
    expect((await call('/api/images/stock?provider=openverse&q=', { cookie: u.cookie })).status).toBe(400);
  });

  it('reports provider failure without details', async () => {
    const u = await signUp();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream secret text', { status: 500 })));
    const res = await call('/api/images/stock?provider=wikimedia&q=fox', { cookie: u.cookie });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret');
  });
});

describe('media library', () => {
  it('saves a stock pick by reference and refuses foreign hosts', async () => {
    const u = await signUp();
    const image = { provider: 'wikimedia', id: '9', title: 'Fox', thumb: 'https://upload.wikimedia.org/t.jpg', full: 'https://upload.wikimedia.org/f.jpg', license: 'CC BY-SA 4.0', creator: 'Ann', attributionRequired: true };
    const res = await post(u.cookie, '/api/media/stock', { image });
    expect(res.status).toBe(201);
    const m: any = await res.json();
    expect(m).toMatchObject({ kind: 'stock', url: image.full, attribution: expect.stringContaining('Ann') });
    expect((await post(u.cookie, '/api/media/stock', { image: { ...image, full: 'https://evil.example/x.jpg' } })).status).toBe(400);
    expect((await post(u.cookie, '/api/media/stock', { image: { ...image, full: 'http://169.254.169.254/latest' } })).status).toBe(400);
  });

  it('stores uploads after sniffing and serves them safely to the owner only', async () => {
    const a = await signUp();
    const b = await signUp();
    const res = await upload(a.cookie, PNG);
    expect(res.status).toBe(201);
    const m: any = await res.json();
    expect(m).toMatchObject({ kind: 'upload', mime: 'image/png', size: PNG.length });
    const file = await call(`/api/media/${m.id}/file`, { cookie: a.cookie });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/png');
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);
    expect((await call(`/api/media/${m.id}/file`, { cookie: b.cookie })).status).toBe(404);
    const list: any = await (await call('/api/media', { cookie: a.cookie })).json();
    expect(list.media.map((x: any) => x.id)).toContain(m.id);
    expect((await call(`/api/media/${m.id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
    expect((await call(`/api/media/${m.id}`, { method: 'DELETE', cookie: a.cookie })).status).toBe(204);
    expect((await call(`/api/media/${m.id}/file`, { cookie: a.cookie })).status).toBe(404);
  });

  it('refuses svg, html and oversize uploads', async () => {
    const u = await signUp();
    expect((await upload(u.cookie, new TextEncoder().encode('<svg onload="x()"></svg>'), 'upload', 'image/svg+xml')).status).toBe(400);
    expect((await upload(u.cookie, new TextEncoder().encode('<html>'), 'upload', 'image/png')).status).toBe(400);
    const big = new Uint8Array(1_600_000); big.set(PNG);
    expect((await upload(u.cookie, big)).status).toBe(413);
    expect((await upload(u.cookie, PNG, 'weird')).status).toBe(400);
  });

  it('refuses uploads without the app origin', async () => {
    const u = await signUp();
    const res = await app.request(`${ORIGIN}/api/media/upload?kind=upload`, { method: 'POST', body: PNG, headers: { cookie: u.cookie, 'content-type': 'image/png', origin: 'https://evil.example' } }, env);
    expect(res.status).toBe(403);
  });

  it('enforces the per-workspace file cap', async () => {
    const u = await signUp();
    const ws: any = await (await call('/api/me', { cookie: u.cookie })).json();
    const t = Date.now();
    const stmts = Array.from({ length: 40 }, (_, i) => env.DB.prepare(
      "INSERT INTO media (id, workspace_id, kind, mime, size, created_at) VALUES (?, ?, 'upload', 'image/png', 10, ?)",
    ).bind(`md_cap${t}${i}`, ws.workspace.id, t));
    await env.DB.batch(stmts);
    expect((await upload(u.cookie, PNG)).status).toBe(400);
  });

  it('attaches media to a draft and refuses media from another workspace', async () => {
    const a = await signUp();
    const b = await signUp();
    const mine: any = await (await upload(a.cookie, PNG)).json();
    const theirs: any = await (await upload(b.cookie, PNG)).json();
    const d: any = await (await post(a.cookie, '/api/drafts', {})).json();
    const ok = await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie: a.cookie, body: JSON.stringify({ revision: d.revision, media: [mine.id] }) });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).media).toEqual([mine.id]);
    const bad = await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie: a.cookie, body: JSON.stringify({ revision: d.revision + 1, media: [theirs.id] }) });
    expect(bad.status).toBe(400);
  });
});

describe('AI images', () => {
  async function imageChain(cookie: string) {
    const k: any = await (await post(cookie, '/api/keys', { provider: 'openai', apiKey: OPENAI_KEY })).json();
    await call('/api/model-settings/image', { method: 'PUT', cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'gpt-image-1' }] }) });
  }

  it('refuses keys that cannot make images for the image step', async () => {
    const u = await signUp();
    const k: any = await (await post(u.cookie, '/api/keys', { provider: 'groq', apiKey: ['gsk', 'TESTKEY0123456789'].join('_') })).json();
    const res = await call('/api/model-settings/image', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'x' }] }) });
    expect(res.status).toBe(400);
  });

  it('needs an image model', async () => {
    const u = await signUp();
    const res = await post(u.cookie, '/api/media/generate', { subject: 'a fox', promptId: 'editorial-photo', aspect: 'square' });
    expect(res.status).toBe(400);
  });

  it('generates with the library prompt, stores the result, never leaks the key', async () => {
    const u = await signUp();
    await imageChain(u.cookie);
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ data: [{ b64_json: png64 }] }), { status: 200 });
    }));
    const res = await post(u.cookie, '/api/media/generate', { subject: 'a red fox', promptId: 'editorial-photo', aspect: 'landscape' });
    expect(res.status).toBe(201);
    const m: any = await res.json();
    expect(m).toMatchObject({ kind: 'ai', mime: 'image/png' });
    expect(bodies[0].prompt).toContain('a red fox');
    expect(bodies[0].prompt).toMatch(/Avoid:/);
    expect(JSON.stringify(m)).not.toContain(OPENAI_KEY);
    expect((await post(u.cookie, '/api/media/generate', { subject: 'x', promptId: 'nope', aspect: 'square' })).status).toBe(400);
  });

  it('redacts provider errors', async () => {
    const u = await signUp();
    await imageChain(u.cookie);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: `invalid key ${OPENAI_KEY}` } }), { status: 401 })));
    const res = await post(u.cookie, '/api/media/generate', { subject: 'a fox', promptId: 'editorial-photo', aspect: 'square' });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(OPENAI_KEY);
  });
});
