import {
  CHANNEL_KINDS, chatText, countFor, PLATFORMS, postKeyboard, PublishError, publishTo, retryKeyboard, sniffImage, stockHostAllowed, publishText,
  type ChannelKind, type PlatformId, type PublishImage, type StockProviderId,
} from '@autopilot/core';
import type { Env } from '../env';
import { newId, now } from '../ids';
import { safeFetch } from './fetch';
import { fetchSource, recordResult, type SourceRow } from './sources';
import { readerGaps } from './xread';
import { appUrl, notify } from './telegram';
import { getPriorityShare, priorityFirst, priorityOrder } from './admin';
import { freshSecret, signedMediaUrl, takeSharedQuota, watchExpiry } from './oauth';

export const MAX_QUEUED = 500;
const BACKOFF_MIN = [2, 10, 30];
const STUCK_MS = 10 * 60_000;
// Free plan: 50 outside subrequests per invocation; D1 has its own 1,000 (checked live 2026-12-22). Worst post ≈ 10
// outside calls (Bluesky with 4 stock images: 4 downloads, session, 4 uploads, post) + 1 for a failure alert, so 4 posts
// + 1 keyed source (a few fetches) stay under 50. CPU is the tighter limit: one send measured 42 ms live (free limit
// 10 ms, tolerated so far), so 2 per tick (576 posts/day) until Workers Paid.
const PER_TICK = 2;
const KEYED_PER_TICK = 1;
/** Ticks with no posts to send have budget to spare: about 180 keyed checks an hour instead of 60. */
const KEYED_PER_IDLE_TICK = 3;

export interface ChannelRow {
  id: string; workspace_id: string; kind: ChannelKind; label: string; account: string; config_json: string;
  secret_ciphertext: string; secret_masked: string; last_ok_at: number | null; last_error: string | null; created_at: number;
  token_expires_at?: number | null;
}
export const channelPlatform = (r: Pick<ChannelRow, 'kind' | 'config_json'>) =>
  (CHANNEL_KINDS[r.kind].platform ?? (JSON.parse(r.config_json) as Record<string, string>).platform) as PlatformId;
export const channelOut = (r: ChannelRow) => ({
  id: r.id, kind: r.kind, label: r.label, account: r.account, config: JSON.parse(r.config_json) as Record<string, string>, masked: r.secret_masked,
  platform: channelPlatform(r), lastOkAt: r.last_ok_at, lastError: r.last_error, createdAt: r.created_at, tokenExpiresAt: r.token_expires_at ?? null,
});

export interface PostRow {
  id: string; workspace_id: string; draft_id: string; channel_id: string; platform: PlatformId; text: string; media_json: string;
  scheduled_at: number; next_at: number; status: string; attempts: number; result_url: string | null; error: string | null;
  created_at: number; updated_at: number;
}
export const postOut = (r: PostRow & { channel_label?: string; channel_kind?: string; draft_title?: string }) => ({
  id: r.id, draftId: r.draft_id, channelId: r.channel_id, platform: r.platform, text: r.text, scheduledAt: r.scheduled_at,
  status: r.status, attempts: r.attempts, resultUrl: r.result_url, error: r.error, updatedAt: r.updated_at,
  channelLabel: r.channel_label, channelKind: r.channel_kind, draftTitle: r.draft_title,
});

export const errText = (e: unknown) => (e instanceof PublishError ? e.message : 'Could not reach the service.');

export interface MediaRow { id: string; kind: string; mime: string; url: string | null; alt: string; provider: string | null; attribution: string }

/** Stock credit goes into the text when the licence asks for it and it fits. */
export function withCredits(text: string, platform: PlatformId, media: MediaRow[]): string {
  const lines = media
    .filter((m) => m.provider === 'web' || (m.kind === 'stock' && ['openverse', 'wikimedia', 'unsplash'].includes(m.provider ?? '') && !/CC0|Public domain/i.test(m.attribution)))
    .map((m) => m.attribution);
  if (!lines.length) return text;
  const next = `${text.trimEnd()}\n\n${lines.join('\n')}`;
  return countFor(platform, next) <= PLATFORMS[platform].limit ? next : text;
}

export type QueueResult = { ok: true; rows: PostRow[] } | { ok: false; error: string };

/**
 * Copies a draft's text and images into post rows for each channel. at = null means "send now" (status sending,
 * the caller sends); otherwise the post waits in the queue for the cron.
 */
export async function queueDraft(env: Env, ws: string, draftId: string, channelIds: string[], at: number | null): Promise<QueueResult> {
  // One round trip for the three reads: each D1 query costs CPU in the Worker (cron runs get 10 ms on the free plan).
  const [draftQ, chansQ, queuedQ] = await env.DB.batch([
    env.DB.prepare('SELECT id, variants_json, media_json, platforms_json FROM draft WHERE id = ? AND workspace_id = ?').bind(draftId, ws),
    env.DB.prepare(`SELECT * FROM channel WHERE workspace_id = ? AND id IN (${channelIds.map(() => '?').join(',')})`).bind(ws, ...channelIds),
    env.DB.prepare("SELECT COUNT(*) AS n FROM post WHERE workspace_id = ? AND status = 'queued'").bind(ws),
  ]);
  const draft = draftQ!.results[0] as { id: string; variants_json: string; media_json: string; platforms_json: string } | undefined;
  if (!draft) return { ok: false, error: 'Draft not found.' };
  const chans = chansQ!.results as unknown as ChannelRow[];
  if (chans.length !== channelIds.length) return { ok: false, error: 'Channel not found.' };
  const queued = queuedQ!.results[0] as { n: number } | undefined;
  if ((queued?.n ?? 0) + chans.length > MAX_QUEUED) return { ok: false, error: `Limit is ${MAX_QUEUED} queued posts.` };

  const variants = JSON.parse(draft.variants_json) as Record<string, string>;
  const mediaIds = JSON.parse(draft.media_json) as string[];
  const media = mediaIds.length
    ? (await env.DB.prepare(`SELECT id, kind, mime, url, alt, provider, attribution FROM media WHERE workspace_id = ? AND id IN (${mediaIds.map(() => '?').join(',')})`).bind(ws, ...mediaIds).all<MediaRow>()).results
    : [];
  const t = now();
  const rows: PostRow[] = [];
  for (const ch of chans) {
    const platform = channelPlatform(ch);
    if (CHANNEL_KINDS[ch.kind].needsImage && !media.length) return { ok: false, error: `${CHANNEL_KINDS[ch.kind].name} needs an image.` };
    const text = publishText(platform, variants, JSON.parse(draft.platforms_json))?.text;
    if (!text) return { ok: false, error: `${PLATFORMS[platform].name} text is empty. Write the post first.` };
    const limit = PLATFORMS[platform].limit;
    if (countFor(platform, text) > limit) return { ok: false, error: `${PLATFORMS[platform].name} text is over ${limit}.` };
    rows.push({
      id: newId('po'), workspace_id: ws, draft_id: draft.id, channel_id: ch.id, platform,
      text: withCredits(text, platform, media), media_json: JSON.stringify(mediaIds),
      scheduled_at: at ?? t, next_at: at ?? t, status: at === null ? 'sending' : 'queued', attempts: 0,
      result_url: null, error: null, created_at: t, updated_at: t,
    });
  }
  await env.DB.batch(rows.map((r) => env.DB.prepare(
    'INSERT INTO post (id, workspace_id, draft_id, channel_id, platform, text, media_json, scheduled_at, next_at, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
  ).bind(r.id, r.workspace_id, r.draft_id, r.channel_id, r.platform, r.text, r.media_json, r.scheduled_at, r.next_at, r.status, t, t)));
  return { ok: true, rows };
}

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
      if (mode === 'url' || mode === 'public' || kind === 'telegram' || kind === 'discord') { out.push({ url: m.url, alt: m.alt }); continue; }
      // 'web': a story's own picture that was too big to store. safeFetch still refuses private addresses.
      const web = m.provider === 'web';
      if (!web && !stockHostAllowed(m.provider as StockProviderId, m.url)) continue;
      try {
        const r = await safeFetch(m.url, { binary: true, maxBytes: web ? 5_000_000 : 1_500_000, allowHttp: false, timeoutMs: 10_000 });
        if (web && !(r.bytes && sniffImage(r.bytes))) continue;
        out.push({ bytes: r.bytes, mime: r.contentType.split(';')[0] || 'image/jpeg', alt: m.alt });
      } catch { /* skip an image we can't fetch rather than fail the post */ }
    } else if (m.data && mode === 'bytes') {
      out.push({ bytes: new Uint8Array(m.data as ArrayBuffer), mime: m.mime, alt: m.alt });
    } else if (m.data && mode === 'public') {
      out.push({ url: await signedMediaUrl(env, m.id, m.mime), mime: m.mime, alt: m.alt });
    }
  }
  return out;
}

/** Menu › Latest post: the newest post sent to this chat, again, as it first looked. False when there is none. */
export async function resendLatest(env: Env, workspaceIds: string[], chatId: string): Promise<boolean> {
  if (!workspaceIds.length) return false;
  const { results } = await env.DB.prepare(
    `SELECT p.*, c.kind, c.config_json FROM post p JOIN channel c ON c.id = p.channel_id
     WHERE p.workspace_id IN (${workspaceIds.map(() => '?').join(',')}) AND p.status = 'sent' AND c.kind = 'telegram' ORDER BY p.updated_at DESC LIMIT 20`,
  ).bind(...workspaceIds).all<PostRow & Pick<ChannelRow, 'kind' | 'config_json'>>();
  const p = results.find((r) => isInbox(r) && JSON.parse(r.config_json).chatId === chatId);
  if (!p) return false;
  const story = await env.DB.prepare('SELECT source_url AS url FROM draft WHERE id = ?').bind(p.draft_id).first<{ url: string | null }>();
  const text = chatText(p.text) || p.text;
  await publishTo('telegram', { chatId }, env.TG_BOT_TOKEN!, {
    id: p.id, text, images: await imagesFor(env, p.workspace_id, 'telegram', JSON.parse(p.media_json)),
    buttons: postKeyboard(p.id, p.draft_id, appUrl(env), text, story?.url),
  });
  return true;
}

/** The user's own chat with the Quilark bot: posts there carry buttons. Never on a public channel or group. */
export function isInbox(ch: Pick<ChannelRow, 'kind' | 'config_json'>) {
  if (ch.kind !== 'telegram') return false;
  const c = JSON.parse(ch.config_json) as Record<string, string>;
  return c.via === 'app' && !!c.chatId && c.chatId === c.owner;
}

export async function sendPost(env: Env, p: PostRow): Promise<'sent' | 'retry' | 'failed'> {
  const t = now();
  const ch = await env.DB.prepare('SELECT * FROM channel WHERE id = ? AND workspace_id = ?').bind(p.channel_id, p.workspace_id).first<ChannelRow>();
  if (!ch) {
    await env.DB.prepare("UPDATE post SET status = 'failed', error = 'Channel removed.', updated_at = ? WHERE id = ?").bind(t, p.id).run();
    return 'failed';
  }
  let giveBack: (() => Promise<void>) | null = null;
  try {
    giveBack = await takeSharedQuota(env, ch);
    const secret = await freshSecret(env, ch);
    const images = await imagesFor(env, p.workspace_id, ch.kind, JSON.parse(p.media_json));
    const inbox = isInbox(ch);
    const story = inbox ? await env.DB.prepare('SELECT source_url AS url FROM draft WHERE id = ?').bind(p.draft_id).first<{ url: string | null }>() : null;
    const r = await publishTo(ch.kind, JSON.parse(ch.config_json), secret, {
      id: p.id, text: inbox ? chatText(p.text) || p.text : p.text, images, ...(inbox && { buttons: postKeyboard(p.id, p.draft_id, appUrl(env), chatText(p.text) || p.text, story?.url) }),
    });
    giveBack = null;
    await env.DB.batch([
      env.DB.prepare("UPDATE post SET status = 'sent', attempts = attempts + 1, result_url = ?, error = NULL, updated_at = ? WHERE id = ?").bind(r.url ?? null, now(), p.id),
      env.DB.prepare('UPDATE channel SET last_ok_at = ?, last_error = NULL WHERE id = ?').bind(now(), ch.id),
    ]);
    return 'sent';
  } catch (e) {
    // A post that never went out doesn't count toward the shared app's daily caps.
    if (giveBack) await giveBack();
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
    await notify(env, p.workspace_id, `Post failed · ${ch.label}\n${msg}\n\n${p.text.slice(0, 300)}`, retryKeyboard(p.id));
    return 'failed';
  }
}

export async function refreshDraftStatus(env: Env, draftId: string) {
  const { results } = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM post WHERE draft_id = ? AND status != 'canceled' GROUP BY status").bind(draftId).all<{ status: string; n: number }>();
  const has = (s: string) => results.some((r) => r.status === s);
  const status = has('queued') || has('sending') ? 'scheduled' : has('failed') ? 'failed' : has('sent') ? 'posted' : 'draft';
  await env.DB.prepare('UPDATE draft SET status = ? WHERE id = ?').bind(status, draftId).run();
}

/** Puts a failed post back in line and sends it. Shared by the app and the bot's Retry button. */
export async function retryPost(env: Env, ws: string, postId: string) {
  const p = await env.DB.prepare(
    "UPDATE post SET status = 'sending', attempts = 0, next_at = ?, error = NULL, updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'failed' RETURNING *",
  ).bind(now(), now(), postId, ws).first<PostRow>();
  if (!p) return null;
  const outcome = await sendPost(env, p);
  await refreshDraftStatus(env, p.draft_id);
  return { post: p, outcome };
}

/**
 * Refreshes a few private keyed sources whose last fetch is over an hour old (longer for the unofficial X readers, which bill every check). A failed
 * one is tried again hourly, up to four times, so one bad answer doesn't cost half a day. Paused ones are skipped.
 * On a shared reader key the wait is random, 2/3 to 4/3 of the reader's gap: the milliseconds of the last check pick it,
 * so it holds still between ticks and differs each time. */
async function refreshKeyedSources(env: Env, limit: number) {
  const gaps = await readerGaps(env);
  const t = now();
  const { results } = await env.DB.prepare(
    `SELECT * FROM source WHERE owner_workspace_id IS NOT NULL AND kind = 'api'
     AND (last_fetched_at IS NULL OR last_fetched_at < CASE WHEN fail_count BETWEEN 1 AND 4 THEN ? ELSE CASE api ${gaps.map(() => 'WHEN ? THEN CASE WHEN secret_ciphertext IS NULL THEN ? - ? * (last_fetched_at % 1000) / 1000 ELSE ? END').join(' ')} ELSE ? END END)
     AND (fail_count < 5 OR last_fetched_at < ?)
     AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = source.id AND w.enabled = 1)
     ORDER BY last_fetched_at LIMIT ?`,
  ).bind(t - 3_600_000, ...gaps.flatMap((g) => [g.id, t - (g.shared * 2) / 3, (g.shared * 2) / 3, t - g.own]), t - 3_600_000, t - 6 * 3_600_000, limit).all<SourceRow>();
  if (!results.length) return 0;
  // Claim them first: if Cloudflare cuts this run after X has answered, the next tick mustn't read (and bill) them again.
  await env.DB.prepare(`UPDATE source SET last_fetched_at = ? WHERE id IN (${results.map(() => '?').join(',')})`).bind(now(), ...results.map((s) => s.id)).run();
  for (const s of results) await recordResult(env, s.id, await fetchSource(env, s));
  return results.length;
}

/** Publisher cron, every minute; priority workspaces' posts go first in the admin's share of minutes. Exits after five small queries when nothing is due. */
export async function runScheduled(env: Env) {
  const t = now();
  const first = priorityFirst(await getPriorityShare(env), t);
  await env.DB.prepare("UPDATE post SET status = 'queued', updated_at = ? WHERE status = 'sending' AND updated_at < ?").bind(t, t - STUCK_MS).run();
  const { results } = await env.DB.prepare(
    `UPDATE post SET status = 'sending', updated_at = ? WHERE id IN (
       SELECT id FROM post WHERE status = 'queued' AND next_at <= ? ORDER BY ${priorityOrder('post.workspace_id', first)}, next_at LIMIT ${PER_TICK}
     ) RETURNING *`,
  ).bind(t, t).all<PostRow>();
  const tally = { sent: 0, retry: 0, failed: 0, sources: 0, expiry: 0 };
  for (const p of results) tally[await sendPost(env, p)]++;
  // Only on idle ticks, so a busy tick keeps its subrequest budget for posts.
  if (!results.length) tally.expiry = await watchExpiry(env);
  for (const d of new Set(results.map((p) => p.draft_id))) await refreshDraftStatus(env, d);
  tally.sources = await refreshKeyedSources(env, results.length ? KEYED_PER_TICK : KEYED_PER_IDLE_TICK);
  return tally;
}
