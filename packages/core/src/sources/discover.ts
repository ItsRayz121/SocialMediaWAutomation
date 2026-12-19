import { FeedParseError, parseFeed, parseSitemap, type FeedItem } from './feed';
import { safeHttpUrl } from './text';

export interface FetchedText {
  url: string; // final URL after redirects
  body: string;
  contentType: string;
}
export type FetchText = (url: string) => Promise<FetchedText>;

export interface Discovered {
  kind: 'rss' | 'sitemap';
  url: string;
  title: string;
  items: FeedItem[];
}

export const COMMON_FEED_PATHS = ['/feed', '/rss', '/rss.xml', '/feed.xml', '/atom.xml', '/index.xml'];

export function findFeedLinks(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?alternate/i.test(tag)) continue;
    if (!/type\s*=\s*["']?application\/(rss|atom|feed)\+(xml|json)|type\s*=\s*["']?application\/json/i.test(tag)) continue;
    const href = tag.match(/href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const url = safeHttpUrl(href ? (href[2] ?? href[3] ?? href[4]) : undefined, base);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

function tryFeed(f: FetchedText): Discovered | null {
  try {
    const feed = parseFeed(f.body);
    return { kind: 'rss', url: f.url, title: feed.title, items: feed.items };
  } catch (e) {
    if (e instanceof FeedParseError) return null;
    throw e;
  }
}

async function attempt(fetchText: FetchText, url: string): Promise<FetchedText | null> {
  try {
    return await fetchText(url);
  } catch {
    return null;
  }
}

/** Paste any URL → feed. Order: the URL itself, feed links in its HTML, common paths, sitemap. At most ~8 fetches. */
export async function discoverSource(input: string, fetchText: FetchText): Promise<Discovered> {
  const first = await fetchText(input);
  const direct = tryFeed(first);
  if (direct) return direct;

  for (const link of findFeedLinks(first.body, first.url).slice(0, 3)) {
    const f = await attempt(fetchText, link);
    const d = f && tryFeed(f);
    if (d) return d;
  }

  const origin = new URL(first.url).origin;
  for (const path of COMMON_FEED_PATHS.slice(0, 3)) {
    const f = await attempt(fetchText, origin + path);
    const d = f && tryFeed(f);
    if (d) return d;
  }

  const sm = await attempt(fetchText, `${origin}/sitemap.xml`);
  if (sm) {
    try {
      const items = parseSitemap(sm.body);
      if (items.length) return { kind: 'sitemap', url: sm.url, title: new URL(origin).hostname, items };
    } catch {
      /* not a url sitemap */
    }
  }
  throw new Error('No feed found at this address.');
}
