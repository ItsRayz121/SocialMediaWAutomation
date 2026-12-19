import { describe, it, expect } from 'vitest';
import {
  toPlainText, decodeEntities, clip,
  parseFeed, parseSitemap, FeedParseError,
  findFeedLinks, discoverSource,
  matchesKeywords, itemHash,
  signIngest, verifyIngest,
  fillTemplate, searchCatalog, type CatalogSource,
  buildApiRequest, parseApiResponse,
} from '../src/index';

const RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
<title>Example &amp; Co</title>
<item>
  <title><![CDATA[Rates <b>rise</b> &mdash; again]]></title>
  <link>https://example.com/a?x=1&amp;y=2</link>
  <guid isPermaLink="false">id-1</guid>
  <description><![CDATA[<p>Hello <script>alert(1)</script>world &amp; friends</p><img src="https://cdn.example.com/i.jpg">]]></description>
  <pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate>
  <dc:creator>Jane</dc:creator>
  <media:content url="https://cdn.example.com/m.jpg" medium="image"/>
</item>
<item><title>Second</title><link>https://example.com/b</link></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title type="text">Atom site</title>
<entry><title type="html">&lt;i&gt;Fancy&lt;/i&gt; title</title>
<link rel="alternate" type="text/html" href="https://atom.example/post-1"/>
<link rel="enclosure" href="https://atom.example/file.mp3"/>
<id>tag:atom.example,2026:1</id><updated>2026-12-17T08:30:00Z</updated>
<summary>Short &amp; sweet</summary><author><name>Ann</name></author></entry>
</feed>`;

describe('text', () => {
  it('decodes named, decimal and hex entities', () => {
    expect(decodeEntities('a &amp; b &#8212; &#x2019; &nbsp;&quot;q&quot; &unknown;')).toBe('a & b — ’  "q" &unknown;');
  });
  it('strips tags, scripts and styles, collapses whitespace', () => {
    expect(toPlainText('<p>Hi <script>x()</script><style>a{}</style><b>there</b></p>\n\n<br>ok')).toBe('Hi there ok');
    expect(toPlainText('&lt;script&gt;alert(1)&lt;/script&gt; safe')).toBe('safe');
  });
  it('clips on a word boundary with an ellipsis', () => {
    expect(clip('one two three four', 10)).toBe('one two…');
    expect(clip('short', 10)).toBe('short');
  });
});

describe('parseFeed', () => {
  it('parses RSS 2.0 with CDATA, entities, media and creator', () => {
    const f = parseFeed(RSS);
    expect(f.kind).toBe('rss');
    expect(f.title).toBe('Example & Co');
    expect(f.items).toHaveLength(2);
    const a = f.items[0]!;
    expect(a.title).toBe('Rates rise — again');
    expect(a.url).toBe('https://example.com/a?x=1&y=2');
    expect(a.guid).toBe('id-1');
    expect(a.summary).toBe('Hello world & friends');
    expect(a.summary).not.toContain('<');
    expect(a.imageUrl).toBe('https://cdn.example.com/m.jpg');
    expect(a.author).toBe('Jane');
    expect(a.publishedAt).toBe(Date.parse('2026-12-18T10:00:00Z'));
  });
  it('parses Atom', () => {
    const f = parseFeed(ATOM);
    expect(f.kind).toBe('atom');
    const e = f.items[0]!;
    expect(e.title).toBe('Fancy title');
    expect(e.url).toBe('https://atom.example/post-1');
    expect(e.summary).toBe('Short & sweet');
    expect(e.author).toBe('Ann');
    expect(e.publishedAt).toBe(Date.parse('2026-12-17T08:30:00Z'));
  });
  it('parses RDF / RSS 1.0', () => {
    const f = parseFeed(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>R</title></channel><item rdf:about="https://r.example/1"><title>One</title><link>https://r.example/1</link><dc:date>2026-12-01T00:00:00Z</dc:date></item></rdf:RDF>`);
    expect(f.items[0]!.title).toBe('One');
    expect(f.items[0]!.publishedAt).toBe(Date.parse('2026-12-01T00:00:00Z'));
  });
  it('parses JSON Feed', () => {
    const f = parseFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'J', items: [{ id: '1', url: 'https://j.example/1', title: 'T', content_html: '<p>x &amp; y</p>', date_published: '2026-12-02T00:00:00Z', image: 'https://j.example/i.png' }] }));
    expect(f.kind).toBe('json');
    expect(f.items[0]).toMatchObject({ guid: '1', title: 'T', summary: 'x & y', imageUrl: 'https://j.example/i.png' });
  });
  it('drops items without title or link, ignores non-http links, caps at 30', () => {
    const many = Array.from({ length: 40 }, (_, i) => `<item><title>t${i}</title><link>https://x.example/${i}</link></item>`).join('');
    expect(parseFeed(`<rss><channel>${many}<item><title>bad</title><link>javascript:alert(1)</link></item></channel></rss>`).items).toHaveLength(30);
    const f = parseFeed(`<rss><channel><item><title>x</title><link>javascript:alert(1)</link></item><item><description>no title</description></item></channel></rss>`);
    expect(f.items).toHaveLength(0);
  });
  it('throws FeedParseError on HTML', () => {
    expect(() => parseFeed('<!doctype html><html><head></head><body>hi</body></html>')).toThrow(FeedParseError);
  });
});

describe('parseSitemap', () => {
  it('turns urls into items titled from the slug, newest first', () => {
    const items = parseSitemap(`<urlset><url><loc>https://s.example/blog/old-post</loc><lastmod>2026-01-01</lastmod></url><url><loc>https://s.example/blog/new-big-launch/</loc><lastmod>2026-12-10</lastmod></url></urlset>`);
    expect(items[0]!.title).toBe('New big launch');
    expect(items[0]!.url).toBe('https://s.example/blog/new-big-launch/');
    expect(items).toHaveLength(2);
  });
});

describe('discovery', () => {
  it('finds alternate feed links and resolves them', () => {
    const html = `<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="alternate" type="application/atom+xml" href="https://cdn.example/atom"><link rel="stylesheet" href="/s.css"></head></html>`;
    expect(findFeedLinks(html, 'https://site.example/page')).toEqual(['https://site.example/feed.xml', 'https://cdn.example/atom']);
  });
  it('discovers a feed via the page, then via common paths, then via sitemap', async () => {
    const pages: Record<string, string> = {
      'https://a.example/': `<html><head><link rel="alternate" type="application/rss+xml" href="/rss"></head></html>`,
      'https://a.example/rss': RSS,
    };
    const fetchText = async (u: string) => {
      if (pages[u]) return { url: u, body: pages[u]!, contentType: 'text/html' };
      throw new Error('404');
    };
    const r = await discoverSource('https://a.example/', fetchText);
    expect(r).toMatchObject({ kind: 'rss', url: 'https://a.example/rss', title: 'Example & Co' });
    expect(r.items.length).toBeGreaterThan(0);

    const b: Record<string, string> = { 'https://b.example/': '<html></html>', 'https://b.example/feed': ATOM };
    const r2 = await discoverSource('https://b.example/', async (u) => { if (b[u]) return { url: u, body: b[u]!, contentType: '' }; throw new Error('404'); });
    expect(r2.url).toBe('https://b.example/feed');

    const c: Record<string, string> = { 'https://c.example/': '<html></html>', 'https://c.example/sitemap.xml': '<urlset><url><loc>https://c.example/x/hello-world</loc></url></urlset>' };
    const r3 = await discoverSource('https://c.example/', async (u) => { if (c[u]) return { url: u, body: c[u]!, contentType: '' }; throw new Error('404'); });
    expect(r3.kind).toBe('sitemap');
    expect(r3.items[0]!.title).toBe('Hello world');
  });
  it('fails clearly when nothing is found', async () => {
    await expect(discoverSource('https://d.example/', async (u) => ({ url: u, body: '<html></html>', contentType: '' }))).rejects.toThrow(/No feed found/);
  });
});

describe('matchesKeywords', () => {
  const item = { title: 'Bitcoin ETF approved', summary: 'The SEC said yes' };
  it('passes everything when include is empty', () => {
    expect(matchesKeywords(item, { include: [], exclude: [] })).toBe(true);
  });
  it('needs any include word, rejects any exclude word, case-insensitive', () => {
    expect(matchesKeywords(item, { include: ['ethereum', 'etf'], exclude: [] })).toBe(true);
    expect(matchesKeywords(item, { include: ['ethereum'], exclude: [] })).toBe(false);
    expect(matchesKeywords(item, { include: [], exclude: ['sec'] })).toBe(false);
  });
  it('matches whole words, not fragments', () => {
    expect(matchesKeywords(item, { include: ['coin'], exclude: [] })).toBe(false);
    expect(matchesKeywords({ title: 'AI news', summary: '' }, { include: ['ai'], exclude: [] })).toBe(true);
    expect(matchesKeywords({ title: 'Said a thing', summary: '' }, { include: ['ai'], exclude: [] })).toBe(false);
  });
});

describe('itemHash', () => {
  it('prefers guid, then url, then title; stable', async () => {
    const a = await itemHash({ guid: 'g', url: 'u', title: 't' });
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(await itemHash({ guid: 'g', url: 'other', title: 'x' })).toBe(a);
    expect(await itemHash({ guid: '', url: 'u', title: 't' })).not.toBe(a);
  });
});

describe('ingest signing', () => {
  const secret = 'test-secret-value-xyz';
  it('verifies a fresh signature and rejects tampering and staleness', async () => {
    const ts = 1_800_000_000_000;
    const sig = await signIngest(secret, ts, 'POST', '/api/ingest', '{"a":1}');
    expect(await verifyIngest(secret, String(ts), 'POST', '/api/ingest', '{"a":1}', sig, ts + 1000)).toBe(true);
    expect(await verifyIngest(secret, String(ts), 'POST', '/api/ingest', '{"a":2}', sig, ts)).toBe(false);
    expect(await verifyIngest(secret, String(ts), 'GET', '/api/ingest', '{"a":1}', sig, ts)).toBe(false);
    expect(await verifyIngest(secret, String(ts), 'POST', '/api/ingest', '{"a":1}', sig, ts + 6 * 60_000)).toBe(false);
    expect(await verifyIngest('other', String(ts), 'POST', '/api/ingest', '{"a":1}', sig, ts)).toBe(false);
    expect(await verifyIngest(secret, 'nope', 'POST', '/api/ingest', '{"a":1}', sig, ts)).toBe(false);
  });
});

describe('catalogue', () => {
  const gn: CatalogSource = {
    id: 'google-news', name: 'Google News search', url: 'https://news.google.com/rss/search?q={query}&hl={lang}',
    kind: 'rss', topics: ['general'], lang: 'en', cost: 'free',
    params: [
      { name: 'query', label: 'Search words', pattern: '^.{1,100}$' },
      { name: 'lang', label: 'Language', pattern: '^[a-z]{2}(-[A-Z]{2})?$', default: 'en' },
    ],
  };
  const sub: CatalogSource = {
    id: 'reddit', name: 'Subreddit', url: 'https://www.reddit.com/r/{subreddit}/.rss', kind: 'rss', topics: ['community'], lang: 'en', cost: 'free',
    params: [{ name: 'subreddit', label: 'Subreddit', pattern: '^[A-Za-z0-9_]{2,21}$' }],
  };
  it('fills templates with encoded values and defaults', () => {
    expect(fillTemplate(gn, { query: 'AI & jobs' })).toBe('https://news.google.com/rss/search?q=AI%20%26%20jobs&hl=en');
  });
  it('rejects values that break the pattern (no path injection)', () => {
    expect(() => fillTemplate(sub, { subreddit: '../../evil' })).toThrow(/Subreddit/);
    expect(() => fillTemplate(gn, {})).toThrow(/Search words/);
  });
  it('searches by name and topic', () => {
    const list = [gn, sub, { ...sub, id: 'verge', name: 'The Verge', topics: ['tech'], params: undefined, url: 'https://www.theverge.com/rss/index.xml' }];
    expect(searchCatalog(list, 'verge').map((s) => s.id)).toEqual(['verge']);
    expect(searchCatalog(list, '', 'tech').map((s) => s.id)).toEqual(['verge']);
    expect(searchCatalog(list, 'GOOGLE').map((s) => s.id)).toEqual(['google-news']);
  });
});

describe('news APIs', () => {
  it('builds keyed requests with the key in the right place', () => {
    const g = buildApiRequest('guardian', 'https://content.guardianapis.com/search?q=x', 'KEY1');
    expect(g.url).toContain('api-key=KEY1');
    const n = buildApiRequest('newsapi', 'https://newsapi.org/v2/everything?q=x', 'KEY2');
    expect(n.url).not.toContain('KEY2');
    expect(n.headers['X-Api-Key']).toBe('KEY2');
    expect(buildApiRequest('gnews', 'https://gnews.io/api/v4/search?q=x', 'K3').url).toContain('apikey=K3');
    expect(buildApiRequest('newsdata', 'https://newsdata.io/api/1/latest?q=x', 'K4').url).toContain('apikey=K4');
    expect(buildApiRequest('gdelt', 'https://api.gdeltproject.org/api/v2/doc/doc?query=x', undefined).url).toBe('https://api.gdeltproject.org/api/v2/doc/doc?query=x');
  });
  it('parses each API shape into items', () => {
    expect(parseApiResponse('guardian', { response: { results: [{ id: 'a', webTitle: 'G', webUrl: 'https://g.example/1', webPublicationDate: '2026-12-01T00:00:00Z', fields: { trailText: '<b>t</b>', thumbnail: 'https://g.example/i.jpg' } }] } })[0])
      .toMatchObject({ title: 'G', url: 'https://g.example/1', summary: 't', imageUrl: 'https://g.example/i.jpg' });
    expect(parseApiResponse('newsapi', { articles: [{ title: 'N', url: 'https://n.example/1', description: 'd', urlToImage: null, publishedAt: '2026-12-01T00:00:00Z', author: 'A' }] })[0]).toMatchObject({ title: 'N', author: 'A' });
    expect(parseApiResponse('gnews', { articles: [{ title: 'Q', url: 'https://q.example/1', description: 'd', image: 'https://q.example/i.jpg', publishedAt: '2026-12-01T00:00:00Z' }] })[0]).toMatchObject({ title: 'Q' });
    expect(parseApiResponse('newsdata', { results: [{ article_id: 'z', title: 'D', link: 'https://d.example/1', description: 'x', image_url: null, pubDate: '2026-12-01 10:00:00' }] })[0]).toMatchObject({ guid: 'z', title: 'D' });
    expect(parseApiResponse('gdelt', { articles: [{ url: 'https://e.example/1', title: 'E', seendate: '20261201T101500Z', socialimage: '' }] })[0]).toMatchObject({ title: 'E', publishedAt: Date.parse('2026-12-01T10:15:00Z') });
    expect(parseApiResponse('hn', { hits: [{ objectID: '9', title: 'H', url: null, created_at: '2026-12-01T00:00:00Z', author: 'pg' }] })[0]).toMatchObject({ url: 'https://news.ycombinator.com/item?id=9', title: 'H' });
  });
  it('returns [] for unexpected shapes', () => {
    expect(parseApiResponse('newsapi', { status: 'error' })).toEqual([]);
    expect(parseApiResponse('guardian', null)).toEqual([]);
  });
});
