import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import app from '../src/index';
import { ORIGIN, signUp } from './helpers';

const CARD = 'Opening: a bold number first.\nEmoji: one 🚨 at the start.\nEnding: a short question.';
const POSTS = [1, 2, 3, 4].map((n) => `🚨 Post ${n}: Bitcoin moved ${n}% today. Here is why it matters.`).join('\n\nhttps://x.com/a/status/1\n\n');

// The built-in free model stands in for the user's Write model, and records what it was asked.
function withAi(card = CARD) {
  const calls: { model: string; input: any }[] = [];
  const AI = { run: async (model: string, input: any) => { calls.push({ model, input }); return { choices: [{ message: { content: input.messages.at(-1).content.includes('style card') ? card : 'A styled draft.' } }] }; } };
  const call = (path: string, cookie: string, init: { method?: string; body?: unknown } = {}) => app.request(`${ORIGIN}${path}`, {
    method: init.method ?? 'GET', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }, { ...env, AI });
  return { call, calls };
}
const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;

describe('copy a style', () => {
  it('reads a style from pasted posts, saves it, edits and deletes it', async () => {
    const { cookie } = await signUp();
    const { call, calls } = withAi();
    expect((await call('/api/voices/read', cookie, { method: 'POST', body: { text: 'Only one short post here, nothing else.' } })).status).toBe(400);
    const read = await json(call('/api/voices/read', cookie, { method: 'POST', body: { text: POSTS } }));
    expect(read.card).toBe(CARD);
    expect(read.examples).toHaveLength(4);
    expect(read.examples.join()).not.toContain('https://');
    expect(calls[0]!.input.messages.at(-1).content).toContain('Post 3');

    expect((await call('/api/voices', cookie, { method: 'POST', body: { name: '', card: CARD, examples: read.examples } })).status).toBe(400);
    const saved = await call('/api/voices', cookie, { method: 'POST', body: { name: 'Pro', card: CARD, examples: read.examples } });
    expect(saved.status).toBe(201);
    const v = await json(saved);
    expect((await json(call('/api/voices', cookie))).voices.map((x: any) => x.name)).toEqual(['Pro']);
    expect(await json(call(`/api/voices/${v.id}`, cookie, { method: 'PUT', body: { name: 'Pro 2', card: `${CARD}\nTone: dry.` } }))).toMatchObject({ name: 'Pro 2' });

    const other = await signUp();
    expect((await json(call('/api/voices', other.cookie))).voices).toEqual([]);
    expect((await call(`/api/voices/${v.id}`, other.cookie, { method: 'DELETE' })).status).toBe(404);
    expect((await call(`/api/voices/${v.id}`, cookie, { method: 'DELETE' })).status).toBe(204);
  });

  it('writes in the picked style in Studio, and only with this workspace’s styles', async () => {
    const { cookie } = await signUp();
    const { call, calls } = withAi();
    const v = await json(call('/api/voices', cookie, { method: 'POST', body: { name: 'Pro', card: CARD, examples: POSTS.split('\n\n') } }));
    const d = await json(call('/api/drafts', cookie, { method: 'POST', body: {} }));
    await call(`/api/drafts/${d.id}/generate`, cookie, { method: 'POST', body: { platform: 'x', promptId: 'news-summary', voiceId: v.id } });
    const asked = calls.at(-1)!.input.messages;
    expect(asked[0].content).toContain('a bold number first');
    expect(asked.at(-1).content).toContain('Post 1');

    const other = await signUp();
    const od = await json(call('/api/drafts', other.cookie, { method: 'POST', body: {} }));
    await call(`/api/drafts/${od.id}/generate`, other.cookie, { method: 'POST', body: { platform: 'x', promptId: 'news-summary', voiceId: v.id } });
    expect(calls.at(-1)!.input.messages[0].content).not.toContain('a bold number first');
  });
});
