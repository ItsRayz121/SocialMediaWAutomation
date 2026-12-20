import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { call, signUp } from './helpers';

const KEY = ['sk', 'live', 'Zx9Qw8Er7Ty6Ui5Op4'].join('-'); // fake
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

async function addKey(cookie: string, body: Record<string, unknown> = {}) {
  return call('/api/keys', { method: 'POST', cookie, body: JSON.stringify({ provider: 'groq', label: 'Main', apiKey: KEY, ...body }) });
}

describe('key vault', () => {
  it('stores encrypted, returns masked only', async () => {
    const { cookie } = await signUp();
    const res = await addKey(cookie, { apiKey: `  ${KEY}\n` });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain('Zx9Qw8Er');
    const key = JSON.parse(text);
    expect(key.masked).toBe('sk-…5Op4');
    const row: any = await env.DB.prepare('SELECT ciphertext FROM ai_key WHERE id = ?').bind(key.id).first();
    expect(row.ciphertext).not.toContain('Zx9Qw8Er');
    const list = await (await call('/api/keys', { cookie })).text();
    expect(list).not.toContain('Zx9Qw8Er');
    expect(JSON.parse(list).keys).toHaveLength(1);
  });

  it('rejects empty, unknown provider, private base URL, missing account id', async () => {
    const { cookie } = await signUp();
    expect((await addKey(cookie, { apiKey: '   ' })).status).toBe(400);
    expect((await addKey(cookie, { provider: 'nope' })).status).toBe(400);
    expect((await addKey(cookie, { provider: 'custom', baseUrl: 'https://10.0.0.1/v1' })).status).toBe(400);
    expect((await addKey(cookie, { provider: 'custom' })).status).toBe(400);
    expect((await addKey(cookie, { provider: 'cloudflare' })).status).toBe(400);
    expect((await addKey(cookie, { label: 'x'.repeat(81) })).status).toBe(400);
  });

  it("hides another workspace's key (404)", async () => {
    const a = await signUp();
    const b = await signUp();
    const { id } = await (await addKey(a.cookie)).json() as any;
    expect((await call(`/api/keys/${id}`, { method: 'PATCH', cookie: b.cookie, body: JSON.stringify({ label: 'x' }) })).status).toBe(404);
    expect((await call(`/api/keys/${id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
    expect((await call(`/api/keys/${id}/test`, { method: 'POST', cookie: b.cookie })).status).toBe(404);
    expect((await call(`/api/keys/${id}/models`, { cookie: b.cookie })).status).toBe(404);
    const listB: any = await (await call('/api/keys', { cookie: b.cookie })).json();
    expect(listB.keys).toHaveLength(0);
  });

  it('renames and rotates', async () => {
    const { cookie } = await signUp();
    const { id } = await (await addKey(cookie)).json() as any;
    const newKey = ['gsk', 'NEWNEWNEW12345678'].join('_');
    const res = await call(`/api/keys/${id}`, { method: 'PATCH', cookie, body: JSON.stringify({ label: 'Backup', apiKey: newKey }) });
    expect(res.status).toBe(200);
    const k: any = await res.json();
    expect(k.label).toBe('Backup');
    expect(k.masked).toBe('gsk…5678');
  });

  it('deletes and writes an audit entry', async () => {
    const { cookie } = await signUp();
    const { id } = await (await addKey(cookie)).json() as any;
    expect((await call(`/api/keys/${id}`, { method: 'DELETE', cookie })).status).toBe(204);
    expect(await env.DB.prepare('SELECT 1 FROM ai_key WHERE id = ?').bind(id).first()).toBeNull();
    const audit = await env.DB.prepare("SELECT action FROM audit_log WHERE target = ?").bind(id).all();
    expect(audit.results.map((r: any) => r.action)).toEqual(['key.create', 'key.delete']);
  });

  it('tests a key: success lists model count, failure is redacted', async () => {
    const { cookie } = await signUp();
    const { id } = await (await addKey(cookie)).json() as any;
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: [{ id: 'm1' }, { id: 'm2' }] })));
    const ok: any = await (await call(`/api/keys/${id}/test`, { method: 'POST', cookie })).json();
    expect(ok).toEqual({ ok: true, models: 2 });
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { message: `Invalid API Key ${KEY}` } }, 401)));
    const res = await call(`/api/keys/${id}/test`, { method: 'POST', cookie });
    const text = await res.text();
    expect(JSON.parse(text).ok).toBe(false);
    expect(text).not.toContain('Zx9Qw8Er');
  });

  it('rate limits key tests to 10 per minute per workspace', async () => {
    const { cookie } = await signUp();
    const { id } = await (await addKey(cookie)).json() as any;
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: [] })));
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await call(`/api/keys/${id}/test`, { method: 'POST', cookie })).status);
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('lists providers without secrets', async () => {
    const { cookie } = await signUp();
    const res: any = await (await call('/api/providers', { cookie })).json();
    expect(res.providers.find((p: any) => p.id === 'groq').cost).toBe('free_key');
  });
});

describe('model settings', () => {
  it('saves a chain of own keys and rejects foreign keys, bad steps, too long', async () => {
    const a = await signUp();
    const b = await signUp();
    const mine: any = await (await addKey(a.cookie)).json();
    const theirs: any = await (await addKey(b.cookie)).json();
    const put = (step: string, chain: unknown) => call(`/api/model-settings/${step}`, { method: 'PUT', cookie: a.cookie, body: JSON.stringify({ chain }) });
    expect((await put('draft', [{ keyId: mine.id, model: 'llama' }])).status).toBe(200);
    const got: any = await (await call('/api/model-settings/draft', { cookie: a.cookie })).json();
    expect(got.chain).toEqual([{ keyId: mine.id, model: 'llama' }]);
    expect((await put('draft', [{ keyId: theirs.id, model: 'x' }])).status).toBe(400);
    expect((await put('nope', [])).status).toBe(400);
    expect((await put('draft', Array(5).fill({ keyId: mine.id, model: 'm' }))).status).toBe(400);
  });

  it('runs a test generation through the chain with fallback', async () => {
    const { cookie } = await signUp();
    const k1: any = await (await addKey(cookie)).json();
    const k2: any = await (await addKey(cookie, { provider: 'openrouter', label: 'OR' })).json();
    await call('/api/model-settings/draft', { method: 'PUT', cookie, body: JSON.stringify({ chain: [{ keyId: k1.id, model: 'a' }, { keyId: k2.id, model: 'b' }] }) });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('groq') ? json({ error: { message: 'busy' } }, 429) : json({ choices: [{ message: { content: 'Drafted.' } }] })));
    const res: any = await (await call('/api/generate-test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', prompt: 'Say hi' }) })).json();
    expect(res.text).toBe('Drafted.');
    expect(res.used).toEqual({ provider: 'openrouter', model: 'b', keyId: k2.id });
    expect(res.failures).toHaveLength(1);
    // Counted against the key that answered, shown on AI keys.
    const list: any = await (await call('/api/keys', { cookie })).json();
    expect(list.keys.find((k: any) => k.id === k2.id).usage).toEqual({ calls: 1, input: 0, output: 0 });
    expect(list.keys.find((k: any) => k.id === k1.id).usage).toBeNull();
  });

  it('lists a key’s models per step and tests one model', async () => {
    const { cookie } = await signUp();
    const k: any = await (await addKey(cookie, { provider: 'openrouter', label: 'OR' })).json();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith('/key')) return json({ data: { is_free_tier: false } });
      if (u.endsWith('/models')) return json({ data: [
        { id: 'a:free', architecture: { output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } },
        { id: 'img', architecture: { output_modalities: ['image'] }, pricing: { prompt: '1', completion: '1' } },
      ] });
      return json({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
    }));
    const text: any = await (await call(`/api/keys/${k.id}/models?step=draft`, { cookie })).json();
    expect(text.models.map((m: any) => m.id)).toEqual(['a:free']);
    expect(text.freeTier).toBe(false);
    const img: any = await (await call(`/api/keys/${k.id}/models?step=image`, { cookie })).json();
    expect(img.models.map((m: any) => m.id)).toEqual(['img']);
    const t: any = await (await call('/api/models/test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', keyId: k.id, model: 'a:free' }) })).json();
    expect(t.ok).toBe(true);
    const list: any = await (await call('/api/keys', { cookie })).json();
    expect(list.keys[0].usage).toEqual({ calls: 1, input: 5, output: 1 });
  });

  it('reports a failing model and keeps the built-in model off when it isn’t bound', async () => {
    const { cookie } = await signUp();
    const k: any = await (await addKey(cookie)).json();
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { message: 'model not found' } }, 404)));
    const t: any = await (await call('/api/models/test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', keyId: k.id, model: 'nope' }) })).json();
    expect(t.ok).toBe(false);
    expect(t.error).toContain('model not found');
    const p: any = await (await call('/api/platform-ai', { cookie })).json();
    expect(p.available).toBe(false);
    const saved = await call('/api/model-settings/draft', { method: 'PUT', cookie, body: JSON.stringify({ chain: [{ keyId: 'quilark', model: 'some-other-model' }] }) });
    expect(saved.status).toBe(400);
  });
});
