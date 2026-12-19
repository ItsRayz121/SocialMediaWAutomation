import { Hono } from 'hono';
import {
  CHANNEL_KINDS, checkChannel, countFor, isChannelKind, maskSecret, PLATFORMS, PublishError, publishTo, stockHostAllowed,
  validateChannel, variantFor, type ChannelKind, type PlatformId, type PublishImage, type StockProviderId,
} from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { safeFetch } from '../data/fetch';
import { allow } from '../data/rate-limit';
import { fetchSource, recordResult, type SourceRow } from '../data/sources';
import { seal, unseal } from '../data/vault';
import { newId, now } from '../ids';

export const publish = new Hono<AppEnv>();

const MAX_CHANNELS = 20;
const MAX_QUEUED = 500;
// Up to ~10 outbound calls per post (Bluesky: session + 4 image uploads + post, plus stock downloads);
// 3 posts + 2 source refreshes stay under the free plan's 50 subrequests per run.
const PER_TICK = 3;
const BACKOFF_MIN = [2, 10, 30];
const STUCK_MS = 10 * 60_000;

interface ChannelRow {
  id: string; workspace_id: string; kind: ChannelKind; label: string; account: string; config_json: string;
  secret_ciphertext: string; secret_masked: string; last_ok_at: number | null; last_error: string | null; created_at: number;
}
const channelOut = (r: ChannelRow) => {
  const config = JSON.parse(r.config_json) as Record<string, string>;
  return {
    id: r.id, kind: r.kind, label: r.label, account: r.account, config, masked: r.secret_masked,
    platform: (CHANNEL_KINDS[r.kind].platform ?? config.platform) as PlatformId,
    lastOkAt: r.last_ok_at, lastError: r.last_error, createdAt: r.created_at,
  };
};

interface PostRow {
  id: string; workspace_id: string; draft_id: string; channel_id: string; platform: PlatformId; text: string; media_json: string;
  scheduled_at: number; next_at: number; status: string; attempts: number; result_url: string | null; error: string | null;
  created_at: number; updated_at: number;
}
const postOut = (r: PostRow & { channel_label?: string; channel_kind?: string; draft_title?: string }) => ({
  id: r.id, draftId: r.draft_id, channelId: r.channel_id, platform: r.platform, text: r.text, scheduledAt: r.scheduled_at,
  status: r.status, attempts: r.attempts, resultUrl: r.result_url, error: r.error, updatedAt: r.updated_at,
  channelLabel: r.channel_label, channelKind: r.channel_kind, draftTitle: r.draft_title,
});

const errText = (e: unknown) => (e instanceof PublishError ? e.message : 'Could not reach the service.');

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
  if (!(await allow(c.env, `chan:${c.var.workspaceId}`, 10, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  let account = '';
  try {
    account = (await checkChannel(kind, v.config, v.secret)).name ?? '';
  } catch (e) {
    return c.json({ error: `Check failed: ${errText(e)}` }, 400);
  }
  const id = newId('ch');
  const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 60) : account || CHANNEL_KINDS[kind].name;
  const masked = kind === 'x' ? 'four keys' : v.secret ? maskSecret(v.secret) : 'none';
  await c.env.DB.prepare(
    'INSERT INTO channel (id, workspace_id, kind, label, account, config_json, secret_ciphertext, secret_masked, last_ok_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, c.var.workspaceId, kind, label, account.slice(0, 120), JSON.stringify(v.config), await seal(c.env, v.secret), masked, now(), now()).run();
  return c.json(channelOut((await c.env.DB.prepare('SELECT * FROM channel WHERE id = ?').bind(id).first<ChannelRow>())!), 201);
});

publish.post('/channels/:id/check', async (c) => {
  const ch = await c.env.DB.prepare('SELECT * FROM channel WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).first<ChannelRow>();
  if (!ch) return c.json({ error: 'Not found' }, 404);
  if (!(await allow(c.env, `chan:${c.var.workspaceId}`, 10, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  try {
    const r = await checkChannel(ch.kind, JSON.parse(ch.config_json), await unseal(c.env, ch.secret_ciphertext));
    await c.env.DB.prepare('UPDATE channel SET last_ok_at = ?, last_error = NULL WHERE id = ?').bind(now(), ch.id).run();
    return c.json({ ok: true, account: r.name ?? ch.account });
  } catch (e) {
    await c.env.DB.prepare('UPDATE channel SET last_error = ? WHERE id = ?').bind(errText(e), ch.id).run();
    return c.json({ error: errText(e) }, 400);
  }
});

publish.delete('/channels/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM channel WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return res.meta.changes ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
});

// ---------- Publish ----------

interface MediaRow { id: string; kind: string; mime: string; url: string | null; alt: string; provider: string | null; attribution: string }

/** Stock credit goes into the text when the licence asks for it and it fits. */
function withCredits(text: string, platform: PlatformId, media: MediaRow[]): string {
  const lines = media
    .filter((m) => m.kind === 'stock' && ['openverse', 'wikimedia', 'unsplash'].includes(m.provider ?? '') && !/CC0|Public domain/i.test(m.attribution))
    .map((m) => m.attribution);
  if (!lines.length) return text;
  const next = `${text.trimEnd()}\n\n${lines.join('\n')}`;
  return countFor(platform, next) <= PLATFORMS[platform].limit ? next : text;
}

publish.post('/drafts/:id/publish', async (c) => {
  const ws = c.var.workspaceId;
  const draft = await c.env.DB.prepare('SELECT id, variants_json, media_json, platforms_json FROM draft WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), ws)
    .first<{ id: string; variants_json: string; media_json: string; platforms_json: string }>();
  if (!draft) return c.json({ error: 'Not found' }, 404);
  const body: any = await c.req.json().catch(() => ({}));
  const ids = Array.isArray(body?.channelIds) ? [...new Set(body.channelIds)].filter((x): x is string => typeof x === 'string') : [];
  if (!ids.length || ids.length > 10) return c.json({ error: 'Pick up to 10 channels.' }, 400);
  const at = body?.at == null ? null : Number(body.at);
  if (at !== null && (!Number.isFinite(at) || at < now() - 60_000 || at > now() + 365 * 86_400_000)) return c.json({ error: 'Pick a time in the next year.' }, 400);
  const { results: chans } = await c.env.DB.prepare(`SELECT * FROM channel WHERE workspace_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(ws, ...ids).all<ChannelRow>();
  if (chans.length !== ids.length) return c.json({ error: 'Channel not found.' }, 400);
  const queued = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM post WHERE workspace_id = ? AND status = 'queued'").bind(ws).first<{ n: number }>();
  if ((queued?.n ?? 0) + chans.length > MAX_QUEUED) return c.json({ error: `Limit is ${MAX_QUEUED} queued posts.` }, 400);
  if (!(await allow(c.env, `pub:${ws}`, 30, 10 * 60_000))) return c.json({ error: 'Too many posts. Try again in a few minutes.' }, 429);

  const variants = JSON.parse(draft.variants_json) as Record<string, string>;
  const mediaIds = JSON.parse(draft.media_json) as string[];
  const media = mediaIds.length
    ? (await c.env.DB.prepare(`SELECT id, kind, mime, url, alt, provider, attribution FROM media WHERE workspace_id = ? AND id IN (${mediaIds.map(() => '?').join(',')})`).bind(ws, ...mediaIds).all<MediaRow>()).results
    : [];
  const t = now();
  const rows: PostRow[] = [];
  for (const ch of chans) {
    const out = channelOut(ch);
    const text = variantFor(out.platform, variants, JSON.parse(draft.platforms_json));
    if (!text) return c.json({ error: `${PLATFORMS[out.platform].name} text is empty.` }, 400);
    const limit = PLATFORMS[out.platform].limit;
    if (countFor(out.platform, text) > limit) return c.json({ error: `${PLATFORMS[out.platform].name} text is over ${limit}.` }, 400);
    rows.push({
      id: newId('po'), workspace_id: ws, draft_id: draft.id, channel_id: ch.id, platform: out.platform,
      text: withCredits(text, out.platform, media), media_json: JSON.stringify(mediaIds),
      scheduled_at: at ?? t, next_at: at ?? t, status: at === null ? 'sending' : 'queued', attempts: 0,
      result_url: null, error: null, created_at: t, updated_at: t,
    });
  }
  await c.env.DB.batch(rows.map((r) => c.env.DB.prepare(
    'INSERT INTO post (id, workspace_id, draft_id, channel_id, platform, text, media_json, scheduled_at, next_at, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
  ).bind(r.id, r.workspace_id, r.draft_id, r.channel_id, r.platform, r.text, r.media_json, r.scheduled_at, r.next_at, r.status, t, t)));
  if (at === null) for (const r of rows) await sendPost(c.env, r);
  await refreshDraftStatus(c.env, draft.id);
  const { results } = await c.env.DB.prepare(`SELECT * FROM post WHERE id IN (${rows.map(() => '?').join(',')})`).bind(...rows.map((r) => r.id)).all<PostRow>();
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
  const p = await c.env.DB.prepare(
    "UPDATE post SET status = 'sending', attempts = 0, next_at = ?, error = NULL, updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'failed' RETURNING *",
  ).bind(now(), now(), c.req.param('id'), c.var.workspaceId).first<PostRow>();
  if (!p) return c.json({ error: 'Only failed posts can be retried.' }, 400);
  await sendPost(c.env, p);
  await refreshDraftStatus(c.env, p.draft_id);
  return c.json(postOut((await c.env.DB.prepare('SELECT * FROM post WHERE id = ?').bind(p.id).first<PostRow>())!));
});

// ---------- Sending ----------

async function imagesFor(env: Env, ws: string, kind: ChannelKind, mediaIds: string[]): Promise<PublishImage[]> {
  const mode = CHANNEL_KINDS[kind].images;
  if (mode === 'none' || !mediaIds.length) return [];
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.kind, m.mime, m.url, m.alt, m.provider, b.data FROM media m LEFT JOIN media_blob b ON b.media_id = m.id
     WHERE m.workspace_id = ? AND m.id IN (${mediaIds.map(() => '?').join(',')})`,
  ).bind(ws, ...mediaIds).all<MediaRow & { data: ArrayBuffer | number[] | null }>();
  const byId = new Map(results.map((r) => [r.id, r]));
  const out: PublishImage[] = [];
  for (const id of mediaIds) {
    const m = byId.get(id);
    if (!m) continue; // deleted since queueing
    if (m.kind === 'stock' && m.url) {
      if (mode === 'url' || kind === 'telegram' || kind === 'discord') { out.push({ url: m.url, alt: m.alt }); continue; }
      if (!stockHostAllowed(m.provider as StockProviderId, m.url)) continue;
      try {
        const r = await safeFetch(m.url, { binary: true, maxBytes: 1_500_000, allowHttp: false, timeoutMs: 10_000 });
        out.push({ bytes: r.bytes, mime: r.contentType.split(';')[0] || 'image/jpeg', alt: m.alt });
      } catch { /* skip an image we can't fetch rather than fail the post */ }
    } else if (m.data && mode === 'bytes') {
      out.push({ bytes: new Uint8Array(m.data as ArrayBuffer), mime: m.mime, alt: m.alt });
    }
  }
  return out;
}

async function sendPost(env: Env, p: PostRow): Promise<'sent' | 'retry' | 'failed'> {
  const t = now();
  const ch = await env.DB.prepare('SELECT * FROM channel WHERE id = ? AND workspace_id = ?').bind(p.channel_id, p.workspace_id).first<ChannelRow>();
  if (!ch) {
    await env.DB.prepare("UPDATE post SET status = 'failed', error = 'Channel removed.', updated_at = ? WHERE id = ?").bind(t, p.id).run();
    return 'failed';
  }
  try {
    const secret = await unseal(env, ch.secret_ciphertext);
    const images = await imagesFor(env, p.workspace_id, ch.kind, JSON.parse(p.media_json));
    const r = await publishTo(ch.kind, JSON.parse(ch.config_json), secret, { id: p.id, text: p.text, images });
    await env.DB.batch([
      env.DB.prepare("UPDATE post SET status = 'sent', attempts = attempts + 1, result_url = ?, error = NULL, updated_at = ? WHERE id = ?").bind(r.url ?? null, now(), p.id),
      env.DB.prepare('UPDATE channel SET last_ok_at = ?, last_error = NULL WHERE id = ?').bind(now(), ch.id),
    ]);
    return 'sent';
  } catch (e) {
    const attempts = p.attempts + 1;
    const retry = e instanceof PublishError && e.retryable && attempts <= BACKOFF_MIN.length;
    const msg = errText(e);
    if (retry) {
      await env.DB.prepare("UPDATE post SET status = 'queued', attempts = ?, next_at = ?, error = ?, updated_at = ? WHERE id = ?")
        .bind(attempts, now() + BACKOFF_MIN[attempts - 1]! * 60_000, msg, now(), p.id).run();
      return 'retry';
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE post SET status = 'failed', attempts = ?, error = ?, updated_at = ? WHERE id = ?").bind(attempts, msg, now(), p.id),
      env.DB.prepare('UPDATE channel SET last_error = ? WHERE id = ?').bind(msg, ch.id),
    ]);
    return 'failed';
  }
}

async function refreshDraftStatus(env: Env, draftId: string) {
  const { results } = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM post WHERE draft_id = ? AND status != 'canceled' GROUP BY status").bind(draftId).all<{ status: string; n: number }>();
  const has = (s: string) => results.some((r) => r.status === s);
  const status = has('queued') || has('sending') ? 'scheduled' : has('failed') ? 'failed' : has('sent') ? 'posted' : 'draft';
  await env.DB.prepare('UPDATE draft SET status = ? WHERE id = ?').bind(status, draftId).run();
}

/** Refreshes a few private keyed sources whose last fetch is over an hour old. */
async function refreshKeyedSources(env: Env, limit: number) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM source WHERE owner_workspace_id IS NOT NULL AND kind = 'api' AND (last_fetched_at IS NULL OR last_fetched_at < ?)
     AND (fail_count < 5 OR last_fetched_at < ?) ORDER BY last_fetched_at LIMIT ?`,
  ).bind(now() - 3_600_000, now() - 6 * 3_600_000, limit).all<SourceRow>();
  for (const s of results) await recordResult(env, s.id, await fetchSource(env, s));
  return results.length;
}

/** Cron entry: every 5 minutes. Exits after one query when nothing is due. */
export async function runScheduled(env: Env) {
  const t = now();
  await env.DB.prepare("UPDATE post SET status = 'queued', updated_at = ? WHERE status = 'sending' AND updated_at < ?").bind(t, t - STUCK_MS).run();
  const { results } = await env.DB.prepare(
    `UPDATE post SET status = 'sending', updated_at = ? WHERE id IN (
       SELECT id FROM post WHERE status = 'queued' AND next_at <= ? ORDER BY next_at LIMIT ${PER_TICK}
     ) RETURNING *`,
  ).bind(t, t).all<PostRow>();
  const tally = { sent: 0, retry: 0, failed: 0, sources: 0 };
  for (const p of results) tally[await sendPost(env, p)]++;
  for (const d of new Set(results.map((p) => p.draft_id))) await refreshDraftStatus(env, d);
  tally.sources = await refreshKeyedSources(env, 2);
  return tally;
}
