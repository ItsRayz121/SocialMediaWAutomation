import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { call, makePro, signUp } from './helpers';
import { runScheduled } from '../src/routes/publish';

afterEach(() => vi.unstubAllGlobals());

const TG = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const post = (cookie: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie, body: JSON.stringify(body) });
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

function stubTelegram(status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => {
    calls.push({ url: String(u), init });
    if (status !== 200) return json({ ok: false, description: `fail bot${TG}` }, status);
    return json({ ok: true, result: String(u).includes('getChat') ? { title: 'My News' } : { message_id: 7 } });
  }));
  return calls;
}

async function setup(text = 'Fresh news for the channel.') {
  const u = await signUp();
  await makePro(u.email);
  stubTelegram();
  const ch = await post(u.cookie, '/api/channels', { kind: 'telegram', label: 'News', fields: { botToken: TG, chatId: '@mynews' } });
  expect(ch.status).toBe(201);
  const channel: any = await ch.json();
  const d: any = await (await post(u.cookie, '/api/drafts', {})).json();
  const p = await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, platforms: ['telegram'], variants: { telegram: text } }) });
  const draft: any = await p.json();
  vi.unstubAllGlobals();
  return { ...u, channel, draft };
}

describe('channels', () => {
  it('lists kinds, checks credentials on add and never returns the secret', async () => {
    const u = await signUp();
    await makePro(u.email);
    const kinds: any = await (await call('/api/channels/kinds', { cookie: u.cookie })).json();
    expect(kinds.kinds.map((k: any) => k.id)).toContain('bluesky');
    const calls = stubTelegram();
    const res = await post(u.cookie, '/api/channels', { kind: 'telegram', label: 'News', fields: { botToken: TG, chatId: '@mynews' } });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(TG);
    expect(JSON.parse(text)).toMatchObject({ kind: 'telegram', label: 'News', account: 'My News', config: { chatId: '@mynews' } });
    expect(calls[0]!.url).toContain('/getChat');
    const list = await (await call('/api/channels', { cookie: u.cookie })).text();
    expect(list).not.toContain(TG);
    const row: any = await env.DB.prepare('SELECT secret_ciphertext FROM channel WHERE workspace_id = (SELECT workspace_id FROM channel LIMIT 1)').first();
    expect(row.secret_ciphertext).not.toContain(TG);
  });

  it('refuses bad input and failed checks without storing anything', async () => {
    const u = await signUp();
    await makePro(u.email);
    expect((await post(u.cookie, '/api/channels', { kind: 'telegram', fields: { botToken: 'nope', chatId: '@mynews' } })).status).toBe(400);
    expect((await post(u.cookie, '/api/channels', { kind: 'myspace', fields: {} })).status).toBe(400);
    stubTelegram(401);
    const res = await post(u.cookie, '/api/channels', { kind: 'telegram', fields: { botToken: TG, chatId: '@mynews' } });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(TG);
    const list: any = await (await call('/api/channels', { cookie: u.cookie })).json();
    expect(list.channels).toHaveLength(0);
  });

  it('isolates channels between workspaces', async () => {
    const a = await setup();
    const b = await signUp();
    expect((await call(`/api/channels/${a.channel.id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
    const bd: any = await (await post(b.cookie, '/api/drafts', {})).json();
    expect((await post(b.cookie, `/api/drafts/${bd.id}/publish`, { channelIds: [a.channel.id] })).status).toBe(400);
  });
});

describe('publishing', () => {
  it('posts now and records the result', async () => {
    const u = await setup();
    const calls = stubTelegram();
    const res = await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id] });
    expect(res.status).toBe(200);
    const r: any = await res.json();
    expect(r.posts[0]).toMatchObject({ status: 'sent', resultUrl: 'https://t.me/mynews/7' });
    expect(JSON.parse(String(calls[0]!.init.body)).text).toBe('Fresh news for the channel.');
    const d: any = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    expect(d.status).toBe('posted');
  });

  it('webhooks send the first written version when there is no webhook text', async () => {
    const u = await setup('Telegram words.');
    const ch: any = await (await post(u.cookie, '/api/channels', { kind: 'webhook', fields: { url: 'https://hooks.example.com/in' } })).json();
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 204 }); }));
    const r: any = await (await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [ch.id] })).json();
    expect(r.posts[0].status).toBe('sent');
    expect(JSON.parse(String(calls[0]!.init.body)).text).toBe('Telegram words.');
  });

  it('a channel with no text of its own sends the version that was written', async () => {
    const u = await setup('');
    const d: any = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    await call(`/api/drafts/${u.draft.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, platforms: ['x'], variants: { x: 'Written for X only.' } }) });
    const calls = stubTelegram();
    const res = await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).posts[0].status).toBe('sent');
    expect(JSON.parse(String(calls[0]!.init.body)).text).toBe('Written for X only.');
  });

  it('refuses empty or over-limit text', async () => {
    const u = await setup('x'.repeat(5000));
    expect((await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id] })).status).toBe(400);
    const d: any = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    await call(`/api/drafts/${u.draft.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, variants: { telegram: '  ' } }) });
    expect((await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id] })).status).toBe(400);
  });

  it('sends attached images', async () => {
    const u = await setup();
    const m: any = await (await call('/api/media/upload?kind=upload', { method: 'POST', cookie: u.cookie, headers: { 'content-type': 'image/png' }, body: PNG })).json();
    const d: any = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    await call(`/api/drafts/${u.draft.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, media: [m.id] }) });
    const calls = stubTelegram();
    await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id] });
    expect(calls[0]!.url).toContain('/sendPhoto');
    expect(calls[0]!.init.body).toBeInstanceOf(FormData);
  });

  it('schedules, cancels, and the cron sends what is due', async () => {
    const u = await setup();
    const at = Date.now() + 3_600_000;
    const r: any = await (await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id], at })).json();
    expect(r.posts[0]).toMatchObject({ status: 'queued', scheduledAt: at });
    let d: any = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    expect(d.status).toBe('scheduled');
    const calls = stubTelegram();
    expect(await runScheduled(env)).toMatchObject({ sent: 0 });
    expect(calls).toHaveLength(0);
    await env.DB.prepare('UPDATE post SET next_at = ? WHERE id = ?').bind(Date.now() - 1000, r.posts[0].id).run();
    expect(await runScheduled(env)).toMatchObject({ sent: 1 });
    const q: any = await (await call('/api/posts', { cookie: u.cookie })).json();
    expect(q.posts.find((p: any) => p.id === r.posts[0].id).status).toBe('sent');
    d = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    expect(d.status).toBe('posted');

    const r2: any = await (await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id], at })).json();
    expect((await post(u.cookie, `/api/posts/${r2.posts[0].id}/cancel`)).status).toBe(200);
    await env.DB.prepare('UPDATE post SET next_at = ? WHERE id = ?').bind(Date.now() - 1000, r2.posts[0].id).run();
    expect(await runScheduled(env)).toMatchObject({ sent: 0 });
  });

  it('retries temporary failures with backoff and stops on permanent ones', async () => {
    const u = await setup();
    const r: any = await (await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id], at: Date.now() + 60_000 })).json();
    const id = r.posts[0].id;
    await env.DB.prepare('UPDATE post SET next_at = ? WHERE id = ?').bind(Date.now() - 1000, id).run();
    stubTelegram(503);
    await runScheduled(env);
    let row: any = await env.DB.prepare('SELECT status, attempts, next_at, error FROM post WHERE id = ?').bind(id).first();
    expect(row).toMatchObject({ status: 'queued', attempts: 1 });
    expect(row.next_at).toBeGreaterThan(Date.now());
    expect(row.error).not.toContain(TG);
    await env.DB.prepare('UPDATE post SET next_at = ? WHERE id = ?').bind(Date.now() - 1000, id).run();
    stubTelegram(400);
    await runScheduled(env);
    row = await env.DB.prepare('SELECT status FROM post WHERE id = ?').bind(id).first();
    expect(row.status).toBe('failed');
    const d: any = await (await call(`/api/drafts/${u.draft.id}`, { cookie: u.cookie })).json();
    expect(d.status).toBe('failed');
    stubTelegram();
    expect((await post(u.cookie, `/api/posts/${id}/retry`)).status).toBe(200);
    row = await env.DB.prepare('SELECT status FROM post WHERE id = ?').bind(id).first();
    expect(row.status).toBe('sent');
  });

  it('puts posts stuck in sending back in the queue', async () => {
    const u = await setup();
    const r: any = await (await post(u.cookie, `/api/drafts/${u.draft.id}/publish`, { channelIds: [u.channel.id], at: Date.now() + 60_000 })).json();
    await env.DB.prepare("UPDATE post SET status = 'sending', next_at = ?, updated_at = ? WHERE id = ?").bind(Date.now() - 1000, Date.now() - 20 * 60_000, r.posts[0].id).run();
    stubTelegram();
    expect(await runScheduled(env)).toMatchObject({ sent: 1 });
  });
});
