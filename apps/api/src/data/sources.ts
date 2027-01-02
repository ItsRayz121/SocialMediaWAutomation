import {
  buildApiRequest, clip, FeedParseError, itemHash, MAX_ITEMS, MAX_SUMMARY, MAX_TITLE, MAX_X_SUMMARY, parseApiResponse, parseFeed,
  isXProvider, parseSitemap, parseXTimeline, redact, safeHttpUrl, toPlainText, xAccountId, xErrorMessage, xProviderName, xTimelineRequest, type FeedItem,
  type NewsApi, type XProviderId,
} from '@autopilot/core';
import type { Env } from '../env';
import { newId, now } from '../ids';
import { FetchError, safeFetch } from './fetch';
import { unseal } from './vault';
import { errorUnbilled, sharedXReadRow, takeReadQuota } from './xread';

export interface SourceRow {
  id: string;
  url: string;
  kind: 'rss' | 'sitemap' | 'api';
  api: NewsApi | XProviderId | null;
  catalog_id: string | null;
  title: string;
  owner_workspace_id: string | null;
  secret_ciphertext: string | null;
  secret_masked: string | null;
  etag: string | null;
  last_modified: string | null;
  last_fetched_at: number | null;
  last_ok: number | null;
  last_error: string | null;
  fail_count: number;
}

export interface FetchResult {
  ok: boolean;
  error?: string;
  etag?: string;
  lastModified?: string;
  notModified?: boolean;
  /** Nothing was asked (shared X reading is off or used up): shown on the source, but not one of its failures. */
  skipped?: boolean;
  /** X answered without anything it bills for. */
  unbilled?: boolean;
  items: FeedItem[];
}

const PRUNE_AFTER_MS = 30 * 24 * 3600_000;

/** Defense in depth: whatever the fetcher sends, items are re-cleaned here. */
export function cleanItem(raw: any): FeedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const url = safeHttpUrl(typeof raw.url === 'string' ? raw.url : undefined);
  const title = typeof raw.title === 'string' ? clip(toPlainText(raw.title), MAX_TITLE) : '';
  if (!url || !title) return null;
  const at = Number(raw.publishedAt);
  return {
    guid: typeof raw.guid === 'string' ? raw.guid.slice(0, 500) : url,
    title,
    url,
    summary: typeof raw.summary === 'string' ? clip(toPlainText(raw.summary), url.startsWith('https://x.com/') ? MAX_X_SUMMARY : MAX_SUMMARY) : '',
    imageUrl: safeHttpUrl(typeof raw.imageUrl === 'string' ? raw.imageUrl : undefined),
    author: typeof raw.author === 'string' ? clip(toPlainText(raw.author), 120) || undefined : undefined,
    publishedAt: Number.isFinite(at) && at > 0 ? at : undefined,
  };
}

/** Store one fetch result: health on the source, new items deduped by hash. Returns rows added. */
export async function recordResult(env: Env, sourceId: string, r: FetchResult): Promise<number> {
  const t = now();
  const health = r.ok
    ? env.DB.prepare('UPDATE source SET last_fetched_at = ?, last_ok = 1, last_error = NULL, fail_count = 0, etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified) WHERE id = ?')
        .bind(t, r.etag ?? null, r.lastModified ?? null, sourceId)
    : env.DB.prepare('UPDATE source SET last_fetched_at = ?, last_ok = 0, last_error = ?, fail_count = fail_count + ? WHERE id = ?')
        .bind(t, clip(r.error ?? 'Fetch failed', 200), r.skipped ? 0 : 1, sourceId);
  const inserts = r.ok ? await itemInserts(env, sourceId, r.items, t) : [];
  const results = await env.DB.batch([health, ...inserts]);
  return results.slice(1).reduce((n, res) => n + (res.meta?.changes ?? 0), 0);
}

/** Items that came outside a check (an X alert): the source's check time, health and last seen id stay as they are. */
export async function addItems(env: Env, sourceId: string, items: FeedItem[]): Promise<number> {
  const inserts = await itemInserts(env, sourceId, items, now());
  return inserts.length ? (await env.DB.batch(inserts)).reduce((n, res) => n + (res.meta?.changes ?? 0), 0) : 0;
}

function itemInserts(env: Env, sourceId: string, raw: FeedItem[], t: number) {
  const items = raw.map(cleanItem).filter((i): i is FeedItem => !!i).slice(0, MAX_ITEMS);
  return Promise.all(items.map(async (i) => {
    const published = i.publishedAt;
    const sortAt = published && published < t ? published : t;
    return env.DB.prepare(
      `INSERT OR IGNORE INTO item (id, source_id, hash, title, url, summary, image_url, author, published_at, sort_at, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(newId('it'), sourceId, await itemHash(i), i.title, i.url, i.summary, i.imageUrl ?? null, i.author ?? null, published ?? null, sortAt, t);
  }));
}

export function pruneOldItems(env: Env) {
  return env.DB.prepare(
    `DELETE FROM item WHERE fetched_at < ? AND NOT EXISTS (SELECT 1 FROM item_state s WHERE s.item_id = item.id AND s.state = 'saved')`,
  ).bind(now() - PRUNE_AFTER_MS).run();
}

/** Must match the fourth entry of triggers.crons in wrangler.jsonc. */
export const FEED_CRON = '4,9,14,19,24,29,34,39,44,49,54,59 * * * *';
const OVERDUE_MS = 55 * 60_000;
// Parsing is CPU work and the free plan allows 10 ms a run, so big feeds stay with the GitHub fetcher.
const GAP_MAX_BYTES = 300_000;

/**
 * GitHub starts the hourly fetch hours late, so this reads one overdue shared source every 5 minutes. It has a cron
 * of its own: running out of CPU here can't stop a post. A failure isn't recorded, as the GitHub fetcher may still
 * reach a site that refuses us; the random pick keeps one such site from blocking the rest.
 */
export async function fillFeedGap(env: Env): Promise<number> {
  const s = await env.DB.prepare(
    `SELECT s.* FROM source s WHERE s.owner_workspace_id IS NULL AND s.kind != 'api' AND s.fail_count < 5 AND s.last_fetched_at < ?
       AND EXISTS (SELECT 1 FROM workspace_source w WHERE w.source_id = s.id AND w.enabled = 1) ORDER BY RANDOM() LIMIT 1`,
  ).bind(now() - OVERDUE_MS).first<SourceRow>();
  if (!s) return 0;
  const r = await fetchSource(env, s, GAP_MAX_BYTES);
  return r.ok ? recordResult(env, s.id, r) : 0;
}

/** Worker-side fetch of one source (refresh button, keyed APIs). */
export async function fetchSource(env: Env, s: SourceRow, maxBytes?: number): Promise<FetchResult> {
  let secret: string | undefined;
  // Set when this X read drew on the shared token's daily caps: handed back when X answered with nothing it bills.
  let releaseRead: (() => Promise<void>) | null = null;
  try {
    if (s.kind === 'api' && isXProvider(s.api)) {
      if (s.secret_ciphertext) {
        // The source has its own token: it bills the user's own X app, no shared caps.
        secret = await unseal(env, s.secret_ciphertext);
      } else {
        // No own token: read through the admin's shared token, inside its daily caps.
        const shared = await sharedXReadRow(env, s.api);
        if (!shared?.enabled) return { ok: false, skipped: true, error: 'Shared X reading is off. Add your own X token in Edit.', items: [] };
        secret = await unseal(env, shared.ciphertext);
        const q = await takeReadQuota(env, s.api, s.owner_workspace_id!, shared);
        if (!q.ok) return { ok: false, skipped: true, error: q.error, items: [] };
        releaseRead = q.refund;
      }
      const r = await fetchX(s, s.api, secret);
      if (r.unbilled && releaseRead) await releaseRead();
      return r;
    }
    if (s.kind === 'api') {
      secret = s.secret_ciphertext ? await unseal(env, s.secret_ciphertext) : undefined;
      const req = buildApiRequest(s.api as NewsApi, s.url, secret);
      const res = await safeFetch(req.url, { headers: req.headers, allowHttp: false });
      let json: unknown;
      try {
        json = JSON.parse(res.body);
      } catch {
        return { ok: false, error: 'The API sent something unexpected.', items: [] };
      }
      return { ok: true, items: parseApiResponse(s.api as NewsApi, json) };
    }
    const cond: Record<string, string> = {};
    if (s.etag) cond['if-none-match'] = s.etag;
    if (s.last_modified) cond['if-modified-since'] = s.last_modified;
    const res = await safeFetch(s.url, { headers: cond, maxBytes });
    if (res.status === 304) return { ok: true, notModified: true, items: [] };
    const items = s.kind === 'sitemap' ? parseSitemap(res.body) : parseFeed(res.body).items;
    return { ok: true, items, etag: res.etag, lastModified: res.lastModified };
  } catch (e) {
    // Most error answers aren't billed. A timeout or a cut-off answer may be, so it keeps its slot.
    if (releaseRead && isXProvider(s.api) && e instanceof FetchError && errorUnbilled(s.api, e.status)) await releaseRead();
    const xMsg = s.kind === 'api' && isXProvider(s.api) ? xFetchError(e, !s.secret_ciphertext, s.api) : null;
    const msg = xMsg ? xMsg : e instanceof FetchError ? e.message : e instanceof FeedParseError ? 'This address no longer returns a feed.' : 'Fetch failed.';
    return { ok: false, error: secret ? redact(msg, [secret]) : msg, items: [] };
  }
}

/** The handle shown in post links: the source title is "@name". */
const xHandle = (s: SourceRow) => s.title.replace(/^@/, '');

/**
 * One X account check. The newest post id is kept in `etag` (recordResult writes it only on success), so the next
 * check asks for newer posts only. On a 400 it tries without the extra fields (in case X renamed them); if that
 * fails too, since_id is the likely cause, so it tries without it, extra fields first. Items are deduped, so a check
 * without since_id adds no repeats. Failed calls return no posts, so X doesn't bill them.
 */
async function fetchX(s: SourceRow, provider: XProviderId, key: string): Promise<FetchResult> {
  const tries: [string | null, boolean][] = [[s.etag, true], [s.etag, false]];
  if (s.etag && provider === 'x') tries.push([null, true], [null, false]);
  let res;
  for (let i = 0; ; i++) {
    const req = xTimelineRequest(provider, s.url, key, tries[i]![0], tries[i]![1], xHandle(s));
    try {
      if (!req) throw new FetchError(`${xProviderName(provider)} answered 400.`, 400);
      res = await safeFetch(req.url, { ...req, allowHttp: false, redirects: false });
      break;
    } catch (e) {
      if (!(e instanceof FetchError) || (e.status !== 400 && !(provider !== 'x' && e.status === 422)) || i === tries.length - 1) throw e;
    }
  }
  let json: any;
  try {
    json = JSON.parse(res.body);
  } catch {
    return { ok: false, error: `${xProviderName(provider)} sent something unexpected.`, items: [] };
  }
  const { items, newestId, error } = parseXTimeline(provider, json, xHandle(s), s.etag, xAccountId(s.url));
  // The unofficial readers can bill every answer, empty ones too.
  const unbilled = provider === 'x' && !(Array.isArray(json?.data) && json.data.length);
  if (error) return { ok: false, error, unbilled, items: [] };
  return { ok: true, items, unbilled, etag: newestId ?? undefined };
}

/** FetchError text for X sources: plain words instead of "The site answered 401." */
function xFetchError(e: unknown, shared: boolean, provider: XProviderId): string | null {
  return e instanceof FetchError && e.status ? xErrorMessage(e.status, shared, provider) : null;
}
