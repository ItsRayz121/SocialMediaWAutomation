import { clip, decodeEntities, safeHttpUrl, toPlainText } from './text';

export interface FeedItem {
  guid: string;
  title: string;
  url: string;
  summary: string;
  imageUrl?: string;
  author?: string;
  publishedAt?: number; // ms epoch
}

export interface ParsedFeed {
  kind: 'rss' | 'atom' | 'json';
  title: string;
  items: FeedItem[];
}

export class FeedParseError extends Error {
  constructor(message = 'Not a feed') {
    super(message);
    this.name = 'FeedParseError';
  }
}

export const MAX_ITEMS = 30;
export const MAX_TITLE = 300;
export const MAX_SUMMARY = 600;
/** X posts are the whole story, not a teaser: keep as much as a draft request sends to the AI. */
export const MAX_X_SUMMARY = 1500;

// Small tolerant XML helpers. Feeds are messy; a strict parser rejects too many real ones.
function unCdata(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'gi');
  const out: string[] = [];
  for (const m of xml.matchAll(re)) out.push(m[1]!);
  return out;
}

function inner(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'i');
  const m = xml.match(re);
  return m ? unCdata(m[1]!) : undefined;
}

function attr(tagSrc: string, name: string): string | undefined {
  const m = tagSrc.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[2] ?? m[3]) : undefined;
}

function openTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
  return [...xml.matchAll(re)].map((m) => m[0]);
}

function text(s: string | undefined, max: number): string {
  return s ? clip(toPlainText(s), max) : '';
}

function date(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const t = Date.parse(toPlainText(s));
  return Number.isFinite(t) ? t : undefined;
}

function firstImage(html: string | undefined, base?: string): string | undefined {
  if (!html) return undefined;
  const m = decodeEntities(html).match(/<img\b[^>]*\ssrc\s*=\s*["']([^"']+)["']/i);
  return m ? safeHttpUrl(m[1], base) : undefined;
}

function finish(items: FeedItem[]): FeedItem[] {
  return items.filter((i) => i.title && i.url).slice(0, MAX_ITEMS);
}

function parseRss(xml: string): ParsedFeed {
  const channel = inner(xml, 'channel') ?? xml;
  const head = channel.split(/<item\b/i)[0] ?? '';
  const title = text(inner(head, 'title'), MAX_TITLE);
  const items = blocks(xml, 'item').map((raw): FeedItem => {
    const link = safeHttpUrl(toPlainText(inner(raw, 'link') ?? '')) ?? safeHttpUrl(attr(openTags(raw, 'item')[0] ?? '', 'rdf:about'));
    const guid = toPlainText(inner(raw, 'guid') ?? '');
    const desc = inner(raw, 'description') ?? inner(raw, 'content:encoded') ?? '';
    const media = [...openTags(raw, 'media:content'), ...openTags(raw, 'media:thumbnail'), ...openTags(raw, 'enclosure')]
      .find((t) => !/\stype\s*=\s*["'](audio|video)/i.test(t) && !/medium\s*=\s*["'](audio|video)/i.test(t));
    return {
      guid: clip(guid || link || '', 500),
      title: text(inner(raw, 'title'), MAX_TITLE),
      url: link ?? '',
      summary: text(desc, MAX_SUMMARY),
      imageUrl: safeHttpUrl(media ? attr(media, 'url') : undefined) ?? firstImage(unCdata(desc)) ?? firstImage(inner(raw, 'content:encoded')),
      author: text(inner(raw, 'dc:creator') ?? inner(raw, 'author'), 120) || undefined,
      publishedAt: date(inner(raw, 'pubDate') ?? inner(raw, 'dc:date') ?? inner(raw, 'published')),
    };
  });
  return { kind: 'rss', title, items: finish(items) };
}

function parseAtom(xml: string): ParsedFeed {
  const head = xml.split(/<entry\b/i)[0] ?? '';
  const title = text(inner(head, 'title'), MAX_TITLE);
  const items = blocks(xml, 'entry').map((raw): FeedItem => {
    const links = openTags(raw, 'link');
    const alt = links.find((l) => !attr(l, 'rel') || attr(l, 'rel') === 'alternate') ?? links[0];
    const url = safeHttpUrl(alt ? attr(alt, 'href') : undefined) ?? '';
    const content = inner(raw, 'summary') ?? inner(raw, 'content') ?? '';
    const mediaThumb = openTags(raw, 'media:thumbnail')[0];
    return {
      guid: clip(toPlainText(inner(raw, 'id') ?? '') || url, 500),
      title: text(inner(raw, 'title'), MAX_TITLE),
      url,
      summary: text(content, MAX_SUMMARY),
      imageUrl: safeHttpUrl(mediaThumb ? attr(mediaThumb, 'url') : undefined) ?? firstImage(inner(raw, 'content')),
      author: text(inner(inner(raw, 'author') ?? '', 'name'), 120) || undefined,
      publishedAt: date(inner(raw, 'published') ?? inner(raw, 'updated')),
    };
  });
  return { kind: 'atom', title, items: finish(items) };
}

function parseJsonFeed(body: string): ParsedFeed {
  let j: any;
  try {
    j = JSON.parse(body);
  } catch {
    throw new FeedParseError();
  }
  if (!j || typeof j !== 'object' || typeof j.version !== 'string' || !j.version.includes('jsonfeed') || !Array.isArray(j.items)) {
    throw new FeedParseError();
  }
  const items = (j.items as any[]).map((i): FeedItem => {
    const url = safeHttpUrl(typeof i.url === 'string' ? i.url : undefined) ?? '';
    return {
      guid: clip(String(i.id ?? url), 500),
      title: text(typeof i.title === 'string' ? i.title : '', MAX_TITLE),
      url,
      summary: text(i.summary ?? i.content_text ?? i.content_html ?? '', MAX_SUMMARY),
      imageUrl: safeHttpUrl(i.image ?? i.banner_image),
      author: text(i.authors?.[0]?.name ?? i.author?.name, 120) || undefined,
      publishedAt: date(i.date_published ?? i.date_modified),
    };
  });
  return { kind: 'json', title: text(String(j.title ?? ''), MAX_TITLE), items: finish(items) };
}

export function parseFeed(body: string): ParsedFeed {
  const head = body.slice(0, 2000).replace(/^﻿/, '').trimStart();
  if (head.startsWith('{')) return parseJsonFeed(body);
  if (/<rss\b/i.test(head) || /<rdf:RDF\b/i.test(head) || (/<channel\b/i.test(body) && /<item\b/i.test(body))) return parseRss(body);
  if (/<feed\b/i.test(head)) return parseAtom(body);
  throw new FeedParseError();
}

function slugTitle(url: string): string {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    const slug = decodeURIComponent(parts[parts.length - 1] ?? new URL(url).hostname).replace(/\.[a-z]{2,5}$/i, '');
    const words = slug.replace(/[-_+]+/g, ' ').trim();
    return words ? words[0]!.toUpperCase() + words.slice(1) : url;
  } catch {
    return url;
  }
}

/** Sitemap → items (title from the URL slug). Newest first when lastmod exists. */
export function parseSitemap(xml: string): FeedItem[] {
  if (!/<urlset\b/i.test(xml)) throw new FeedParseError('Not a sitemap');
  const items = blocks(xml, 'url').map((raw): FeedItem => {
    const url = safeHttpUrl(toPlainText(inner(raw, 'loc') ?? '')) ?? '';
    return { guid: url, title: clip(slugTitle(url), MAX_TITLE), url, summary: '', publishedAt: date(inner(raw, 'lastmod')) };
  });
  items.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return finish(items);
}
