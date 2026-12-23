import { describe, it, expect } from 'vitest';
import { xPostText, normalizeXHandle, parseXHandles, parseXTimeline, parseXUser, xIdTime, xTimelineRequest, xErrorMessage } from '../src/index';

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
    const r = xTimelineRequest('x', 'https://api.x.com/2/users/12/tweets', 'tok', '1800000000000000000');
    const u = new URL(r.url);
    expect(u.searchParams.get('since_id')).toBe('1800000000000000000');
    expect(u.searchParams.get('exclude')).toBe('replies,retweets');
    expect(u.searchParams.get('expansions')).toBe('attachments.media_keys');
    expect(r.headers.authorization).toBe('Bearer tok');
    const plain = new URL(xTimelineRequest('x', 'https://api.x.com/2/users/12/tweets', 'tok', 'bad', false).url);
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
  });
});
