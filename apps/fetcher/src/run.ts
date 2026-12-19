import { FeedParseError, parseApiResponse, parseFeed, parseSitemap, signIngest, type FeedItem, type NewsApi } from '@autopilot/core';
import type { NodeFetched } from './safe-fetch';

export interface DueSource {
  id: string;
  url: string;
  kind: 'rss' | 'sitemap' | 'api';
  api: NewsApi | null;
  etag: string | null;
  lastModified: string | null;
}

export interface SourceResult {
  sourceId: string;
  ok: boolean;
  error?: string;
  etag?: string;
  lastModified?: string;
  items: FeedItem[];
}

export interface Deps {
  base: string; // https://your-app.example
  secret: string;
  fetchText: (url: string, headers: Record<string, string>) => Promise<NodeFetched>;
  request: (method: 'GET' | 'POST', url: string, headers: Record<string, string>, body?: string) => Promise<{ status: number; text: string }>;
  log: (msg: string) => void;
  concurrency?: number;
  now?: () => number;
}

async function signedHeaders(d: Deps, method: 'GET' | 'POST', path: string, body: string) {
  const ts = (d.now ?? Date.now)();
  return {
    'content-type': 'application/json',
    'x-ingest-timestamp': String(ts),
    'x-ingest-signature': await signIngest(d.secret, ts, method, path, body),
  };
}

export async function fetchOne(d: Deps, s: DueSource): Promise<SourceResult> {
  const cond: Record<string, string> = {};
  if (s.etag) cond['if-none-match'] = s.etag;
  if (s.lastModified) cond['if-modified-since'] = s.lastModified;
  try {
    const r = await d.fetchText(s.url, s.kind === 'api' ? {} : cond);
    if (r.status === 304) return { sourceId: s.id, ok: true, items: [] };
    if (r.status < 200 || r.status >= 300) return { sourceId: s.id, ok: false, error: `The site answered ${r.status}.`, items: [] };
    let items: FeedItem[];
    if (s.kind === 'api') items = parseApiResponse(s.api!, JSON.parse(r.body));
    else if (s.kind === 'sitemap') items = parseSitemap(r.body);
    else items = parseFeed(r.body).items;
    return { sourceId: s.id, ok: true, items, etag: r.etag, lastModified: r.lastModified };
  } catch (e) {
    const msg = e instanceof FeedParseError ? 'This address no longer returns a feed.'
      : e instanceof SyntaxError ? 'The API sent something unexpected.'
      : (e as { code?: string }).code === 'EBLOCKED' ? 'Private address not allowed.'
      : 'Could not reach the address.';
    return { sourceId: s.id, ok: false, error: msg, items: [] };
  }
}

async function pool<T, R>(list: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      out[k] = await fn(list[k]!);
    }
  }));
  return out;
}

/** One run: ask what is due, fetch it, post results in batches. Logs counts only (Actions logs may be public). */
export async function runOnce(d: Deps) {
  const duePath = '/api/ingest/due';
  const dueRes = await d.request('GET', d.base + duePath, await signedHeaders(d, 'GET', duePath, ''));
  if (dueRes.status !== 200) throw new Error(`due list failed: ${dueRes.status}`);
  const due = (JSON.parse(dueRes.text).sources ?? []) as DueSource[];
  const results = await pool(due, d.concurrency ?? 8, (s) => fetchOne(d, s));
  let added = 0;
  const path = '/api/ingest';
  for (let i = 0; i < results.length; i += 20) {
    // Keep each POST well under the 512 KB ingest limit.
    const body = JSON.stringify({ results: results.slice(i, i + 20) });
    const res = await d.request('POST', d.base + path, await signedHeaders(d, 'POST', path, body), body);
    if (res.status !== 200) throw new Error(`ingest failed: ${res.status}`);
    added += JSON.parse(res.text).added ?? 0;
  }
  const failed = results.filter((r) => !r.ok).length;
  d.log(`sources due=${due.length} ok=${due.length - failed} failed=${failed} items_added=${added}`);
  return { due: due.length, failed, added };
}
