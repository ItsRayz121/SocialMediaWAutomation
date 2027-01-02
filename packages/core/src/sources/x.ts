import { MAX_ITEMS, MAX_TITLE, MAX_X_SUMMARY, type FeedItem } from './feed';
import { clip, safeHttpUrl, toPlainText } from './text';
import { X_READERS, type XReaderId, type XRequest } from './x-readers';

/**
 * Sources that read posts from chosen X accounts. Each provider is one way to read them; the provider id is stored
 * in `source.api`: the official X API, or one of the unofficial readers in x-readers.ts. A new reader adds an entry
 * there and one here. (twitterapi.io is not one of them: it closed on 2026-12-19.)
 */
export type XProviderId = 'x' | XReaderId;

export interface XProvider {
  id: XProviderId;
  name: string;
  keyLabel: string;
  keyUrl: string;
  note: string;
  /** The most one check can cost, in dollars, for providers that bill empty checks too. The X API bills per post only. */
  callUsd?: number;
}

export const X_PROVIDERS: readonly XProvider[] = [
  {
    id: 'x',
    name: 'X API (official)',
    keyLabel: 'Bearer token',
    keyUrl: 'https://developer.x.com/',
    note: 'Your own X developer app pays per post read: about $0.005 a post (docs.x.com, Dec 2026). Only new posts are read, up to 20 per account an hour.',
  },
  { id: 'twitterapis', name: 'TwitterAPIs (unofficial)', keyLabel: 'API key', keyUrl: 'https://www.twitterapis.com/dashboard', callUsd: 0.0008,
    note: '$0.0008 a check. $0.50 free to start, then $10 or more.' },
  { id: 'socialdata', name: 'SocialData (unofficial)', keyLabel: 'API key', keyUrl: 'https://socialdata.tools/', callUsd: 0.004,
    note: '$0.0002 a new post, and at most that for an empty check. Add any amount.' },
  { id: 'tweetapi', name: 'TweetAPI (unofficial)', keyLabel: 'API key', keyUrl: 'https://www.tweetapi.com/', callUsd: 0.0005,
    note: '$0.0005 a check. 100 free checks, then $5 or more, valid for a year.' },
  { id: 'getxapi', name: 'GetXAPI (unofficial)', keyLabel: 'API key', keyUrl: 'https://www.getxapi.com/', callUsd: 0.001,
    note: '$0.001 a check. $0.10 free to start, then $5 (30 days) or $10 (no expiry).' },
  { id: 'twexapi', name: 'TwexAPI (unofficial)', keyLabel: 'API key', keyUrl: 'https://twexapi.io/', callUsd: 0.003,
    note: 'Up to $0.003 a check. About 33 free checks, valid 7 days; the $10 pack also ends after 7 days.' },
];

/** Hours between checks of an account read through an unofficial reader with the user's own key: they bill empty checks too. */
export const X_OWN_HOURS = 3;

export function isXProvider(v: unknown): v is XProviderId {
  return X_PROVIDERS.some((p) => p.id === v);
}

/** Catalogue id stored on every X account source. */
export const X_CATALOG_ID = 'x-account';
export const X_MAX_HANDLES = 10;
/** Most new posts read per account per check (the X API allows 5 to 100). Keeps the cost of a busy account bounded. */
export const X_PER_CHECK = 20;

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

export const xProvider = (id: XProviderId): XProvider => X_PROVIDERS.find((p) => p.id === id)!;
/** A provider's name without the "(unofficial)" note. */
export const xProviderName = (id: XProviderId) => xProvider(id).name.replace(/ \(.*\)$/, '');

/** "@name", "name", "x.com/name" or "https://twitter.com/name/status/1" → "name". Null when it can't be a handle. */
export function normalizeXHandle(input: string): string | null {
  let s = input.trim();
  const m = s.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/(@?[^/?#\s]+)/i);
  if (m) s = m[1]!;
  s = s.replace(/^@/, '');
  if (!HANDLE.test(s)) return null;
  if (/^(home|explore|search|i|intent|share|settings|messages|notifications)$/i.test(s)) return null;
  return s;
}

/** Splits a typed list (spaces, commas, new lines) into unique handles; returns the bad entries too. */
export function parseXHandles(input: string | string[]): { handles: string[]; bad: string[] } {
  const parts = (Array.isArray(input) ? input : input.split(/[\s,]+/)).map((p) => String(p).trim()).filter(Boolean);
  const handles: string[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    const h = normalizeXHandle(p);
    if (!h) bad.push(p.slice(0, 40));
    else if (!handles.some((x) => x.toLowerCase() === h.toLowerCase())) handles.push(h);
  }
  return { handles, bad };
}

const auth = (key: string) => ({ accept: 'application/json', authorization: `Bearer ${key}` });

export function xUserLookupRequest(provider: XProviderId, handle: string, key: string): XRequest {
  if (provider !== 'x') return X_READERS[provider].user(handle, key);
  return { url: `https://api.x.com/2/users/by/username/${encodeURIComponent(handle)}`, headers: auth(key) };
}

export interface XUser {
  id: string;
  username: string;
  name: string;
}

/** The lookup answers `{ data: {...} }`, or no data plus `errors` when the account doesn't exist. */
export function parseXUser(provider: XProviderId, j: any): XUser | null {
  const d: any = provider === 'x' ? j?.data : X_READERS[provider].parseUser(j);
  if (!d || typeof d.id !== 'string' || !/^\d{1,19}$/.test(d.id) || typeof d.username !== 'string') return null;
  return { id: d.id, username: d.username, name: typeof d.name === 'string' ? clip(toPlainText(d.name), 80) : d.username };
}

/** Stored as the source's URL; the query is added on each check. */
export function xTimelineBase(provider: XProviderId, userId: string): string {
  return provider === 'x' ? `https://api.x.com/2/users/${userId}/tweets` : X_READERS[provider].base(userId);
}

/** The account id inside a stored X source URL, whichever provider reads it. */
export function xAccountId(url: string): string | null {
  return url.match(/(?:\/users?\/|[?&]user_?id=|#)(\d+)(?:\/tweets)?$/i)?.[1] ?? null;
}

/**
 * One check of an account. `sinceId` (kept in the source's etag column) makes X return only newer posts, and X bills
 * per post returned, so a check with nothing new costs nothing. `rich` asks for pictures, full long posts and real
 * links; the field names come from docs.x.com (Dec 2026: `post.fields`, `note_post`) and weren't tried live, so the
 * caller retries a 400 with `rich` off.
 *
 * The unofficial readers mostly answer with the latest page of about 20 posts (parseXTimeline drops the seen ones).
 * With `rich` off they are asked the other way, or null when there is none.
 */
export function xTimelineRequest(provider: XProviderId, base: string, key: string, sinceId: string | null, rich = true, username = ''): XRequest | null {
  if (provider !== 'x') {
    const r = X_READERS[provider];
    const a = { base, key, username, sinceId: sinceId && /^\d{1,19}$/.test(sinceId) ? sinceId : null };
    return rich ? r.timeline(a) : r.fallback?.(a) ?? null;
  }
  const u = new URL(base);
  u.searchParams.set('max_results', String(X_PER_CHECK));
  u.searchParams.set('exclude', 'replies,retweets');
  if (sinceId && /^\d{1,19}$/.test(sinceId)) u.searchParams.set('since_id', sinceId);
  if (rich) {
    u.searchParams.set('expansions', 'attachments.media_keys');
    u.searchParams.set('media.fields', 'url,preview_image_url,type');
    u.searchParams.set('post.fields', 'note_post,entities');
  }
  return { url: u.toString(), headers: auth(key) };
}

const X_EPOCH = 1288834974657n;

/** Post ids carry their creation time (ms since X's 2010 epoch, shifted 22 bits), so no date field is needed. */
export function xIdTime(id: string): number | undefined {
  if (!/^\d{1,19}$/.test(id)) return undefined;
  const t = Number((BigInt(id) >> 22n) + X_EPOCH);
  return t > 1_288_834_974_657 && t < 4_102_444_800_000 ? t : undefined;
}

function newer(a: string, b: string | null): boolean {
  if (!b) return true;
  return a.length !== b.length ? a.length > b.length : a > b;
}

/**
 * How far behind the newest seen post the unofficial readers' answers still count. They can send only a sample of the
 * newest posts (TwitterAPIs' docs, Dec 2026), so a post can first show up after a newer one. Repeats are dropped when
 * items are stored.
 */
const LATE_MS = 24 * 3_600_000;
function lateFloor(sinceId: string | null): string | null {
  if (!sinceId || !/^\d{1,19}$/.test(sinceId)) return null;
  const id = BigInt(sinceId) - (BigInt(LATE_MS) << 22n);
  return id > 0n ? id.toString() : '0';
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/**
 * A post's words with its short links resolved: t.co links to pictures or videos are dropped, the others become the
 * link they stand for. Without entities (plain request) only a trailing t.co (usually the picture) is dropped.
 */
export function xPostText(p: any): string {
  const note = p?.note_post ?? p?.note_tweet;
  const useNote = typeof note?.text === 'string' && note.text.length > 0;
  let text: string = useNote ? note.text : typeof p?.text === 'string' ? p.text : '';
  const urls = list(useNote ? note.entities?.urls ?? p?.entities?.urls : p?.entities?.urls);
  if (!urls.length) return toPlainText(text).replace(/\s*https:\/\/t\.co\/\w+\s*$/u, '').trim();
  for (const u of urls) {
    if (typeof u?.url !== 'string' || !/^https:\/\/t\.co\/\w+$/.test(u.url)) continue;
    const isMedia = typeof u.media_key === 'string' || /\/(photo|video)\/\d+$/.test(String(u.expanded_url ?? ''));
    const real = !isMedia && safeHttpUrl(typeof u.expanded_url === 'string' ? u.expanded_url : undefined);
    text = text.split(u.url).join(real || '');
  }
  // One at the end that isn't in the list is a quoted post, a card or a picture: useless in a rewrite.
  return toPlainText(text).replace(/(?:\s*https:\/\/t\.co\/\w+)+\s*$/u, '').replace(/[ \t]{2,}/g, ' ').trim();
}

function toItem(id: string, text: string, username: string, imageUrl: string | undefined): FeedItem {
  const title = clip(text, MAX_TITLE);
  return {
    guid: `x:${id}`,
    title,
    url: `https://x.com/${encodeURIComponent(username)}/status/${id}`,
    summary: title.length < text.length ? clip(text, MAX_X_SUMMARY) : '',
    imageUrl,
    author: `@${username}`,
    publishedAt: xIdTime(id),
  };
}

/**
 * Posts become inbox items: the text is the title (and the summary when it runs longer), the post's link is the URL.
 * `sinceId` and `accountId` matter only for the unofficial readers: they send seen posts again, and some search by
 * @name, which a stranger can take over after a rename.
 */
export function parseXTimeline(provider: XProviderId, j: any, username: string, sinceId: string | null = null, accountId: string | null = null): { items: FeedItem[]; newestId: string | null; error?: string } {
  switch (provider) {
    case 'x': {
      // X can answer 200 with only `errors` (a protected or suspended account): that's a failed check, not an empty one.
      const errs = list(j?.errors);
      if (!Array.isArray(j?.data) && errs.length) {
        const e = errs[0];
        const why = typeof e?.detail === 'string' ? e.detail : typeof e?.title === 'string' ? e.title : 'unknown error';
        return { items: [], newestId: null, error: clip(`X refused: ${toPlainText(why)}`, 200) };
      }
      const media = new Map<string, string>();
      for (const m of list(j?.includes?.media)) {
        const url = safeHttpUrl(typeof m?.url === 'string' ? m.url : typeof m?.preview_image_url === 'string' ? m.preview_image_url : undefined);
        if (typeof m?.media_key === 'string' && url) media.set(m.media_key, url);
      }
      let newestId: string | null = typeof j?.meta?.newest_id === 'string' && /^\d{1,19}$/.test(j.meta.newest_id) ? j.meta.newest_id : null;
      const items: FeedItem[] = [];
      for (const p of list(j?.data)) {
        if (typeof p?.id !== 'string' || !/^\d{1,19}$/.test(p.id) || typeof p.text !== 'string') continue;
        if (newer(p.id, newestId)) newestId = p.id;
        const text = xPostText(p);
        if (!text) continue;
        const keys = list(p.attachments?.media_keys).filter((k): k is string => typeof k === 'string');
        items.push(toItem(p.id, text, username, keys.map((k) => media.get(k)).find(Boolean)));
      }
      return { items: items.slice(0, MAX_ITEMS), newestId };
    }
    default: {
      const reader = X_READERS[provider];
      const raw = reader.posts(j);
      if (!raw) return { items: [], newestId: null, error: `${xProviderName(provider)} sent something unexpected.` };
      const all = raw.filter((p) => p && typeof p === 'object').map(reader.post)
        .filter((p): p is typeof p & { id: string; text: string } => typeof p.id === 'string' && /^\d{1,19}$/.test(p.id) && typeof p.text === 'string');
      const posts = all.filter((p) => !accountId || typeof p.author !== 'string' || p.author === accountId);
      if (all.length && !posts.length) return { items: [], newestId: null, error: `@${username} now belongs to another account. Remove it, then add the new name.` };
      // A pinned post can lead the first page however old it is, so a first post older than the next is dropped. Later
      // reads don't need this: sinceId drops it, and an out-of-order new post must not be lost.
      if (!sinceId && posts.length > 1 && newer(posts[1]!.id, posts[0]!.id)) posts.shift();
      let newestId = sinceId; // never goes back, even when a reader answers with an old page
      const floor = lateFloor(sinceId);
      const items: FeedItem[] = [];
      for (const p of posts) {
        if (newer(p.id, newestId)) newestId = p.id;
        // The flags can be missing, so the words count too.
        if (p.skip || p.id === sinceId || !newer(p.id, floor) || /^RT @\w+:/.test(p.text)) continue;
        // Some readers send links already expanded, the post's own picture link included.
        const text = xPostText({ text: p.text.replace(/\s*https:\/\/(?:x|twitter)\.com\/\w+\/status\/\d+\/(?:photo|video)\/\d+/g, ''), entities: { urls: p.links } });
        if (!text) continue;
        items.push(toItem(p.id, text, username, p.images.map((u) => safeHttpUrl(typeof u === 'string' ? u : undefined)).find(Boolean)));
      }
      return { items: items.slice(0, MAX_ITEMS), newestId };
    }
  }
}

/** Plain words for X's error codes (docs.x.com, Dec 2026). `shared`: read with Quilark's token, which the user can't fix. */
export function xErrorMessage(status: number, shared = false, provider: XProviderId = 'x'): string {
  // From most unofficial readers a 403 is about the account read (protected), not the key; TwexAPI also uses it for no credits.
  if (shared && [401, 402, ...(provider === 'x' || provider === 'twexapi' ? [403] : [])].includes(status)) return 'Quilark\u2019s X reading isn\u2019t working right now. Try later, or use your own X token.';
  if (provider !== 'x') {
    const name = xProviderName(provider);
    if (status === 401) return `${name} refused the key. Replace it in Edit.`;
    if (status === 402) return `Your ${name} credits are used up. Top up on its site.`;
    if (status === 403 && provider === 'twexapi') return 'TwexAPI refused: your credits are used up, or the account is private.';
    if (status === 403 || status === 404) return 'X account not found. It may be renamed, deleted or private.';
    if (status === 429) return provider === 'tweetapi' ? 'TweetAPI limit reached, or your credits are used up.' : `${name} rate limit. Tries again later.`;
    return status >= 500 ? `${name} is having trouble. Tries again later.` : `${name} answered ${status}.`;
  }
  if (status === 401) return 'X refused the token. Replace it in Edit.';
  if (status === 402) return 'Your X developer account has no credits left. Add some in the X console.';
  if (status === 403) return 'X refused access. Check your app and credits in the X console.';
  if (status === 404) return 'X account not found. It may be renamed, deleted or private.';
  if (status === 429) return 'X rate limit. Tries again within the hour.';
  return status >= 500 ? 'X is having trouble. Tries again within the hour.' : `X answered ${status}.`;
}
