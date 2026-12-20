import { Hono } from 'hono';
import {
  authorizeUrl, exchangeCode, hardExpiry, isOAuthPlatform, listAccounts, maskSecret, OAUTH_PROVIDERS, parseSubreddit,
  FB_GRAPH, pkceFromState, PublishError, validateOAuthApp, type OAuthAccount, type OAuthPlatform, type TokenSet,
} from '@autopilot/core';
import { createAuth } from '../auth';
import type { AppEnv, Env } from '../env';
import { newId, now } from '../ids';
import { audit } from '../data/audit';
import { getApp, redirectUri, resolveApp, sharedAppRow, type AppSource } from '../data/oauth';
import { channelOut, type ChannelRow } from '../data/queue';
import { allow } from '../data/rate-limit';
import { seal, unseal } from '../data/vault';

const STATE_MS = 10 * 60_000;
const GRANT_MS = 15 * 60_000;
const MAX_CHANNELS = 20;

async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const randomState = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const oauth = new Hono<AppEnv>();

oauth.get('/oauth/apps', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT platform, client_id, secret_masked FROM oauth_app WHERE workspace_id = ?').bind(c.var.workspaceId)
    .all<{ platform: string; client_id: string; secret_masked: string }>();
  const byP = new Map(results.map((r) => [r.platform, r]));
  const { results: shared } = await c.env.DB.prepare('SELECT platform FROM platform_app WHERE enabled = 1').all<{ platform: string }>();
  const sharedOn = new Set(shared.map((r) => r.platform));
  return c.json({
    platforms: Object.values(OAUTH_PROVIDERS).map((p) => ({
      id: p.id, name: p.name, console: p.console, setup: p.setup, target: p.target ?? null, redirectUri: redirectUri(c.env, p.id),
      app: byP.has(p.id) ? { clientId: byP.get(p.id)!.client_id, masked: byP.get(p.id)!.secret_masked } : null,
      // Quilark's own app is on: the user can just sign in. Their own app, if saved, still wins.
      shared: sharedOn.has(p.id),
    })),
  });
});

oauth.put('/oauth/apps/:platform', async (c) => {
  const p = c.req.param('platform');
  if (!isOAuthPlatform(p)) return c.json({ error: 'Unknown platform.' }, 404);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const v = validateOAuthApp(body);
  if (!v.ok) return c.json({ error: v.error }, 400);
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO oauth_app (workspace_id, platform, client_id, secret_ciphertext, secret_masked, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, platform) DO UPDATE SET client_id = excluded.client_id, secret_ciphertext = excluded.secret_ciphertext, secret_masked = excluded.secret_masked`,
    ).bind(c.var.workspaceId, p, v.app.clientId, await seal(c.env, v.app.clientSecret), maskSecret(v.app.clientSecret), t),
    audit(c.env, c.var.workspaceId, c.var.userId, 'oauth_app.save', p),
  ]);
  return c.json({ ok: true });
});

oauth.delete('/oauth/apps/:platform', async (c) => {
  const p = c.req.param('platform');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM oauth_app WHERE workspace_id = ? AND platform = ?').bind(c.var.workspaceId, p),
    audit(c.env, c.var.workspaceId, c.var.userId, 'oauth_app.delete', p),
  ]);
  return c.json({ ok: true });
});

/** Returns the platform's sign-in address; the app then sends the browser there. */
oauth.post('/oauth/:platform/start', async (c) => {
  const p = c.req.param('platform');
  if (!isOAuthPlatform(p)) return c.json({ error: 'Unknown platform.' }, 404);
  if (!(await allow(c.env, `oauth:${c.var.userId}`, 10, 10 * 60_000))) return c.json({ error: 'Too many tries. Wait a few minutes.' }, 429);
  const found = await resolveApp(c.env, c.var.workspaceId, p);
  if (!found) return c.json({ error: `Add your ${OAUTH_PROVIDERS[p].name} app first.` }, 400);
  const { app, source } = found;
  const state = randomState();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM oauth_state WHERE expires_at < ?').bind(now()),
    c.env.DB.prepare('DELETE FROM oauth_grant WHERE expires_at < ?').bind(now()),
    c.env.DB.prepare('INSERT INTO oauth_state (state_hash, workspace_id, user_id, platform, expires_at, app_source) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256(state), c.var.workspaceId, c.var.userId, p, now() + STATE_MS, source),
  ]);
  const codeChallenge = OAUTH_PROVIDERS[p].pkce ? (await pkceFromState(state)).challenge : undefined;
  return c.json({ url: authorizeUrl(p, { clientId: app.clientId, redirectUri: redirectUri(c.env, p), state, codeChallenge }) });
});

interface GrantSecret { tokens: TokenSet; pageTokens?: Record<string, string> }
interface GrantRow { id: string; workspace_id: string; user_id: string; platform: OAuthPlatform; secret_ciphertext: string; accounts_json: string; expires_at: number; app_source: AppSource }

const loadGrant = (env: Env, ws: string, id: string) =>
  env.DB.prepare('SELECT * FROM oauth_grant WHERE id = ? AND workspace_id = ? AND expires_at > ?').bind(id, ws, now()).first<GrantRow>();

oauth.get('/oauth/grants/:id', async (c) => {
  const g = await loadGrant(c.env, c.var.workspaceId, c.req.param('id'));
  if (!g) return c.json({ error: 'That sign-in expired. Connect again.' }, 404);
  return c.json({ id: g.id, platform: g.platform, name: OAUTH_PROVIDERS[g.platform].name, accounts: JSON.parse(g.accounts_json), target: OAUTH_PROVIDERS[g.platform].target ?? null });
});

oauth.delete('/oauth/grants/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM oauth_grant WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return c.json({ ok: true });
});

/** Turns the grant into a channel for the picked account, or renews the channel that already posts there. */
oauth.post('/oauth/grants/:id', async (c) => {
  const ws = c.var.workspaceId;
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const g = await loadGrant(c.env, ws, c.req.param('id'));
  if (!g) return c.json({ error: 'That sign-in expired. Connect again.' }, 404);
  const p = g.platform;
  const accounts = JSON.parse(g.accounts_json) as OAuthAccount[];
  const acct = accounts.find((a) => a.id === body.accountId);
  if (!acct) return c.json({ error: 'Pick an account.' }, 400);
  const sub = p === 'reddit' ? parseSubreddit(body.target) : null;
  if (p === 'reddit' && !sub) return c.json({ error: 'Enter a subreddit, like r/yoursubreddit.' }, 400);
  // Claim it only now, so a typo above doesn't burn the sign-in and a double click can't make two channels.
  const claimed = await c.env.DB.prepare('DELETE FROM oauth_grant WHERE id = ? RETURNING id').bind(g.id).first();
  if (!claimed) return c.json({ error: 'That sign-in expired. Connect again.' }, 404);

  const sec = JSON.parse(await unseal(c.env, g.secret_ciphertext)) as GrantSecret;
  const tokens: TokenSet = p === 'facebook' ? { access: sec.pageTokens?.[acct.id] ?? '' } : sec.tokens;
  if (!tokens.access) return c.json({ error: 'No access to that page. Connect again.' }, 400);
  const source: AppSource = g.app_source === 'shared' ? 'shared' : 'own';
  const app = await getApp(c.env, ws, p, source);
  // Facebook channels post as a page; Meta's deletion callback names the person, so keep their id too.
  let metaUserId = '';
  if (p === 'facebook' && sec.tokens.access) {
    const me = await fetch(`${FB_GRAPH}/me?fields=id&access_token=${encodeURIComponent(sec.tokens.access)}`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { id?: string } | null;
    metaUserId = me?.id ? String(me.id) : '';
  }
  const config: Record<string, string> = {
    accountId: acct.id, clientId: app?.clientId ?? '', ...(source === 'shared' ? { appSource: 'shared' } : {}), ...(sub ? { subreddit: sub } : {}),
    ...(metaUserId ? { metaUserId } : {}),
  };
  const account = sub ? `${acct.name} → r/${sub}` : acct.name;
  const sealed = await seal(c.env, JSON.stringify(tokens));
  const expires = hardExpiry(p, tokens) ?? null;
  const t = now();

  const { results: same } = await c.env.DB.prepare('SELECT * FROM channel WHERE workspace_id = ? AND kind = ?').bind(ws, p).all<ChannelRow>();
  const existing = same.find((ch) => {
    const cfg = JSON.parse(ch.config_json) as Record<string, string>;
    return cfg.accountId === acct.id && (cfg.subreddit ?? null) === (sub ?? null);
  });
  let id: string;
  if (existing) {
    id = existing.id;
    await c.env.DB.prepare('UPDATE channel SET config_json = ?, secret_ciphertext = ?, account = ?, token_expires_at = ?, token_warned_at = NULL, last_error = NULL, last_ok_at = ? WHERE id = ?')
      .bind(JSON.stringify(config), sealed, account, expires, t, id).run();
  } else {
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM channel WHERE workspace_id = ?').bind(ws).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_CHANNELS) return c.json({ error: `Limit is ${MAX_CHANNELS} channels.` }, 400);
    id = newId('ch');
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 60) : acct.name.slice(0, 60);
    await c.env.DB.prepare(
      `INSERT INTO channel (id, workspace_id, kind, label, account, config_json, secret_ciphertext, secret_masked, last_ok_at, created_at, token_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'signed in', ?, ?, ?)`,
    ).bind(id, ws, p, label, account, JSON.stringify(config), sealed, t, t, expires).run();
  }
  await audit(c.env, ws, c.var.userId, existing ? 'channel.reconnect' : 'channel.create', id).run();
  return c.json(channelOut((await c.env.DB.prepare('SELECT * FROM channel WHERE id = ?').bind(id).first<ChannelRow>())!), existing ? 200 : 201);
});

/**
 * The platform sends the browser back here (a top-level GET, so the lax session cookie comes along). It needs the
 * same signed-in user that started, a matching single-use state, and then parks the tokens in a short grant.
 */
export const oauthCallback = new Hono<AppEnv>();

oauthCallback.get('/:platform', async (c) => {
  const p = c.req.param('platform');
  const back = (q: Record<string, string>) => c.redirect(`/channels?${new URLSearchParams(q)}`, 302);
  if (!isOAuthPlatform(p)) return back({ oauth: 'error', msg: 'Unknown platform.' });
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.redirect('/sign-in', 302);
  const state = c.req.query('state') ?? '';
  const row = state
    ? await c.env.DB.prepare('DELETE FROM oauth_state WHERE state_hash = ? RETURNING *').bind(await sha256(state))
      .first<{ workspace_id: string; user_id: string; platform: string; expires_at: number; app_source: string }>()
    : null;
  if (!row || row.user_id !== session.user.id || row.platform !== p || row.expires_at < now()) {
    return back({ oauth: 'error', msg: 'That sign-in link expired. Try again.' });
  }
  const code = c.req.query('code');
  if (!code) return back({ oauth: 'denied', p });
  const source: AppSource = row.app_source === 'shared' ? 'shared' : 'own';
  const app = await getApp(c.env, row.workspace_id, p, source);
  if (!app) return back({ oauth: 'error', msg: 'Add the app again.' });
  if (source === 'shared' && !(await sharedAppRow(c.env, p))?.enabled) return back({ oauth: 'error', msg: 'That sign-in is turned off right now.' });
  try {
    const verifier = OAUTH_PROVIDERS[p].pkce ? (await pkceFromState(state)).verifier : undefined;
    const tokens = await exchangeCode(p, app, code, redirectUri(c.env, p), verifier);
    const accounts = await listAccounts(p, app, tokens);
    if (!accounts.length) return back({ oauth: 'error', msg: p === 'facebook' ? 'No pages found. Pick at least one page when asked.' : p === 'pinterest' ? 'Make a board first.' : 'No account found.' });
    const secret: GrantSecret = { tokens, ...(p === 'facebook' ? { pageTokens: Object.fromEntries(accounts.map((a) => [a.id, a.token!])) } : {}) };
    const id = newId('og');
    await c.env.DB.prepare('INSERT INTO oauth_grant (id, workspace_id, user_id, platform, secret_ciphertext, accounts_json, expires_at, app_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, row.workspace_id, row.user_id, p, await seal(c.env, JSON.stringify(secret)), JSON.stringify(accounts.slice(0, 100).map((a) => ({ id: a.id, name: a.name.slice(0, 100) }))), now() + GRANT_MS, source)
      .run();
    return back({ grant: id });
  } catch (e) {
    return back({ oauth: 'error', msg: e instanceof PublishError ? e.message.slice(0, 160) : 'Could not reach the platform.' });
  }
});

