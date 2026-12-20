import { Hono } from 'hono';
import { CHANNEL_KINDS, checkChannel, isChannelKind, maskSecret, validateChannel, type ChannelKind } from '@autopilot/core';
import type { AppEnv } from '../env';
import { allow } from '../data/rate-limit';
import {
  channelOut, errText, postOut, queueDraft, refreshDraftStatus, retryPost, sendPost, type ChannelRow, type PostRow,
} from '../data/queue';
import { seal } from '../data/vault';
import { freshSecret } from '../data/oauth';
import { appBotChannel } from '../data/telegram';
import { newId, now } from '../ids';
import { audit } from '../data/audit';
import { planOf } from '../data/plan';

export { runScheduled } from '../data/queue';

export const publish = new Hono<AppEnv>();

const MAX_CHANNELS = 20;

// ---------- Channels ----------

publish.get('/channels/kinds', (c) => c.json({ kinds: Object.values(CHANNEL_KINDS) }));

publish.get('/channels', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM channel WHERE workspace_id = ? ORDER BY created_at').bind(c.var.workspaceId).all<ChannelRow>();
  return c.json({ channels: results.map(channelOut) });
});

publish.post('/channels', async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  if (!isChannelKind(body?.kind)) return c.json({ error: 'Pick a channel type.' }, 400);
  const kind = body.kind as ChannelKind;
  const v = validateChannel(kind, body?.fields && typeof body.fields === 'object' ? body.fields : {});
  if (!v.ok) return c.json({ error: v.error }, 400);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM channel WHERE workspace_id = ?').bind(c.var.workspaceId).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_CHANNELS) return c.json({ error: `Limit is ${MAX_CHANNELS} channels.` }, 400);
  // Posting through your own Telegram bot is a Pro feature (product choice, not load). Channels made before keep working.
  if (kind === 'telegram' && v.secret && (await planOf(c.env, c.var.workspaceId)) !== 'pro') {
    return c.json({ error: 'Your own bot is a Pro feature. Use the Quilark bot instead.', pro: true }, 403);
  }
  if (!(await allow(c.env, `chan:${c.var.workspaceId}`, 10, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  let account = '';
  if (kind === 'telegram' && v.config.via === 'app') {
    try {
      const r = await appBotChannel(c.env, c.var.workspaceId, v.config.chatId!);
      // One inbox per workspace (linking Telegram adds it on its own).
      if (r.config.chatId === r.config.owner) {
        const { results } = await c.env.DB.prepare("SELECT config_json FROM channel WHERE workspace_id = ? AND kind = 'telegram'").bind(c.var.workspaceId).all<{ config_json: string }>();
        if (results.some((x) => { const cfg = JSON.parse(x.config_json) as Record<string, string>; return cfg.via === 'app' && cfg.chatId === r.config.chatId; })) {
          return c.json({ error: 'Your Telegram inbox is already a channel.' }, 409);
        }
        r.config.inbox = '1';
      }
      v.config = r.config;
      account = r.account;
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : 'Check failed.' }, 400);
    }
  } else {
    try {
      account = (await checkChannel(kind, v.config, v.secret)).name ?? '';
    } catch (e) {
      return c.json({ error: `Check failed: ${errText(e)}` }, 400);
    }
  }
  const id = newId('ch');
  const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 60) : account || CHANNEL_KINDS[kind].name;
  const masked = kind === 'x' ? 'four keys' : v.secret ? maskSecret(v.secret) : v.config.via === 'app' ? 'Quilark bot' : 'none';
  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO channel (id, workspace_id, kind, label, account, config_json, secret_ciphertext, secret_masked, last_ok_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, c.var.workspaceId, kind, label, account.slice(0, 120), JSON.stringify(v.config), await seal(c.env, v.secret), masked, now(), now()),
    audit(c.env, c.var.workspaceId, c.var.userId, 'channel.create', id),
  ]);
  return c.json(channelOut((await c.env.DB.prepare('SELECT * FROM channel WHERE id = ?').bind(id).first<ChannelRow>())!), 201);
});

publish.post('/channels/:id/check', async (c) => {
  const ch = await c.env.DB.prepare('SELECT * FROM channel WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).first<ChannelRow>();
  if (!ch) return c.json({ error: 'Not found' }, 404);
  if (!(await allow(c.env, `chan:${c.var.workspaceId}`, 10, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  try {
    const r = await checkChannel(ch.kind, JSON.parse(ch.config_json), await freshSecret(c.env, ch));
    await c.env.DB.prepare('UPDATE channel SET last_ok_at = ?, last_error = NULL WHERE id = ?').bind(now(), ch.id).run();
    return c.json({ ok: true, account: r.name ?? ch.account });
  } catch (e) {
    await c.env.DB.prepare('UPDATE channel SET last_error = ? WHERE id = ?').bind(errText(e), ch.id).run();
    return c.json({ error: errText(e) }, 400);
  }
});

publish.delete('/channels/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM channel WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  if (!res.meta.changes) return c.json({ error: 'Not found' }, 404);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'channel.delete', c.req.param('id')).run();
  return c.body(null, 204);
});

// ---------- Publish ----------

publish.post('/drafts/:id/publish', async (c) => {
  const ws = c.var.workspaceId;
  const body: any = await c.req.json().catch(() => ({}));
  const ids = Array.isArray(body?.channelIds) ? [...new Set(body.channelIds)].filter((x): x is string => typeof x === 'string') : [];
  if (!ids.length || ids.length > 10) return c.json({ error: 'Pick up to 10 channels.' }, 400);
  const at = body?.at == null ? null : Number(body.at);
  if (at !== null && (!Number.isFinite(at) || at < now() - 60_000 || at > now() + 365 * 86_400_000)) return c.json({ error: 'Pick a time in the next year.' }, 400);
  const exists = await c.env.DB.prepare('SELECT id FROM draft WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), ws).first();
  if (!exists) return c.json({ error: 'Not found' }, 404);
  if (!(await allow(c.env, `pub:${ws}`, 30, 10 * 60_000))) return c.json({ error: 'Too many posts. Try again in a few minutes.' }, 429);
  const q = await queueDraft(c.env, ws, c.req.param('id'), ids, at);
  if (!q.ok) return c.json({ error: q.error }, 400);
  if (at === null) for (const r of q.rows) await sendPost(c.env, r);
  await refreshDraftStatus(c.env, c.req.param('id'));
  // A rule may still be waiting for approval on this draft: settle it so Approve can't post it twice.
  await c.env.DB.prepare("UPDATE automation_run SET status = 'queued', reason = 'Published from Studio', updated_at = ? WHERE draft_id = ? AND workspace_id = ? AND status = 'awaiting'")
    .bind(now(), c.req.param('id'), ws).run();
  const { results } = await c.env.DB.prepare(`SELECT * FROM post WHERE id IN (${q.rows.map(() => '?').join(',')})`).bind(...q.rows.map((r) => r.id)).all<PostRow>();
  return c.json({ posts: results.map(postOut) });
});

publish.get('/posts', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, ch.label AS channel_label, ch.kind AS channel_kind, d.title AS draft_title
     FROM post p JOIN channel ch ON ch.id = p.channel_id JOIN draft d ON d.id = p.draft_id
     WHERE p.workspace_id = ? AND (p.status IN ('queued', 'sending', 'failed') OR p.scheduled_at > ?)
     ORDER BY p.scheduled_at DESC LIMIT 200`,
  ).bind(c.var.workspaceId, now() - 30 * 86_400_000).all<PostRow & { channel_label: string; channel_kind: string; draft_title: string }>();
  return c.json({ posts: results.map(postOut) });
});

publish.post('/posts/:id/cancel', async (c) => {
  const p = await c.env.DB.prepare("UPDATE post SET status = 'canceled', updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'queued' RETURNING draft_id")
    .bind(now(), c.req.param('id'), c.var.workspaceId).first<{ draft_id: string }>();
  if (!p) return c.json({ error: 'Only queued posts can be canceled.' }, 400);
  await refreshDraftStatus(c.env, p.draft_id);
  return c.json({ ok: true });
});

publish.post('/posts/:id/retry', async (c) => {
  if (!(await allow(c.env, `pub:${c.var.workspaceId}`, 30, 10 * 60_000))) return c.json({ error: 'Too many posts. Try again in a few minutes.' }, 429);
  const r = await retryPost(c.env, c.var.workspaceId, c.req.param('id'));
  if (!r) return c.json({ error: 'Only failed posts can be retried.' }, 400);
  return c.json(postOut((await c.env.DB.prepare('SELECT * FROM post WHERE id = ?').bind(r.post.id).first<PostRow>())!));
});
