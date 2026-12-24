import { MAX_ITEMS, MAX_SUMMARY, MAX_TITLE, type FeedItem } from './feed';
import { clip, safeHttpUrl, toPlainText } from './text';

/**
 * Sources that read posts from chosen X accounts. Each provider is one way to read them; the provider id is stored
 * in `source.api`. Only the official X API exists today (twitterapi.io closed on 2026-12-19). A new provider adds an
 * entry here plus its own request/parse branch below.
 */
export type XProviderId = 'x';

export interface XProvider {
  id: XProviderId;
  name: string;
  keyLabel: string;
  keyUrl: string;
  note: string;
}

export const X_PROVIDERS: readonly XProvider[] = [
  {
    id: 'x',
    name: 'X API (official)',
    keyLabel: 'Bearer token',
    keyUrl: 'https://developer.x.com/',
    note: 'Your own X developer app pays per post read: about $0.005 a post (docs.x.com, Dec 2026). Only new posts are read, up to 20 per account an hour.',
  },
];

export function isXProvider(v: unknown): v is XProviderId {
  return X_PROVIDERS.some((p) => p.id === v);
}

/** Catalogue id stored on every X account source. */
export const X_CATALOG_ID = 'x-account';
export const X_MAX_HANDLES = 10;
/** Most new posts read per account per check (the X API allows 5 to 100). Keeps the cost of a busy account bounded. */
export const X_PER_CHECK = 20;

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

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

export interface XRequest {
  url: string;
  headers: Record<string, string>;
}

const auth = (key: string) => ({ accept: 'application/json', authorization: `Bearer ${key}` });

export function xUserLookupRequest(provider: XProviderId, handle: string, key: string): XRequest {
  switch (provider) {
    case 'x': return { url: `https://api.x.com/2/users/by/username/${encodeURIComponent(handle)}`, headers: auth(key) };
  }
}

export interface XUser {
  id: string;
  username: string;
  name: string;
}

/** The lookup answers `{ data: {...} }`, or no data plus `errors` when the account doesn't exist. */
export function parseXUser(provider: XProviderId, j: any): XUser | null {
  switch (provider) {
    case 'x': {
      const d = j?.data;
      if (!d || typeof d.id !== 'string' || !/^\d{1,19}$/.test(d.id) || typeof d.username !== 'string') return null;
      return { id: d.id, username: d.username, name: typeof d.name === 'string' ? clip(toPlainText(d.name), 80) : d.username };
    }
  }
}

/** Stored as the source's URL; the query is added on each check. */
export function xTimelineBase(provider: XProviderId, userId: string): string {
  switch (provider) {
    case 'x': return `https://api.x.com/2/users/${userId}/tweets`;
  }
}

/**
 * One check of an account. `sinceId` (kept in the source's etag column) makes X return only newer posts, and X bills
 * per post returned, so a check with nothing new costs nothing. `rich` asks for pictures, full long posts and real
 * links; the field names come from docs.x.com (Dec 2026: `post.fields`, `note_post`) and weren't tried live, so the
 * caller retries a 400 with `rich` off.
 */
export function xTimelineRequest(provider: XProviderId, base: string, key: string, sinceId: string | null, rich = true): XRequest {
  switch (provider) {
    case 'x': {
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
  }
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
  return toPlainText(text).replace(/[ \t]{2,}/g, ' ').trim();
}

/** Posts become inbox items: the text is the title (and the summary when it runs longer), the post's link is the URL. */
export function parseXTimeline(provider: XProviderId, j: any, username: string): { items: FeedItem[]; newestId: string | null; error?: string } {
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
        const title = clip(text, MAX_TITLE);
        const keys = list(p.attachments?.media_keys).filter((k): k is string => typeof k === 'string');
        items.push({
          guid: `x:${p.id}`,
          title,
          url: `https://x.com/${encodeURIComponent(username)}/status/${p.id}`,
          summary: title.length < text.length ? clip(text, MAX_SUMMARY) : '',
          imageUrl: keys.map((k) => media.get(k)).find(Boolean),
          author: `@${username}`,
          publishedAt: xIdTime(p.id),
        });
      }
      return { items: items.slice(0, MAX_ITEMS), newestId };
    }
  }
}

/** Plain words for X's error codes (docs.x.com, Dec 2026). `shared`: read with Quilark's token, which the user can't fix. */
export function xErrorMessage(status: number, shared = false): string {
  if (shared && [401, 402, 403].includes(status)) return 'Quilark\u2019s X reading isn\u2019t working right now. Try later, or use your own X token.';
  if (status === 401) return 'X refused the token. Replace it in Edit.';
  if (status === 402) return 'Your X developer account has no credits left. Add some in the X console.';
  if (status === 403) return 'X refused access. Check your app and credits in the X console.';
  if (status === 404) return 'X account not found. It may be renamed, deleted or private.';
  if (status === 429) return 'X rate limit. Tries again within the hour.';
  return status >= 500 ? 'X is having trouble. Tries again within the hour.' : `X answered ${status}.`;
}
