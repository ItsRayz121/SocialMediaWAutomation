import { Hono } from 'hono';
import type { AppEnv } from '../env';

/**
 * One timeline for the workspace: settings changes (audit log), posts that went out or failed, and automation runs.
 * Newest first, 40 at a time; `before` (epoch ms) pages back.
 */
export const activity = new Hono<AppEnv>();

const LABEL: Record<string, string> = {
  'key.create': 'Added an AI key', 'key.delete': 'Removed an AI key', 'key.rotate': 'Replaced an AI key',
  'source.connect': 'Added a source', 'source.custom': 'Added a source by link', 'source.x': 'Added X accounts', 'source.delete': 'Removed a source', 'source.rotate': 'Replaced a source key',
  'oauth_app.save': 'Saved a developer app', 'oauth_app.delete': 'Removed a developer app',
  'channel.create': 'Added a channel', 'channel.reconnect': 'Reconnected a channel', 'channel.delete': 'Removed a channel',
  'admin.app.save': 'Admin: saved a sign-in app', 'admin.app.delete': 'Admin: removed a sign-in app', 'admin.xread.save': 'Admin: saved the shared X token', 'admin.xread.delete': 'Admin: removed the shared X token', 'admin.xpush.save': 'Admin: saved instant X alerts', 'admin.xpush.delete': 'Admin: removed instant X alerts', 'admin.xmonitor.save': 'Admin: changed the free X alert', 'admin.user.delete': 'Admin: deleted an account', 'admin.user.plan': 'Admin: changed a plan', 'admin.user.priority': 'Admin: changed a user’s priority', 'admin.priority.share': 'Admin: changed the priority share', 'account.email': 'Added an email', 'telegram.link': 'Linked Telegram', 'telegram.unlink': 'Unlinked Telegram', 'telegram.signin': 'Signed in from Telegram',
};

export interface ActivityItem { id: string; at: number; kind: 'setting' | 'post' | 'run'; tone: 'ok' | 'bad' | 'info'; text: string; detail?: string; url?: string }

activity.get('/activity', async (c) => {
  const ws = c.var.workspaceId;
  const before = Number(c.req.query('before')) || Date.now() + 1;
  const LIMIT = 40;
  const [audit, posts, runs] = await Promise.all([
    c.env.DB.prepare('SELECT id, action, target, at FROM audit_log WHERE workspace_id = ? AND at < ? ORDER BY at DESC LIMIT ?').bind(ws, before, LIMIT)
      .all<{ id: string; action: string; target: string | null; at: number }>(),
    c.env.DB.prepare(
      `SELECT p.id, p.status, p.updated_at AS at, p.result_url, p.error, ch.label AS channel FROM post p LEFT JOIN channel ch ON ch.id = p.channel_id
       WHERE p.workspace_id = ? AND p.status IN ('sent', 'failed') AND p.updated_at < ? ORDER BY p.updated_at DESC LIMIT ?`,
    ).bind(ws, before, LIMIT).all<{ id: string; status: string; at: number; result_url: string | null; error: string | null; channel: string | null }>(),
    c.env.DB.prepare(
      `SELECT r.id, r.status, r.updated_at AS at, r.reason, r.item_title, ru.name AS rule FROM automation_run r LEFT JOIN rule ru ON ru.id = r.rule_id
       WHERE r.workspace_id = ? AND r.status IN ('awaiting', 'queued', 'capped', 'failed') AND r.updated_at < ? ORDER BY r.updated_at DESC LIMIT ?`,
    ).bind(ws, before, LIMIT).all<{ id: string; status: string; at: number; reason: string | null; item_title: string | null; rule: string | null }>(),
  ]);
  const items: ActivityItem[] = [
    ...audit.results.map((a): ActivityItem => ({ id: a.id, at: a.at, kind: 'setting', tone: 'info', text: LABEL[a.action] ?? a.action })),
    ...posts.results.map((p): ActivityItem => p.status === 'sent'
      ? { id: p.id, at: p.at, kind: 'post', tone: 'ok', text: `Posted to ${p.channel ?? 'a removed channel'}`, ...(p.result_url && { url: p.result_url }) }
      : { id: p.id, at: p.at, kind: 'post', tone: 'bad', text: `Couldn’t post to ${p.channel ?? 'a removed channel'}`, ...(p.error && { detail: p.error.slice(0, 200) }) }),
    ...runs.results.map((r): ActivityItem => {
      const rule = r.rule ?? 'A removed rule';
      const title = r.item_title?.slice(0, 120);
      if (r.status === 'failed') return { id: r.id, at: r.at, kind: 'run', tone: 'bad', text: `${rule}: drafting failed`, detail: r.reason?.slice(0, 200) ?? title };
      if (r.status === 'capped') return { id: r.id, at: r.at, kind: 'run', tone: 'info', text: `${rule}: ${r.reason?.startsWith('Waiting. Posts') ? 'story waits its turn' : 'limit reached'}`, detail: r.reason?.slice(0, 200) };
      return { id: r.id, at: r.at, kind: 'run', tone: 'ok', text: `${rule}: ${r.status === 'awaiting' ? 'draft waiting for you' : 'queued to post'}`, ...(title && { detail: title }) };
    }),
  ].sort((a, b) => b.at - a.at).slice(0, LIMIT);
  const more = items.length === LIMIT;
  return c.json({ items, next: more ? items[items.length - 1]!.at : null });
});
