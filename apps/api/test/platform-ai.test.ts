import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import app from '../src/index';
import { PLATFORM_LIMITS } from '../src/data/platform-ai';
import { ORIGIN, signUp } from './helpers';

// A stand-in Workers AI binding: answers in chat-completions shape and records what it was asked.
function withAi(answer: (model: string, input: any) => any) {
  const calls: { model: string; input: any }[] = [];
  const AI = { run: async (model: string, input: any) => { calls.push({ model, input }); return answer(model, input); } };
  const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', ORIGIN);
    if (init.cookie) headers.set('cookie', init.cookie);
    if (init.body) headers.set('content-type', 'application/json');
    return app.request(`${ORIGIN}${path}`, { ...init, headers }, { ...env, AI });
  };
  return { call, calls };
}

describe('built-in free model', () => {
  it('drafts with no key at all, counts usage, and stops at the daily cap', async () => {
    const { cookie } = await signUp();
    const { call, calls } = withAi(() => ({ choices: [{ message: { content: 'Hello.' } }], usage: { prompt_tokens: 7, completion_tokens: 2 } }));
    const info: any = await (await call('/api/platform-ai', { cookie })).json();
    expect(info.available).toBe(true);
    expect(info.used).toEqual({ text: 0, image: 0 });

    const r: any = await (await call('/api/generate-test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', prompt: 'hi' }) })).json();
    expect(r.text).toBe('Hello.');
    expect(r.used).toMatchObject({ provider: 'quilark', keyId: 'quilark', model: info.text[0].id });
    expect(calls[0]!.model).toBe(info.text[0].id);

    const keys: any = await (await call('/api/keys', { cookie })).json();
    expect(keys.platformUsage).toEqual({ calls: 1, input: 7, output: 2 });

    for (let i = 1; i < PLATFORM_LIMITS.text; i++) {
      await env.DB.prepare("UPDATE rate_limit SET count = count + 1 WHERE bucket LIKE 'pf:text:%' AND bucket IN (SELECT 'pf:text:' || workspace_id FROM workspace_member)").run();
    }
    const capped = await call('/api/generate-test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', prompt: 'hi' }) });
    expect(capped.status).toBe(502);
    expect(((await capped.json()) as any).error).toContain('free drafts');
  });

  it('only lets the listed free models be saved, and says so when the binding fails', async () => {
    const { cookie } = await signUp();
    const { call } = withAi(() => { throw new Error('3036: daily allowance used'); });
    const ok = await call('/api/model-settings/draft', { method: 'PUT', cookie, body: JSON.stringify({ chain: [{ keyId: 'quilark', model: '@cf/google/gemma-4-26b-a4b-it' }] }) });
    expect(ok.status).toBe(200);
    const bad = await call('/api/model-settings/draft', { method: 'PUT', cookie, body: JSON.stringify({ chain: [{ keyId: 'quilark', model: '@cf/moonshotai/kimi-k2.6' }] }) });
    expect(bad.status).toBe(400);
    const t: any = await (await call('/api/models/test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', keyId: 'quilark', model: '@cf/google/gemma-4-26b-a4b-it' }) })).json();
    expect(t.ok).toBe(false);
    expect(t.error).toContain('busy');
  });

  it('asks Gemma without thinking, falls back once on an empty answer, and never charges for nothing', async () => {
    const { cookie } = await signUp();
    const gen = (c: (p: string, b?: any) => Promise<Response>) => c('/api/generate-test', { method: 'POST', cookie, body: JSON.stringify({ step: 'draft', prompt: 'hi' }) } as any);
    const one = withAi((model) => ({ choices: [{ message: { content: model.includes('llama') ? 'From Llama.' : '' } }] }));
    const r: any = await (await gen(one.call as any)).json();
    expect(r.text).toBe('From Llama.');
    expect(one.calls[0]!.input.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(one.calls[1]!.model).toContain('llama');
    expect(one.calls[1]!.input.chat_template_kwargs).toBeUndefined();

    const none = withAi(() => ({ choices: [{ message: { content: '' } }] }));
    const before: any = await (await none.call('/api/platform-ai', { cookie })).json();
    const e = await gen(none.call as any);
    expect(((await e.json()) as any).error).toContain('busy');
    const after: any = await (await none.call('/api/platform-ai', { cookie })).json();
    expect(after.used.text).toBe(before.used.text);
  });

  it('makes an image with the free model when no image key is set', async () => {
    const { cookie } = await signUp();
    const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32).fill(0)));
    const { call, calls } = withAi(() => ({ image: png }));
    const prov: any = await (await call('/api/images/providers', { cookie })).json();
    expect(prov.ai).toBe(true);
    const res = await call('/api/media/generate', { method: 'POST', cookie, body: JSON.stringify({ promptId: prov.prompts[0].id, subject: 'a lighthouse' }) });
    expect(res.status).toBe(201);
    expect(calls[0]!.model).toContain('flux');
  });
});
