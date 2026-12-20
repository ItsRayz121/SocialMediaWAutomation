import { describe, it, expect, vi, afterEach } from 'vitest';
import { listModels, generateText, runWithFallback, ProviderError, PROVIDERS, modelsForStep, kindFromName, keyFreeTier } from '../src/ai';
import { UnsafeUrlError } from '../src/net';

const KEY = ['sk', 'test', 'abcdefgh12345678'].join('-'); // fake

type Call = { url: string; init: RequestInit };
function mockFetch(handler: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }));
  return calls;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const header = (c: Call, name: string) => new Headers(c.init.headers).get(name);
const body = (c: Call) => JSON.parse(String(c.init.body));

afterEach(() => vi.unstubAllGlobals());

describe('registry', () => {
  it('labels every provider with a cost tier and key link', () => {
    for (const p of Object.values(PROVIDERS)) {
      expect(['free', 'free_key', 'paid']).toContain(p.cost);
      expect(p.name.length).toBeGreaterThan(1);
    }
    expect(PROVIDERS.groq.baseUrl).toBe('https://api.groq.com/openai/v1');
  });
});

describe('openai-compatible', () => {
  it('lists models with a bearer token', async () => {
    const calls = mockFetch(() => json({ data: [{ id: 'llama-3.3-70b' }] }));
    const models = await listModels({ provider: 'groq', apiKey: KEY });
    expect(calls[0]!.url).toBe('https://api.groq.com/openai/v1/models');
    expect(header(calls[0]!, 'authorization')).toBe(`Bearer ${KEY}`);
    expect(models).toEqual([{ id: 'llama-3.3-70b', label: 'llama-3.3-70b', kind: 'text', free: true }]);
  });
  it('generates text via chat/completions', async () => {
    const calls = mockFetch(() => json({ choices: [{ message: { content: 'Hello' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    const out = await generateText({ provider: 'openrouter', apiKey: KEY }, { model: 'm', system: 'S', prompt: 'P', maxTokens: 50 });
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(body(calls[0]!)).toMatchObject({ model: 'm', max_tokens: 50, messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'P' }] });
    expect(out).toEqual({ text: 'Hello', usage: { input: 3, output: 1 } });
  });
  it('uses max_completion_tokens for OpenAI itself', async () => {
    const calls = mockFetch(() => json({ choices: [{ message: { content: 'x' } }] }));
    await generateText({ provider: 'openai', apiKey: KEY }, { model: 'm', prompt: 'P', maxTokens: 10 });
    expect(body(calls[0]!).max_completion_tokens).toBe(10);
    expect(body(calls[0]!).max_tokens).toBeUndefined();
  });
  it('uses a custom public base URL', async () => {
    const calls = mockFetch(() => json({ data: [] }));
    await listModels({ provider: 'custom', apiKey: KEY, baseUrl: 'https://llm.example.com/v1/' });
    expect(calls[0]!.url).toBe('https://llm.example.com/v1/models');
  });
  it('rejects a private custom base URL before any request', async () => {
    const calls = mockFetch(() => json({}));
    await expect(listModels({ provider: 'custom', apiKey: KEY, baseUrl: 'https://169.254.169.254/v1' })).rejects.toThrow(UnsafeUrlError);
    expect(calls).toHaveLength(0);
  });
  it('builds the Cloudflare account URL', async () => {
    const calls = mockFetch(() => json({ choices: [{ message: { content: 'x' } }] }));
    await generateText({ provider: 'cloudflare', apiKey: KEY, accountId: 'acc123' }, { model: '@cf/meta/llama', prompt: 'P' });
    expect(calls[0]!.url).toBe('https://api.cloudflare.com/client/v4/accounts/acc123/ai/v1/chat/completions');
  });
});

describe('model kinds', () => {
  it('sorts OpenRouter models by output and price, and spots free keys', async () => {
    mockFetch((url) => url.endsWith('/key')
      ? json({ data: { is_free_tier: true } })
      : json({ data: [
        { id: 'meta/llama:free', architecture: { output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } },
        { id: 'openai/gpt-x', architecture: { output_modalities: ['text'] }, pricing: { prompt: '0.000002', completion: '0.000008' } },
        { id: 'google/gemini-image', architecture: { output_modalities: ['image', 'text'] }, pricing: { prompt: '0.0000003', completion: '0.0000025' } },
        { id: 'openai/text-embedding-3', architecture: { output_modalities: ['embeddings'] } },
      ] }));
    const cfg = { provider: 'openrouter' as const, apiKey: KEY };
    const all = await listModels(cfg);
    expect(modelsForStep(all, 'text').map((m) => [m.id, m.free])).toEqual([['meta/llama:free', true], ['openai/gpt-x', false]]);
    expect(modelsForStep(all, 'image').map((m) => m.id)).toEqual(['google/gemini-image']);
    expect(await keyFreeTier(cfg)).toBe(true);
  });
  it('trusts OpenRouter’s declared text output over a name that looks like something else', async () => {
    mockFetch(() => json({ data: [{ id: 'openai/gpt-4o-search-preview', architecture: { output_modalities: ['text'] } }] }));
    const all = await listModels({ provider: 'openrouter', apiKey: KEY });
    expect(modelsForStep(all, 'text').map((m) => m.id)).toEqual(['openai/gpt-4o-search-preview']);
  });
  it('reads Together’s bare array and its type field', async () => {
    mockFetch(() => json([
      { id: 'meta-llama/Llama-3.3-70B', type: 'chat' },
      { id: 'black-forest-labs/FLUX.1-schnell', type: 'image' },
      { id: 'BAAI/bge-large', type: 'embedding' },
    ]));
    const all = await listModels({ provider: 'together', apiKey: KEY });
    expect(modelsForStep(all, 'text').map((m) => m.id)).toEqual(['meta-llama/Llama-3.3-70B']);
    expect(modelsForStep(all, 'image').map((m) => m.id)).toEqual(['black-forest-labs/FLUX.1-schnell']);
  });
  it('guesses kinds from names when the list says nothing', () => {
    expect(kindFromName('gpt-image-1')).toBe('image');
    expect(kindFromName('whisper-large-v3')).toBe('other');
    expect(kindFromName('text-embedding-3-small')).toBe('other');
    expect(kindFromName('llama-3.3-70b-versatile')).toBe('text');
  });
  it('lists Gemini Imagen models for images only', async () => {
    mockFetch(() => json({ models: [
      { name: 'models/imagen-4.0-generate', displayName: 'Imagen 4', supportedGenerationMethods: ['predict'] },
      { name: 'models/gemini-2.5-flash', displayName: 'Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
    ] }));
    const all = await listModels({ provider: 'gemini', apiKey: KEY });
    expect(modelsForStep(all, 'image').map((m) => m.id)).toEqual(['imagen-4.0-generate']);
    expect(modelsForStep(all, 'text').map((m) => [m.id, m.free])).toEqual([['gemini-2.5-flash', true]]);
  });
});

describe('anthropic', () => {
  it('sends x-api-key and version, parses content blocks', async () => {
    const calls = mockFetch(() => json({ content: [{ type: 'text', text: 'Hi' }, { type: 'text', text: ' there' }], usage: { input_tokens: 4, output_tokens: 2 } }));
    const out = await generateText({ provider: 'anthropic', apiKey: KEY }, { model: 'claude-x', system: 'S', prompt: 'P' });
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(header(calls[0]!, 'x-api-key')).toBe(KEY);
    expect(header(calls[0]!, 'anthropic-version')).toBe('2023-06-01');
    expect(body(calls[0]!)).toMatchObject({ model: 'claude-x', system: 'S', messages: [{ role: 'user', content: 'P' }] });
    expect(body(calls[0]!).max_tokens).toBeGreaterThan(0);
    expect(out).toEqual({ text: 'Hi there', usage: { input: 4, output: 2 } });
  });
  it('lists models', async () => {
    mockFetch(() => json({ data: [{ id: 'claude-x', display_name: 'Claude X' }] }));
    expect(await listModels({ provider: 'anthropic', apiKey: KEY })).toEqual([{ id: 'claude-x', label: 'Claude X', kind: 'text' }]);
  });
});

describe('gemini', () => {
  it('sends key in header, not URL, and parses parts', async () => {
    const calls = mockFetch(() => json({ candidates: [{ content: { parts: [{ text: 'Yo' }] } }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } }));
    const out = await generateText({ provider: 'gemini', apiKey: KEY }, { model: 'gemini-x', system: 'S', prompt: 'P' });
    expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent');
    expect(calls[0]!.url).not.toContain(KEY);
    expect(header(calls[0]!, 'x-goog-api-key')).toBe(KEY);
    expect(body(calls[0]!)).toMatchObject({ contents: [{ role: 'user', parts: [{ text: 'P' }] }], systemInstruction: { parts: [{ text: 'S' }] } });
    expect(out).toEqual({ text: 'Yo', usage: { input: 2, output: 1 } });
  });
  it('lists only text-generation models without the models/ prefix', async () => {
    mockFetch(() => json({ models: [
      { name: 'models/gemini-x', displayName: 'Gemini X', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embed', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] },
    ] }));
    expect(await listModels({ provider: 'gemini', apiKey: KEY })).toEqual([{ id: 'gemini-x', label: 'Gemini X', kind: 'text' }]);
  });
});

describe('errors', () => {
  it('throws ProviderError with status and no key text', async () => {
    mockFetch(() => json({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401));
    const err = await generateText({ provider: 'openai', apiKey: KEY }, { model: 'm', prompt: 'P' }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(401);
    expect(err.message).not.toContain('abcdefgh');
    expect(err.message).toContain('[redacted]');
  });
  it('wraps network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(listModels({ provider: 'groq', apiKey: KEY })).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('runWithFallback', () => {
  it('uses the next model when the first is rate limited', async () => {
    mockFetch((url) => url.includes('groq') ? json({ error: { message: 'rate limit' } }, 429) : json({ choices: [{ message: { content: 'ok' } }] }));
    const out = await runWithFallback([
      { cfg: { provider: 'groq', apiKey: KEY }, model: 'a' },
      { cfg: { provider: 'openrouter', apiKey: KEY }, model: 'b' },
    ], { prompt: 'P' });
    expect(out.text).toBe('ok');
    expect(out.used).toEqual({ provider: 'openrouter', model: 'b' });
    expect(out.failures).toEqual([{ provider: 'groq', model: 'a', status: 429, error: 'rate limit' }]);
  });
  it('reports every failure when all fail', async () => {
    mockFetch(() => json({ error: { message: 'down' } }, 503));
    const err = await runWithFallback([
      { cfg: { provider: 'groq', apiKey: KEY }, model: 'a' },
      { cfg: { provider: 'mistral', apiKey: KEY }, model: 'b' },
    ], { prompt: 'P' }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toMatch(/groq.*a.*mistral.*b/s);
  });
  it('rejects an empty chain', async () => {
    await expect(runWithFallback([], { prompt: 'P' })).rejects.toThrow(/No model/);
  });
});
