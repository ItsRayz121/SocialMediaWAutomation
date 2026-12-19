import {
  buildApiRequest, clip, FeedParseError, itemHash, MAX_ITEMS, MAX_SUMMARY, MAX_TITLE, parseApiResponse, parseFeed,
  parseSitemap, redact, safeHttpUrl, toPlainText, type FeedItem, type NewsApi,
} from '@autopilot/core';
import type { Env } from '../env';
import { newId, now } from '../ids';
import { FetchError, safeFetch } from './fetch';
import { unseal } from './vault';

export interface SourceRow {
  id: string;
  url: string;
  kind: 'rss' | 'sitemap' | 'api';
  api: NewsApi | null;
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
    summary: typeof raw.summary === 'string' ? clip(toPlainText(raw.summary), MAX_SUMMARY) : '',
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
    : env.DB.prepare('UPDATE source SET last_fetched_at = ?, last_ok = 0, last_error = ?, fail_count = fail_count + 1 WHERE id = ?')
        .bind(t, clip(r.error ?? 'Fetch failed', 200), sourceId);
  const items = r.ok ? r.items.map(cleanItem).filter((i): i is FeedItem => !!i).slice(0, MAX_ITEMS) : [];
  const inserts = await Promise.all(items.map(async (i) => {
    const published = i.publishedAt;
    const sortAt = published && published < t ? published : t;
    return env.DB.prepare(
      `INSERT OR IGNORE INTO item (id, source_id, hash, title, url, summary, image_url, author, published_at, sort_at, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(newId('it'), sourceId, await itemHash(i), i.title, i.url, i.summary, i.imageUrl ?? null, i.author ?? null, published ?? null, sortAt, t);
  }));
  const results = await env.DB.batch([health, ...inserts]);
  return results.slice(1).reduce((n, res) => n + (res.meta?.changes ?? 0), 0);
}

export function pruneOldItems(env: Env) {
  return env.DB.prepare(
    `DELETE FROM item WHERE fetched_at < ? AND NOT EXISTS (SELECT 1 FROM item_state s WHERE s.item_id = item.id AND s.state = 'saved')`,
  ).bind(now() - PRUNE_AFTER_MS).run();
}

/** Worker-side fetch of one source (refresh button, keyed APIs). */
export async function fetchSource(env: Env, s: SourceRow): Promise<FetchResult> {
  let secret: string | undefined;
  try {
    if (s.kind === 'api') {
      secret = s.secret_ciphertext ? await unseal(env, s.secret_ciphertext) : undefined;
      const req = buildApiRequest(s.api!, s.url, secret);
      const res = await safeFetch(req.url, { headers: req.headers, allowHttp: false });
      let json: unknown;
      try {
        json = JSON.parse(res.body);
      } catch {
        return { ok: false, error: 'The API sent something unexpected.', items: [] };
      }
      return { ok: true, items: parseApiResponse(s.api!, json) };
    }
    const cond: Record<string, string> = {};
    if (s.etag) cond['if-none-match'] = s.etag;
    if (s.last_modified) cond['if-modified-since'] = s.last_modified;
    const res = await safeFetch(s.url, { headers: cond });
    if (res.status === 304) return { ok: true, notModified: true, items: [] };
    const items = s.kind === 'sitemap' ? parseSitemap(res.body) : parseFeed(res.body).items;
    return { ok: true, items, etag: res.etag, lastModified: res.lastModified };
  } catch (e) {
    const msg = e instanceof FetchError ? e.message : e instanceof FeedParseError ? 'This address no longer returns a feed.' : 'Fetch failed.';
    return { ok: false, error: secret ? redact(msg, [secret]) : msg, items: [] };
  }
}
