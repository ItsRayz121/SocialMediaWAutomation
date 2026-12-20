import { PublishError, send } from './http';

/**
 * Sign-in-with-the-platform channels. The developer app is the user's own (client id + secret) or, where the admin
 * has added one, Quilark's shared app. Endpoints checked against the
 * platforms' docs on 2026-12-19; they change, so re-check before relying on an edge case.
 */
export type OAuthPlatform = 'xoauth' | 'linkedin' | 'facebook' | 'instagram' | 'threads' | 'reddit' | 'pinterest' | 'tiktok';

export const FB_GRAPH = 'https://graph.facebook.com/v27.0';
export const IG_GRAPH = 'https://graph.instagram.com/v27.0';
export const TH_GRAPH = 'https://graph.threads.com/v1.0';

export interface OAuthProvider {
  id: OAuthPlatform;
  name: string;
  authorize: string;
  scopes: string[];
  scopeSep: ' ' | ',';
  /** TikTok calls the client id "client_key". */
  clientParam: 'client_id' | 'client_key';
  extra?: Record<string, string>;
  /** Where the user creates the app, and what to turn on. Shown in the setup sheet. */
  console: string;
  setup: string;
  /** Extra input the user gives when picking the account (Reddit needs a subreddit). */
  target?: { name: string; label: string; placeholder: string };
  /** Sends a PKCE challenge (X requires it). */
  pkce?: boolean;
}

export const OAUTH_PROVIDERS: Record<OAuthPlatform, OAuthProvider> = {
  xoauth: {
    id: 'xoauth', name: 'X', authorize: 'https://x.com/i/oauth2/authorize',
    scopes: ['tweet.read', 'tweet.write', 'users.read', 'media', 'offline.access'], scopeSep: ' ', clientParam: 'client_id', pkce: true,
    console: 'https://developer.x.com/en/portal/dashboard',
    setup: 'Create a project and app, turn on OAuth 2.0 (Web App, Read and write), add the redirect URL as a callback, and copy the OAuth 2.0 client ID and secret. X charges the app owner per post (pay-per-use).',
  },
  linkedin: {
    id: 'linkedin', name: 'LinkedIn', authorize: 'https://www.linkedin.com/oauth/v2/authorization',
    scopes: ['openid', 'profile', 'w_member_social'], scopeSep: ' ', clientParam: 'client_id',
    console: 'https://www.linkedin.com/developers/apps',
    setup: 'Create an app, add the products "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn", then add the redirect URL under Auth. Tokens last 60 days; reconnect when asked.',
  },
  facebook: {
    id: 'facebook', name: 'Facebook Page', authorize: 'https://www.facebook.com/v27.0/dialog/oauth',
    scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], scopeSep: ',', clientParam: 'client_id',
    console: 'https://developers.facebook.com/apps',
    setup: 'Create a Business app with Facebook Login, add the redirect URL under Valid OAuth Redirect URIs. In development mode it works for pages you manage.',
  },
  instagram: {
    id: 'instagram', name: 'Instagram', authorize: 'https://www.instagram.com/oauth/authorize',
    scopes: ['instagram_business_basic', 'instagram_business_content_publish'], scopeSep: ',', clientParam: 'client_id',
    console: 'https://developers.facebook.com/apps',
    setup: 'Needs a professional (business or creator) account. In a Meta app add "Instagram API with Instagram login", use its Instagram app ID and secret, and add the redirect URL. Posts need a JPEG image.',
  },
  threads: {
    id: 'threads', name: 'Threads', authorize: 'https://threads.com/oauth/authorize',
    scopes: ['threads_basic', 'threads_content_publish'], scopeSep: ',', clientParam: 'client_id',
    console: 'https://developers.facebook.com/apps',
    setup: 'In a Meta app add the Threads use case, use the Threads app ID and secret, and add the redirect URL. Add yourself as a Threads tester while the app is in development.',
  },
  reddit: {
    id: 'reddit', name: 'Reddit', authorize: 'https://www.reddit.com/api/v1/authorize',
    scopes: ['identity', 'submit'], scopeSep: ' ', clientParam: 'client_id', extra: { duration: 'permanent' },
    console: 'https://www.reddit.com/prefs/apps',
    setup: 'Create a "web app" and set the redirect URL. Follow each subreddit\'s rules: many remove automated posts.',
    target: { name: 'subreddit', label: 'Subreddit', placeholder: 'r/yoursubreddit' },
  },
  pinterest: {
    id: 'pinterest', name: 'Pinterest', authorize: 'https://www.pinterest.com/oauth/',
    scopes: ['boards:read', 'boards:write', 'pins:read', 'pins:write'], scopeSep: ',', clientParam: 'client_id',
    console: 'https://developers.pinterest.com/apps/',
    setup: 'Create an app and add the redirect URL. Pins need an image; you pick the board after connecting.',
  },
  tiktok: {
    id: 'tiktok', name: 'TikTok', authorize: 'https://www.tiktok.com/v2/auth/authorize/',
    scopes: ['user.info.basic', 'video.publish'], scopeSep: ',', clientParam: 'client_key',
    console: 'https://developers.tiktok.com/apps',
    setup: 'Add Login Kit and Content Posting API (Direct Post), add the redirect URL, and verify your app domain so TikTok can pull images. Until TikTok audits your app, posts are visible only to you.',
  },
};

export const isOAuthPlatform = (p: unknown): p is OAuthPlatform => typeof p === 'string' && Object.hasOwn(OAUTH_PROVIDERS, p);

export interface OAuthApp { clientId: string; clientSecret: string }
/** What gets sealed as the channel secret. Times are epoch ms. */
export interface TokenSet { access: string; refresh?: string; expiresAt?: number; refreshExpiresAt?: number }
export interface OAuthAccount { id: string; name: string; /** a token for just this account (Facebook pages) */ token?: string }

export function validateOAuthApp(input: Record<string, unknown>): { ok: true; app: OAuthApp } | { ok: false; error: string } {
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';
  const clientSecret = typeof input.clientSecret === 'string' ? input.clientSecret.trim() : '';
  if (!/^[\w.-]{4,200}$/.test(clientId)) return { ok: false, error: 'That client ID looks wrong.' };
  if (!/^\S{8,300}$/.test(clientSecret)) return { ok: false, error: 'That client secret looks wrong.' };
  return { ok: true, app: { clientId, clientSecret } };
}

export function authorizeUrl(p: OAuthPlatform, o: { clientId: string; redirectUri: string; state: string; codeChallenge?: string }): string {
  const pr = OAUTH_PROVIDERS[p];
  const q = new URLSearchParams({
    [pr.clientParam]: o.clientId, redirect_uri: o.redirectUri, response_type: 'code', state: o.state,
    scope: pr.scopes.join(pr.scopeSep), ...pr.extra,
    ...(o.codeChallenge ? { code_challenge: o.codeChallenge, code_challenge_method: 'S256' } : {}),
  });
  return `${pr.authorize}?${q}`;
}

const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));

/**
 * PKCE pair derived from the state, so nothing extra is stored: the state is secret (only its hash is kept) and
 * comes back with the redirect, which lets the callback rebuild the verifier.
 */
export async function pkceFromState(state: string): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(await sha(`pkce-v1:${state}`));
  return { verifier, challenge: b64url(await sha(verifier)) };
}

const X_TOKEN = 'https://api.x.com/2/oauth2/token';

/** Reddit wants "<platform>:<app id>:<version>". */
export const redditAgent = (clientId: string) => `web:${clientId}:1.0`;

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const basic = (a: OAuthApp) => `Basic ${btoa(`${a.clientId}:${a.clientSecret}`)}`;
const at = (sec: unknown) => (typeof sec === 'number' && sec > 0 ? Date.now() + sec * 1000 : undefined);

function tokenSet(r: any, keep?: TokenSet): TokenSet {
  const access = String(r?.access_token ?? r?.data?.[0]?.access_token ?? '');
  if (!access) throw new PublishError(400, 'The platform did not return a token.', false);
  return {
    access,
    refresh: r?.refresh_token ? String(r.refresh_token) : keep?.refresh,
    expiresAt: at(r?.expires_in),
    refreshExpiresAt: at(r?.refresh_token_expires_in ?? r?.refresh_expires_in) ?? keep?.refreshExpiresAt,
  };
}

/** Swaps the code from the redirect for tokens, upgrading to long-lived tokens where the platform has them. */
export async function exchangeCode(p: OAuthPlatform, app: OAuthApp, code: string, redirectUri: string, verifier?: string): Promise<TokenSet> {
  const sec = [app.clientSecret, code];
  switch (p) {
    case 'xoauth':
      return tokenSet(await send(X_TOKEN, {
        method: 'POST', headers: { ...FORM, authorization: basic(app) },
        body: form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier ?? '', client_id: app.clientId }),
      }, [...sec, verifier ?? '']));
    case 'linkedin':
      return tokenSet(await send('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST', headers: FORM,
        body: form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: app.clientId, client_secret: app.clientSecret }),
      }, sec));
    case 'facebook': {
      const short = await send(`${FB_GRAPH}/oauth/access_token?${form({ client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, code })}`, {}, sec);
      const s = String(short?.access_token ?? '');
      // Page tokens made from a long-lived user token do not expire.
      return tokenSet(await send(`${FB_GRAPH}/oauth/access_token?${form({ grant_type: 'fb_exchange_token', client_id: app.clientId, client_secret: app.clientSecret, fb_exchange_token: s })}`, {}, [...sec, s]));
    }
    case 'instagram': {
      const short = await send('https://api.instagram.com/oauth/access_token', {
        method: 'POST', headers: FORM,
        body: form({ client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'authorization_code', redirect_uri: redirectUri, code }),
      }, sec);
      const s = String(short?.access_token ?? short?.data?.[0]?.access_token ?? '');
      return tokenSet(await send(`https://graph.instagram.com/access_token?${form({ grant_type: 'ig_exchange_token', client_secret: app.clientSecret, access_token: s })}`, {}, [...sec, s]));
    }
    case 'threads': {
      const short = await send('https://graph.threads.com/oauth/access_token', {
        method: 'POST', headers: FORM,
        body: form({ client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'authorization_code', redirect_uri: redirectUri, code }),
      }, sec);
      const s = String(short?.access_token ?? '');
      return tokenSet(await send(`https://graph.threads.com/access_token?${form({ grant_type: 'th_exchange_token', client_secret: app.clientSecret, access_token: s })}`, {}, [...sec, s]));
    }
    case 'reddit':
      return tokenSet(await send('https://www.reddit.com/api/v1/access_token', {
        method: 'POST', headers: { ...FORM, authorization: basic(app), 'user-agent': redditAgent(app.clientId) },
        body: form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
      }, sec));
    case 'pinterest':
      return tokenSet(await send('https://api.pinterest.com/v5/oauth/token', {
        method: 'POST', headers: { ...FORM, authorization: basic(app) },
        body: form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, continuous_refresh: 'true' }),
      }, sec));
    case 'tiktok':
      return tokenSet(await send('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST', headers: FORM,
        body: form({ client_key: app.clientId, client_secret: app.clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri }),
      }, sec));
  }
}

/** False for platforms whose tokens can only be renewed by connecting again. */
export const canRefresh = (p: OAuthPlatform, t: TokenSet) =>
  p === 'instagram' || p === 'threads' || ((p === 'xoauth' || p === 'reddit' || p === 'pinterest' || p === 'tiktok') && !!t.refresh);

/** True when the token should be renewed before use. */
export function needsRefresh(p: OAuthPlatform, t: TokenSet, nowMs = Date.now()): boolean {
  if (!canRefresh(p, t) || !t.expiresAt) return false;
  // Meta long-lived tokens: renew in the last 10 days (they must be at least a day old to refresh).
  const margin = p === 'instagram' || p === 'threads' ? 10 * 86_400_000 : 5 * 60_000;
  return t.expiresAt - nowMs < margin;
}

export async function refreshTokens(p: OAuthPlatform, app: OAuthApp, t: TokenSet): Promise<TokenSet> {
  const sec = [app.clientSecret, t.access, t.refresh ?? ''].filter(Boolean);
  switch (p) {
    case 'xoauth':
      // X rotates the refresh token on every use; tokenSet keeps the new one.
      return tokenSet(await send(X_TOKEN, {
        method: 'POST', headers: { ...FORM, authorization: basic(app) },
        body: form({ grant_type: 'refresh_token', refresh_token: t.refresh!, client_id: app.clientId }),
      }, sec), t);
    case 'instagram':
      return tokenSet(await send(`https://graph.instagram.com/refresh_access_token?${form({ grant_type: 'ig_refresh_token', access_token: t.access })}`, {}, sec), t);
    case 'threads':
      return tokenSet(await send(`https://graph.threads.com/refresh_access_token?${form({ grant_type: 'th_refresh_token', access_token: t.access })}`, {}, sec), t);
    case 'reddit':
      return tokenSet(await send('https://www.reddit.com/api/v1/access_token', {
        method: 'POST', headers: { ...FORM, authorization: basic(app), 'user-agent': redditAgent(app.clientId) },
        body: form({ grant_type: 'refresh_token', refresh_token: t.refresh! }),
      }, sec), t);
    case 'pinterest':
      return tokenSet(await send('https://api.pinterest.com/v5/oauth/token', {
        method: 'POST', headers: { ...FORM, authorization: basic(app) },
        body: form({ grant_type: 'refresh_token', refresh_token: t.refresh!, continuous_refresh: 'true' }),
      }, sec), t);
    case 'tiktok':
      return tokenSet(await send('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST', headers: FORM,
        body: form({ client_key: app.clientId, client_secret: app.clientSecret, grant_type: 'refresh_token', refresh_token: t.refresh! }),
      }, sec), t);
    default:
      throw new PublishError(401, `${OAUTH_PROVIDERS[p].name} needs you to connect again.`, false);
  }
}

/** When the channel stops working unless it is refreshed or connected again. Undefined = no known end. */
export function hardExpiry(p: OAuthPlatform, t: TokenSet): number | undefined {
  if (p === 'reddit' || p === 'xoauth') return undefined; // refresh tokens last until revoked (X: offline.access)
  if (p === 'pinterest' || p === 'tiktok') return t.refreshExpiresAt ?? t.expiresAt;
  return t.expiresAt;
}

/** The accounts this grant can post as: pages for Facebook, boards for Pinterest, the user elsewhere. */
export async function listAccounts(p: OAuthPlatform, app: OAuthApp, t: TokenSet): Promise<OAuthAccount[]> {
  const sec = [t.access, app.clientSecret].filter(Boolean);
  const bearer = { authorization: `Bearer ${t.access}` };
  switch (p) {
    case 'xoauth': {
      const r = await send('https://api.x.com/2/users/me', { headers: bearer }, sec);
      const u = r?.data;
      return u?.id ? [{ id: String(u.id), name: u.username ? `@${u.username}` : String(u.name ?? 'X') }] : [];
    }
    case 'linkedin': {
      const r = await send('https://api.linkedin.com/v2/userinfo', { headers: bearer }, sec);
      return r?.sub ? [{ id: String(r.sub), name: String(r.name ?? 'LinkedIn profile') }] : [];
    }
    case 'facebook': {
      const r = await send(`${FB_GRAPH}/me/accounts?${form({ fields: 'id,name,access_token', limit: '50', access_token: t.access })}`, {}, sec);
      return (Array.isArray(r?.data) ? r.data : [])
        .filter((x: any) => x?.id && x?.access_token)
        .map((x: any) => ({ id: String(x.id), name: String(x.name ?? x.id), token: String(x.access_token) }));
    }
    case 'instagram': {
      const r = await send(`${IG_GRAPH}/me?${form({ fields: 'user_id,username', access_token: t.access })}`, {}, sec);
      const id = r?.user_id ?? r?.id;
      return id ? [{ id: String(id), name: r?.username ? `@${r.username}` : 'Instagram' }] : [];
    }
    case 'threads': {
      const r = await send(`${TH_GRAPH}/me?${form({ fields: 'id,username', access_token: t.access })}`, {}, sec);
      return r?.id ? [{ id: String(r.id), name: r?.username ? `@${r.username}` : 'Threads' }] : [];
    }
    case 'reddit': {
      const r = await send('https://oauth.reddit.com/api/v1/me', { headers: { ...bearer, 'user-agent': redditAgent(app.clientId) } }, sec);
      return r?.name ? [{ id: String(r.name), name: `u/${r.name}` }] : [];
    }
    case 'pinterest': {
      const r = await send('https://api.pinterest.com/v5/boards?page_size=100', { headers: bearer }, sec);
      return (Array.isArray(r?.items) ? r.items : []).filter((b: any) => b?.id).map((b: any) => ({ id: String(b.id), name: String(b.name ?? b.id) }));
    }
    case 'tiktok': {
      const r = await send('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
        method: 'POST', headers: { ...bearer, 'content-type': 'application/json; charset=UTF-8' }, body: '{}',
      }, sec);
      const d = r?.data ?? {};
      return [{ id: String(d.creator_username ?? 'me'), name: String(d.creator_nickname ?? d.creator_username ?? 'TikTok') }];
    }
  }
}

/** "r/News" or "news" › "news"; null if it isn't a subreddit name. */
export function parseSubreddit(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim().replace(/^\/?r\//i, '') : '';
  return /^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/.test(s) ? s : null;
}
