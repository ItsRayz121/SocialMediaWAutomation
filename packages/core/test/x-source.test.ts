import { describe, it, expect } from 'vitest';
import { xPostText, normalizeXHandle, parseXHandles, parseXTimeline, parseXUser, xIdTime, xTimelineRequest, xErrorMessage, xAccountId, xTimelineBase, xUserLookupRequest, X_PROVIDERS, type XProviderId } from '../src/index';

describe('X handles', () => {
  it('accepts @name, links and plain names; refuses the rest', () => {
    expect(normalizeXHandle('@jack')).toBe('jack');
    expect(normalizeXHandle('https://x.com/Some_One/status/123')).toBe('Some_One');
    expect(normalizeXHandle('twitter.com/@abc')).toBe('abc');
    expect(normalizeXHandle('mobile.twitter.com/abc?s=1')).toBe('abc');
    expect(normalizeXHandle('x.com/home')).toBeNull();
    expect(normalizeXHandle('way_too_long_handle_name')).toBeNull();
    expect(normalizeXHandle('bad-name')).toBeNull();
    expect(parseXHandles('@a, b\n@A  c-d')).toEqual({ handles: ['a', 'b'], bad: ['c-d'] });
  });
});

describe('X timeline', () => {
  it('builds a request that reads only newer posts', () => {
    const r = xTimelineRequest('x', 'https://api.x.com/2/users/12/tweets', 'tok', '1800000000000000000')!;
    const u = new URL(r.url);
    expect(u.searchParams.get('since_id')).toBe('1800000000000000000');
    expect(u.searchParams.get('exclude')).toBe('replies,retweets');
    expect(u.searchParams.get('expansions')).toBe('attachments.media_keys');
    expect(r.headers.authorization).toBe('Bearer tok');
    const plain = new URL(xTimelineRequest('x', 'https://api.x.com/2/users/12/tweets', 'tok', 'bad', false)!.url);
    expect(plain.searchParams.has('since_id')).toBe(false);
    expect(plain.searchParams.has('expansions')).toBe(false);
  });

  it('turns posts into items with time from the id, pictures and the newest id', () => {
    const id = '1866000000000000000';
    const { items, newestId } = parseXTimeline('x', {
      data: [
        { id, text: 'Big news &amp; more https://t.co/abc123', attachments: { media_keys: ['3_1'] } },
        { id: '1865000000000000000', text: 'x'.repeat(400) },
        { id: 'nope', text: 'skip' },
      ],
      includes: { media: [{ media_key: '3_1', type: 'photo', url: 'https://pbs.twimg.com/media/a.jpg' }] },
      meta: { newest_id: id, result_count: 2 },
    }, 'acct');
    expect(newestId).toBe(id);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ title: 'Big news & more', url: `https://x.com/acct/status/${id}`, imageUrl: 'https://pbs.twimg.com/media/a.jpg', author: '@acct', summary: '' });
    expect(items[0]!.publishedAt).toBe(xIdTime(id));
    expect(new Date(items[0]!.publishedAt!).getUTCFullYear()).toBe(2024);
    expect(items[1]!.summary.length).toBeGreaterThan(items[1]!.title.length);
    expect(parseXTimeline('x', { meta: { result_count: 0 } }, 'a')).toEqual({ items: [], newestId: null });
  });

  it('reads the user lookup and plain error words', () => {
    expect(parseXUser('x', { data: { id: '12', username: 'jack', name: 'Jack' } })).toEqual({ id: '12', username: 'jack', name: 'Jack' });
    expect(parseXUser('x', { errors: [{ title: 'Not Found Error' }] })).toBeNull();
    expect(xErrorMessage(401)).toMatch(/token/);
    expect(xErrorMessage(402)).toMatch(/credits/);
  });
});

describe('X post text', () => {
  it('uses the full long post and resolves links, dropping picture links', () => {
    const long = 'L'.repeat(500);
    expect(xPostText({ text: 'short…', note_post: { text: long } })).toBe(long);
    expect(xPostText({
      text: 'Our report: https://t.co/aaa https://t.co/bbb',
      entities: { urls: [
        { url: 'https://t.co/aaa', expanded_url: 'https://example.com/report' },
        { url: 'https://t.co/bbb', expanded_url: 'https://x.com/acct/status/1/photo/1', media_key: '3_1' },
      ] },
    })).toBe('Our report: https://example.com/report');
    expect(xPostText({ text: 'Plain https://t.co/zzz' })).toBe('Plain');
    // a quoted post's link at the end isn't in the list
    expect(xPostText({ text: 'See https://t.co/aaa https://t.co/quote', entities: { urls: [{ url: 'https://t.co/aaa', expanded_url: 'https://example.com/r' }] } })).toBe('See https://example.com/r');
  });
});

describe('TwitterAPIs timeline', () => {
  const p = (id: string, more: object = {}) => ({ id, text: `Post ${id.slice(-1)}`, ...more });
  it('keeps original posts only: no reposts, replies, seen posts or an old pinned one', () => {
    const { items, newestId } = parseXTimeline('twitterapis', { tweets: [
      p('1700000000000000001'), // pinned
      p('1866000000000000009', { is_retweet: true }),
      p('1866000000000000008', { is_retweet: null, text: 'RT @bob: hi' }),
      p('1866000000000000007', { is_reply: true }),
      p('1866000000000000006', { is_reply: null, in_reply_to_status_id: '1' }),
      p('1866000000000000005', {
        text: 'Chart https://t.co/lnk https://t.co/pic',
        entities: { urls: [{ url: 'https://t.co/lnk', expanded_url: 'https://example.com/a' }] },
        media: [{ type: 'photo', url: 'https://t.co/pic', media_url_https: 'https://pbs.twimg.com/media/b.jpg' }],
      }),
      p('1866000000000000004'),
      p('1866000000000000003'),
    ] }, 'acct', '1866000000000000003');
    expect(items.map((i) => i.title)).toEqual(['Chart https://example.com/a', 'Post 4']);
    expect(items[0]!.imageUrl).toBe('https://pbs.twimg.com/media/b.jpg');
    expect(newestId).toBe('1866000000000000009');
  });

  it('reads the lookup, account ids, and its own errors', () => {
    expect(parseXUser('twitterapis', { user: { id: '12', username: 'jack', name: 'Jack' } })).toEqual({ id: '12', username: 'jack', name: 'Jack' });
    expect(parseXUser('twitterapis', { user: null })).toBeNull();
    expect(xAccountId(xTimelineBase('x', '12'))).toBe('12');
    expect(xAccountId(xTimelineBase('twitterapis', '12'))).toBe('12');
    expect(parseXTimeline('twitterapis', { error: 'x' }, 'a').error).toBeTruthy();
    expect(xErrorMessage(402, false, 'twitterapis')).toMatch(/credits/);
    expect(xErrorMessage(403, true, 'twitterapis')).toMatch(/not found/);
  });
});

// Answers in the shape each provider's docs or OpenAPI spec give (Dec 2026).
describe('unofficial readers', () => {
  const N = '1866000000000000005', R = '1866000000000000004', T = '1866000000000000003', OLD = '1866000000000000002';
  const img = 'https://pbs.twimg.com/media/b.jpg', pic = 'https://x.com/acct/status/1866000000000000005/photo/1';
  const link = [{ url: 'https://t.co/lnk', expanded_url: 'https://example.com/a' }];
  const cases: Record<Exclude<XProviderId, 'x'>, { user: unknown; none: unknown; page: unknown; url: string; body?: unknown; keyHeader?: string }> = {
    twitterapis: {
      user: { user: { id: '12', username: 'acct', name: 'A' } }, none: { user: null }, url: 'https://api.twitterapis.com/twitter/user/tweets?user_id=12',
      page: { tweets: [{ id: N, text: 'New https://t.co/lnk https://t.co/pic', entities: { urls: link }, media: [{ url: 'https://t.co/pic', media_url_https: img }] }, { id: R, text: 'r', is_reply: true }, { id: T, text: 't', is_retweet: true }, { id: OLD, text: 'old' }] },
    },
    socialdata: {
      user: { id: 12, id_str: '12', screen_name: 'acct', name: 'A' }, none: { status: 'error', message: 'User not found' },
      url: `https://api.socialdata.tools/twitter/search?type=Latest&query=${encodeURIComponent(`from:acct -filter:replies since_id:${OLD}`)}`,
      page: { next_cursor: null, tweets: [{ id_str: N, text: null, full_text: 'New https://t.co/lnk https://t.co/pic', entities: { urls: link, media: [{ url: 'https://t.co/pic', media_url_https: img }] } }, { id_str: R, full_text: 'r', in_reply_to_status_id_str: '1' }, { id_str: T, full_text: 't', retweeted_status: { id_str: '1' } }, { id_str: OLD, full_text: 'old' }] },
    },
    tweetapi: {
      user: { data: { id: '12', username: 'acct', name: 'A', isUnavailable: false } }, none: { data: { id: '12', username: 'acct', isUnavailable: true } },
      url: 'https://api.tweetapi.com/tw-v2/user/tweets?userId=12', keyHeader: 'x-api-key',
      page: { data: [{ id: N, text: `New https://example.com/a ${pic}`, type: 'tweet', isRetweet: false, isReply: false, media: [{ id: '1', type: 'photo', url: img, thumbnailUrl: null }] }, { id: R, text: 'r', type: 'reply' }, { id: T, text: 't', type: 'retweet' }, { id: OLD, text: 'old', type: 'tweet' }] },
    },
    getxapi: {
      user: { status: 'success', data: { id: '12', userName: 'acct', name: 'A' } }, none: { status: 'success', data: { userName: 'acct', unavailable: true, reason: 'suspended' } },
      url: 'https://api.getxapi.com/twitter/user/tweets?userId=12',
      page: { tweets: [{ id: N, text: `New https://example.com/a ${pic}`, isReply: false, retweeted_tweet: null, media: [{ type: 'photo', url: img, short_url: 'https://t.co/pic' }] }, { id: R, text: 'r', isReply: true }, { id: T, text: 't', retweeted_tweet: { id: '1' } }, { id: OLD, text: 'old' }] },
    },
    twexapi: {
      user: { code: 200, data: [{ id: '12', screen_name: 'acct', name: 'A' }] }, none: { code: 200, data: [null] },
      url: 'https://api.twexapi.io/twitter/advanced_search/page', body: { searchTerms: ['from:acct'], sortBy: 'Latest' },
      page: { code: 200, data: [{ tweet_id: N, text: 'New', full_text: 'New https://example.com/a https://t.co/pic', media: [{ id: '1', type: 'photo', url: 'https://t.co/pic', media_url: img }] }, { tweet_id: R, text: 'r', in_reply_to: '1' }, { tweet_id: T, text: 't', retweeted_tweet: { tweet_id: '1' } }, { tweet_id: OLD, text: 'old' }] },
    },
  };

  it('covers every provider', () => {
    expect(X_PROVIDERS.filter((p) => p.id !== 'x').map((p) => p.id).sort()).toEqual(Object.keys(cases).sort());
  });

  for (const [id, c] of Object.entries(cases) as [Exclude<XProviderId, 'x'>, (typeof cases)['getxapi']][]) {
    it(`${id}: looks accounts up, asks with the key in a header, and keeps new original posts`, () => {
      expect(parseXUser(id, c.user)).toEqual({ id: '12', username: 'acct', name: 'A' });
      expect(parseXUser(id, c.none)).toBeNull();
      expect(parseXUser(id, {})).toBeNull();
      const base = xTimelineBase(id, '12');
      expect(xAccountId(base)).toBe('12');
      const reqs = [xTimelineRequest(id, base, 'k3y', OLD, true, 'acct')!, xUserLookupRequest(id, 'acct', 'k3y')];
      expect(reqs[0]!.url).toBe(c.url);
      expect(reqs[0]!.body ? JSON.parse(reqs[0]!.body) : undefined).toEqual(c.body);
      for (const r of reqs) {
        expect(r.headers[c.keyHeader ?? 'authorization']).toBe(c.keyHeader ? 'k3y' : 'Bearer k3y');
        expect(r.url + (r.body ?? '')).not.toContain('k3y');
        expect(new URL(r.url).protocol).toBe('https:');
      }
      const { items, newestId } = parseXTimeline(id, c.page, 'acct', OLD);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ title: 'New https://example.com/a', imageUrl: img, url: `https://x.com/acct/status/${N}` });
      expect(newestId).toBe(N);
      expect(parseXTimeline(id, { message: 'nope' }, 'acct').error).toMatch(/unexpected/);
      expect(xErrorMessage(401, false, id)).toMatch(/refused the key/);
      expect(xErrorMessage(401, true, id)).toMatch(/Quilark/);
    });
  }
});

describe('unofficial readers: found in the cross-check', () => {
  const a = '1866000000000000001', b = '1866000000000000002', c = '1866000000000000003';
  it('keeps a post a reader left out earlier for a day, and never moves the newest id back', () => {
    const late = parseXTimeline('getxapi', { tweets: [{ id: a, text: 'late' }, { id: c, text: 'seen' }] }, 'acct', c);
    expect(late.items.map((i) => i.title)).toEqual(['late']);
    expect(late.newestId).toBe(c);
    const daysAgo = (BigInt(c) - (BigInt(25 * 3_600_000) << 22n)).toString();
    expect(parseXTimeline('getxapi', { tweets: [{ id: daysAgo, text: 'old' }] }, 'acct', c)).toEqual({ items: [], newestId: c });
    expect(parseXTimeline('getxapi', { tweets: [] }, 'acct', c).newestId).toBe(c);
  });
  it('drops an out-of-order first post only on the first read; later on it is a new post', () => {
    const page = { tweets: [{ id: b, text: 'B' }, { id: c, text: 'C' }] };
    expect(parseXTimeline('getxapi', page, 'acct').items.map((i) => i.title)).toEqual(['C']);
    expect(parseXTimeline('getxapi', page, 'acct', a).items.map((i) => i.title)).toEqual(['B', 'C']);
  });
  it('takes the full TweetAPI photo, not its thumbnail', () => {
    const { items } = parseXTimeline('tweetapi', { data: [{ id: a, text: 'P', media: [{ type: 'photo', url: 'https://pbs.twimg.com/full.jpg', thumbnailUrl: 'https://pbs.twimg.com/thumb.jpg' }] }, { id: '1865000000000000001', text: 'V', media: [{ type: 'video', url: 'https://video.twimg.com/v.mp4', thumbnailUrl: 'https://pbs.twimg.com/poster.jpg' }] }] }, 'acct');
    expect(items.map((i) => i.imageUrl)).toEqual(['https://pbs.twimg.com/full.jpg', 'https://pbs.twimg.com/poster.jpg']);
  });
  it('refuses posts of a stranger who took over a renamed handle', () => {
    const page = { tweets: [{ id_str: a, full_text: 'Buy my coin', user: { id_str: '999' } }] };
    expect(parseXTimeline('socialdata', page, 'acct', null, '12')).toMatchObject({ items: [], error: expect.stringMatching(/another account/) });
    expect(parseXTimeline('socialdata', { tweets: [{ id_str: a, full_text: 'Mine', user: { id_str: '12' } }] }, 'acct', null, '12').items).toHaveLength(1);
    expect(parseXTimeline('twexapi', { data: [{ tweet_id: a, text: 'Buy my coin', user: { id: '999' } }] }, 'acct', null, '12').error).toMatch(/another account/);
  });
});
