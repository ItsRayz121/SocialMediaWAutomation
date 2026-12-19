import type { NewsApi } from './catalog';
import { MAX_ITEMS, MAX_SUMMARY, MAX_TITLE, type FeedItem } from './feed';
import { clip, safeHttpUrl, toPlainText } from './text';

export interface ApiRequest {
  url: string;
  headers: Record<string, string>;
}

function withParam(url: string, k: string, v: string) {
  const u = new URL(url);
  u.searchParams.set(k, v);
  return u.toString();
}

/** Adds the user's key where each API expects it. Formats checked Dec 2026; verify against provider docs. */
export function buildApiRequest(api: NewsApi, url: string, key: string | undefined): ApiRequest {
  const headers: Record<string, string> = { accept: 'application/json' };
  switch (api) {
    case 'guardian': return { url: withParam(url, 'api-key', key ?? ''), headers };
    case 'newsapi': return { url, headers: { ...headers, 'X-Api-Key': key ?? '' } };
    case 'gnews': return { url: withParam(url, 'apikey', key ?? ''), headers };
    case 'newsdata': return { url: withParam(url, 'apikey', key ?? ''), headers };
    case 'gdelt':
    case 'hn': return { url, headers };
  }
}

const t = (s: unknown, max: number) => (typeof s === 'string' ? clip(toPlainText(s), max) : '');
const d = (s: unknown) => {
  if (typeof s !== 'string') return undefined;
  const v = Date.parse(s.includes(' ') && !s.includes('T') ? `${s.replace(' ', 'T')}Z` : s);
  return Number.isFinite(v) ? v : undefined;
};
const gdeltDate = (s: unknown) => {
  if (typeof s !== 'string') return undefined;
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : undefined;
};

function item(o: { guid?: unknown; title: unknown; url: unknown; summary?: unknown; image?: unknown; author?: unknown; at?: number }): FeedItem {
  const url = safeHttpUrl(typeof o.url === 'string' ? o.url : undefined) ?? '';
  return {
    guid: clip(String(o.guid ?? url), 500),
    title: t(o.title, MAX_TITLE),
    url,
    summary: t(o.summary, MAX_SUMMARY),
    imageUrl: safeHttpUrl(typeof o.image === 'string' ? o.image : undefined),
    author: t(o.author, 120) || undefined,
    publishedAt: o.at,
  };
}

function list(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

export function parseApiResponse(api: NewsApi, j: any): FeedItem[] {
  if (!j || typeof j !== 'object') return [];
  let out: FeedItem[];
  switch (api) {
    case 'guardian':
      out = list(j.response?.results).map((r) => item({ guid: r.id, title: r.webTitle, url: r.webUrl, summary: r.fields?.trailText, image: r.fields?.thumbnail, at: d(r.webPublicationDate) }));
      break;
    case 'newsapi':
      out = list(j.articles).map((r) => item({ title: r.title, url: r.url, summary: r.description, image: r.urlToImage, author: r.author, at: d(r.publishedAt) }));
      break;
    case 'gnews':
      out = list(j.articles).map((r) => item({ title: r.title, url: r.url, summary: r.description, image: r.image, at: d(r.publishedAt) }));
      break;
    case 'newsdata':
      out = list(j.results).map((r) => item({ guid: r.article_id, title: r.title, url: r.link, summary: r.description, image: r.image_url, at: d(r.pubDate) }));
      break;
    case 'gdelt':
      out = list(j.articles).map((r) => item({ title: r.title, url: r.url, image: r.socialimage || undefined, at: gdeltDate(r.seendate) }));
      break;
    case 'hn':
      out = list(j.hits).map((r) => item({ guid: r.objectID, title: r.title, url: r.url || `https://news.ycombinator.com/item?id=${encodeURIComponent(String(r.objectID))}`, author: r.author, at: d(r.created_at) }));
      break;
  }
  return out.filter((i) => i.title && i.url).slice(0, MAX_ITEMS);
}
