/**
 * Unofficial ways to read an X account (none is run by, or affiliated with, X). Each entry holds only what differs:
 * the requests and where the fields are. Paths and names come from each provider's own docs or OpenAPI spec
 * (Dec 2026). They need just an API key: never send them an X login or cookies.
 */
export type XReaderId = 'twitterapis' | 'socialdata' | 'tweetapi' | 'getxapi' | 'twexapi';

export interface XRequest {
  url: string;
  headers: Record<string, string>;
  method?: 'POST';
  body?: string;
}

/** A post in one shape for all readers. `skip`: a repost or a reply. `links`: t.co links in the text and what they stand for. */
export interface RawPost {
  id: unknown;
  text: unknown;
  skip: boolean;
  links: { url?: unknown; expanded_url?: unknown; media_key?: string }[];
  images: unknown[];
  /** The poster's account id, for readers that search by @name (see parseXTimeline). */
  author?: unknown;
}

export interface XReader {
  user(handle: string, key: string): XRequest;
  /** The part of a lookup answer that holds { id, username, name }, or null when there is no such account. */
  parseUser(j: any): { id: unknown; username: unknown; name: unknown } | null;
  /** Stored as the source's URL. Always holds the account id (see xAccountId). */
  base(userId: string): string;
  timeline(a: { base: string; key: string; username: string; sinceId: string | null }): XRequest;
  /** Another way to ask, tried when the provider refuses the first one as a bad request. */
  fallback?(a: { base: string; key: string; username: string }): XRequest;
  /** The posts in an answer; null when it isn't the expected shape. */
  posts(j: any): unknown[] | null;
  post(p: any): RawPost;
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const bearer = (key: string) => ({ accept: 'application/json', authorization: `Bearer ${key}` });
const get = (url: string, key: string): XRequest => ({ url, headers: bearer(key) });
const post = (url: string, key: string, body: unknown): XRequest => ({
  url, method: 'POST', headers: { ...bearer(key), 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const arrayOr = (v: unknown) => (Array.isArray(v) ? v : null);
const enc = encodeURIComponent;

const TWITTERAPIS = 'https://api.twitterapis.com/twitter';
const SOCIALDATA = 'https://api.socialdata.tools/twitter';
const TWEETAPI = 'https://api.tweetapi.com/tw-v2';
const GETXAPI = 'https://api.getxapi.com/twitter';
const TWEXAPI = 'https://api.twexapi.io/twitter';

export const X_READERS: Record<XReaderId, XReader> = {
  twitterapis: {
    user: (h, key) => get(`${TWITTERAPIS}/user/info?username=${enc(h)}`, key),
    parseUser: (j) => j?.user ?? null,
    base: (id) => `${TWITTERAPIS}/user/tweets?user_id=${id}`,
    timeline: (a) => get(a.base, a.key),
    // The docs say user_id works alone but also mark username as required.
    fallback: (a) => get(`${TWITTERAPIS}/user/tweets?username=${enc(a.username)}`, a.key),
    posts: (j) => arrayOr(j?.tweets),
    post: (p) => {
      const media = list(p.media ?? p.extended_entities?.media);
      return {
        id: p.id, text: p.text, skip: !!(p.is_retweet || p.retweeted_tweet || p.is_reply || p.in_reply_to_status_id),
        links: [...media.map((m) => ({ url: m?.url, media_key: 'media' })), ...list(p.entities?.urls)], images: media.map((m) => m?.media_url_https),
      };
    },
  },
  // Bills per post returned, so it searches with since_id (documented) and pays for new posts only.
  socialdata: {
    user: (h, key) => get(`${SOCIALDATA}/user/${enc(h)}`, key),
    parseUser: (j) => (j?.id_str ? { id: j.id_str, username: j.screen_name, name: j.name } : null),
    base: (id) => `${SOCIALDATA}/user/${id}/tweets`,
    timeline: (a) => get(`${SOCIALDATA}/search?type=Latest&query=${enc(`from:${a.username} -filter:replies${a.sinceId ? ` since_id:${a.sinceId}` : ''}`)}`, a.key),
    fallback: (a) => get(a.base, a.key),
    posts: (j) => arrayOr(j?.tweets),
    post: (p) => {
      // The docs show no post with a picture; these are the places X itself uses.
      const media = list(p.extended_entities?.media ?? p.entities?.media);
      return {
        id: p.id_str, author: p.user?.id_str, text: p.full_text ?? p.text, skip: !!(p.retweeted_status || p.in_reply_to_status_id_str),
        links: [...media.map((m) => ({ url: m?.url, media_key: 'media' })), ...list(p.entities?.urls)], images: media.map((m) => m?.media_url_https),
      };
    },
  },
  tweetapi: {
    user: (h, key) => ({ url: `${TWEETAPI}/user/by-username?username=${enc(h)}`, headers: { accept: 'application/json', 'x-api-key': key } }),
    parseUser: (j) => (j?.data && !j.data.isUnavailable ? j.data : null),
    base: (id) => `${TWEETAPI}/user/tweets?userId=${id}`,
    timeline: (a) => ({ url: a.base, headers: { accept: 'application/json', 'x-api-key': a.key } }),
    posts: (j) => arrayOr(j?.data),
    // `text` is the full post with its links already expanded.
    post: (p) => ({
      id: p.id, text: p.text, skip: !!(p.isRetweet || p.retweetedTweet || p.isReply || p.replyTo || p.type === 'retweet' || p.type === 'reply'),
      links: [], images: list(p.media).map((m) => (m?.type === 'photo' ? m.url : m?.thumbnailUrl)),
    }),
  },
  getxapi: {
    user: (h, key) => get(`${GETXAPI}/user/info?userName=${enc(h)}`, key),
    // A suspended account answers 200 with `unavailable` instead of a profile.
    parseUser: (j) => (j?.data && !j.data.unavailable ? { id: j.data.id, username: j.data.userName, name: j.data.name } : null),
    base: (id) => `${GETXAPI}/user/tweets?userId=${id}`,
    timeline: (a) => get(a.base, a.key),
    posts: (j) => arrayOr(j?.tweets),
    post: (p) => ({
      id: p.id, text: p.text, skip: !!(p.retweeted_tweet || p.isReply || p.inReplyToId),
      links: list(p.media).map((m) => ({ url: m?.short_url, media_key: 'media' })), images: list(p.media).map((m) => m?.url),
    }),
  },
  // Its cheaper timeline call leaves out pictures, links and which posts are reposts, so this uses search.
  twexapi: {
    user: (h, key) => post(`${TWEXAPI}/users`, key, [h]),
    parseUser: (j) => {
      const u = list(j?.data ?? j)[0];
      return u ? { id: u.id, username: u.screen_name, name: u.name } : null;
    },
    base: (id) => `${TWEXAPI}/advanced_search/page#${id}`,
    timeline: (a) => post(`${TWEXAPI}/advanced_search/page`, a.key, { searchTerms: [`from:${a.username}`], sortBy: 'Latest' }),
    posts: (j) => arrayOr(j?.data),
    post: (p) => ({
      id: p.tweet_id ?? p.id, author: p.user?.id, text: p.full_text ?? p.text, skip: !!(p.retweeted_tweet || p.in_reply_to || p.in_reply_to_screen_name),
      links: list(p.media).map((m) => ({ url: m?.url, media_key: 'media' })), images: list(p.media).map((m) => m?.media_url),
    }),
  },
};
