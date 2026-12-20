import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call, signUp } from './helpers';

describe('activity', () => {
  it('shows setting changes and posts newest first, only for my workspace', async () => {
    const a = await signUp();
    const b = await signUp();
    const ch: any = await (await call('/api/channels', { method: 'POST', cookie: a.cookie, body: JSON.stringify({ kind: 'webhook', label: 'Hook', fields: { url: 'https://hooks.example.com/x' } }) })).json();
    const me: any = await (await call('/api/me', { cookie: a.cookie })).json();
    const d: any = await (await call('/api/drafts', { method: 'POST', cookie: a.cookie, body: '{}' })).json();
    const t = Date.now();
    await env.DB.prepare(`INSERT INTO post (id, workspace_id, draft_id, channel_id, platform, text, scheduled_at, next_at, status, error, created_at, updated_at)
      VALUES ('po_act1', ?, ?, ?, 'webhook', 'x', ?, ?, 'failed', 'HTTP 500 from hook', ?, ?)`).bind(me.workspace.id, d.id, ch.id, t, t, t, t + 5).run();
    const r: any = await (await call('/api/activity', { cookie: a.cookie })).json();
    expect(r.items[0]).toMatchObject({ kind: 'post', tone: 'bad', text: 'Couldn’t post to Hook', detail: 'HTTP 500 from hook' });
    expect(r.items.some((i: any) => i.text === 'Added a channel')).toBe(true);
    const other: any = await (await call('/api/activity', { cookie: b.cookie })).json();
    expect(other.items).toEqual([]);
    await call(`/api/channels/${ch.id}`, { method: 'DELETE', cookie: a.cookie });
    const after: any = await (await call('/api/activity', { cookie: a.cookie })).json();
    expect(after.items.some((i: any) => i.text === 'Removed a channel')).toBe(true);
  });
});
