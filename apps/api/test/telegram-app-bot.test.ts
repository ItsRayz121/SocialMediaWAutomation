import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { call, signUp } from './helpers';

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

async function workspaceOf(cookie: string): Promise<string> {
  const me: any = await (await call('/api/me', { cookie })).json();
  return me.workspace.id;
}
async function linkTelegram(ws: string, userId: string, chatId: string) {
  const u: any = await env.DB.prepare('SELECT user_id FROM workspace_member WHERE workspace_id = ?').bind(ws).first();
  await env.DB.prepare('INSERT INTO tg_link (workspace_id, user_id, chat_id, username, created_at) VALUES (?, ?, ?, ?, ?)').bind(ws, u.user_id ?? userId, chatId, 'sam', Date.now()).run();
}

describe('Telegram channel through the Quilark bot', () => {
  it('needs a linked Telegram account', async () => {
    const { cookie } = await signUp();
    const r = await call('/api/channels', { method: 'POST', cookie, body: JSON.stringify({ kind: 'telegram', fields: { chatId: 'me' } }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toContain('Link Telegram');
  });

  it('posts to my own chat with the app bot, and stops when the link goes', async () => {
    const { cookie } = await signUp();
    const ws = await workspaceOf(cookie);
    await linkTelegram(ws, '', '4242');
    const r: any = await (await call('/api/channels', { method: 'POST', cookie, body: JSON.stringify({ kind: 'telegram', fields: { chatId: 'me' } }) })).json();
    expect(r.config).toMatchObject({ chatId: '4242', via: 'app' });
    expect(r.account).toBe('@sam');

    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      sent.push(`${url} ${init?.body ?? ''}`);
      return json({ ok: true, result: { message_id: 9 } });
    }));
    const d: any = await (await call('/api/drafts', { method: 'POST', cookie, body: '{}' })).json();
    const draft: any = await (await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie, body: JSON.stringify({ revision: d.revision, platforms: ['telegram'], variants: { telegram: 'Hello' } }) })).json();
    const q = await call(`/api/drafts/${draft.id}/publish`, { method: 'POST', cookie, body: JSON.stringify({ channelIds: [r.id] }) });
    const res: any = await q.json();
    expect(res.posts[0].status).toBe('sent');
    expect(sent.some((s) => s.includes('/bot999999999:') && s.includes('4242'))).toBe(true);

    // Unlinked: the channel refuses to post instead of using the bot for someone else.
    await env.DB.prepare('DELETE FROM tg_link WHERE workspace_id = ?').bind(ws).run();
    const check: any = await (await call(`/api/channels/${r.id}/check`, { method: 'POST', cookie })).json();
    expect(check.error).toContain('Telegram link changed');
  });

  it('refuses a channel where I am not an admin', async () => {
    const { cookie } = await signUp();
    const ws = await workspaceOf(cookie);
    await linkTelegram(ws, '', '555');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.user_id === 555) return json({ ok: true, result: { status: 'member' } });
      return json({ ok: true, result: { status: 'administrator' } });
    }));
    const r = await call('/api/channels', { method: 'POST', cookie, body: JSON.stringify({ kind: 'telegram', fields: { chatId: '@somebodyelse' } }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toContain('Only an admin');
  });

  it('accepts a channel I run where the bot is an admin', async () => {
    const { cookie } = await signUp();
    const ws = await workspaceOf(cookie);
    await linkTelegram(ws, '', '556');
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (String(url).endsWith('/getChat')) return json({ ok: true, result: { id: -100777, title: 'My News', type: 'channel' } });
      return json({ ok: true, result: { status: body.user_id === 556 ? 'creator' : 'administrator' } });
    }));
    const r: any = await (await call('/api/channels', { method: 'POST', cookie, body: JSON.stringify({ kind: 'telegram', fields: { chatId: '@mynews' } }) })).json();
    expect(r.config).toMatchObject({ chatId: '-100777', via: 'app' });
    expect(r.account).toBe('My News');
  });

  it('stops posting to a channel once I am no longer its admin', async () => {
    const { cookie } = await signUp();
    const ws = await workspaceOf(cookie);
    await linkTelegram(ws, '', '557');
    let mine = 'creator';
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      if (u.endsWith('/getChat')) return json({ ok: true, result: { id: -100888, title: 'Mine', type: 'channel' } });
      if (u.endsWith('/getChatMember')) return json({ ok: true, result: { status: body.user_id === 557 ? mine : 'administrator' } });
      sent.push(`${u} ${String(init?.body ?? '')}`);
      return json({ ok: true, result: { message_id: 1 } });
    }));
    const ch: any = await (await call('/api/channels', { method: 'POST', cookie, body: JSON.stringify({ kind: 'telegram', fields: { chatId: '@minechan' } }) })).json();
    mine = 'member';
    const d: any = await (await call('/api/drafts', { method: 'POST', cookie, body: '{}' })).json();
    await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie, body: JSON.stringify({ revision: d.revision, platforms: ['telegram'], variants: { telegram: 'Hi' } }) });
    const res: any = await (await call(`/api/drafts/${d.id}/publish`, { method: 'POST', cookie, body: JSON.stringify({ channelIds: [ch.id] }) })).json();
    expect(res.posts[0].status).toBe('failed');
    expect(res.posts[0].error).toContain('no longer an admin');
    // Only the failure alert to my own chat went out, nothing to the channel.
    expect(sent.some((u) => u.includes('-100888'))).toBe(false);
  });
});
