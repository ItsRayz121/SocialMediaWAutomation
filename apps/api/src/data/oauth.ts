import {
  canRefresh, hardExpiry, isOAuthPlatform, needsRefresh, OAUTH_PROVIDERS, PublishError, refreshTokens, signMediaPath,
  type OAuthApp, type OAuthPlatform, type TokenSet,
} from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import type { ChannelRow } from './queue';
import { appBotToken, appUrl, notify } from './telegram';
import { seal, unseal } from './vault';
import { refund, takeSlot } from './rate-limit';
import { limitsOf } from './plan';

export const redirectUri = (env: Env, p: OAuthPlatform) => `${appUrl(env).replace(/\/+$/, '')}/api/oauth/callback/${p}`;

/** 'own': the workspace's developer app. 'shared': Quilark's app, set by the admin. */
export type AppSource = 'own' | 'shared';
export const appSourceOf = (ch: ChannelRow): AppSource => ((JSON.parse(ch.config_json) as Record<string, string>).appSource === 'shared' ? 'shared' : 'own');

export interface SharedApp { clientId: string; secretCiphertext: string; masked: string; enabled: boolean; wsDailyCap: number; dailyCap: number }

export async function sharedAppRow(env: Env, p: OAuthPlatform): Promise<SharedApp | null> {
  const r = await env.DB.prepare('SELECT client_id, secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap FROM platform_app WHERE platform = ?').bind(p)
    .first<{ client_id: string; secret_ciphertext: string; secret_masked: string; enabled: number; ws_daily_cap: number; daily_cap: number }>();
  return r ? { clientId: r.client_id, secretCiphertext: r.secret_ciphertext, masked: r.secret_masked, enabled: !!r.enabled, wsDailyCap: r.ws_daily_cap, dailyCap: r.daily_cap } : null;
}

/** The app for a sign-in. A turned-off shared app still refreshes channels it made, so they don't break at once. */
export async function getApp(env: Env, ws: string, p: OAuthPlatform, source: AppSource = 'own'): Promise<OAuthApp | null> {
  if (source === 'shared') {
    const s = await sharedAppRow(env, p);
    return s ? { clientId: s.clientId, clientSecret: await unseal(env, s.secretCiphertext) } : null;
  }
  const row = await env.DB.prepare('SELECT client_id, secret_ciphertext FROM oauth_app WHERE workspace_id = ? AND platform = ?').bind(ws, p)
    .first<{ client_id: string; secret_ciphertext: string }>();
  return row ? { clientId: row.client_id, clientSecret: await unseal(env, row.secret_ciphertext) } : null;
}

/** Which app a new sign-in uses: the workspace's own app first, then Quilark's when the admin has turned it on. */
export async function resolveApp(env: Env, ws: string, p: OAuthPlatform): Promise<{ app: OAuthApp; source: AppSource } | null> {
  const own = await getApp(env, ws, p, 'own');
  if (own) return { app: own, source: 'own' };
  const s = await sharedAppRow(env, p);
  return s?.enabled ? { app: { clientId: s.clientId, clientSecret: await unseal(env, s.secretCiphertext) }, source: 'shared' } : null;
}

const DAY = 86_400_000;

/**
 * Posts through a shared app count toward two daily caps (UTC): one per workspace and one for everyone, because the
 * network may bill the app owner per post (X does). Returns a function that hands both back if the post then fails.
 */
export async function takeSharedQuota(env: Env, ch: ChannelRow): Promise<(() => Promise<void>) | null> {
  if (!isOAuthPlatform(ch.kind) || appSourceOf(ch) !== 'shared') return null;
  const p = ch.kind;
  const s = await sharedAppRow(env, p);
  const name = OAUTH_PROVIDERS[p].name;
  if (!s?.enabled) throw new PublishError(403, `Quilark's ${name} app is turned off. Add your own ${name} app in Channels and connect again.`, false);
  const wsBucket = `shared:${p}:${ch.workspace_id}`;
  const allBucket = `shared:${p}`;
  const wsCap = s.wsDailyCap * (await limitsOf(env, ch.workspace_id)).sharedPostsFactor;
  if (!(await takeSlot(env, wsBucket, wsCap, DAY))) {
    throw new PublishError(429, `You've used today's ${wsCap} ${name} posts through Quilark's app. Retry after 00:00 UTC, or add your own ${name} app.`, false);
  }
  if (!(await takeSlot(env, allBucket, s.dailyCap, DAY))) {
    await refund(env, wsBucket, DAY);
    throw new PublishError(429, `Quilark's ${name} app has reached today's limit. Retry after 00:00 UTC, or add your own ${name} app.`, false);
  }
  return async () => { await refund(env, wsBucket, DAY); await refund(env, allBucket, DAY); };
}

/** HMAC key for public image links, kept apart from the vault key's other uses by its prefix. */
export const mediaKey = (env: Env) => `media-link-v1:${env.VAULT_KEY}`;

/** A one-hour public link to an uploaded image, on the app's own domain. */
export async function signedMediaUrl(env: Env, mediaId: string, mime: string) {
  return `${appUrl(env).replace(/\/+$/, '')}${await signMediaPath(mediaKey(env), mediaId, mime, now() + 3_600_000)}`;
}

/** Stores renewed tokens on the channel and clears the expiry warning. */
async function saveTokens(env: Env, ch: ChannelRow, p: OAuthPlatform, t: TokenSet) {
  await env.DB.prepare('UPDATE channel SET secret_ciphertext = ?, token_expires_at = ?, token_warned_at = NULL WHERE id = ?')
    .bind(await seal(env, JSON.stringify(t)), hardExpiry(p, t) ?? null, ch.id).run();
}

/** The channel's secret, renewing sign-in tokens first when they are about to run out. */
export async function freshSecret(env: Env, ch: ChannelRow): Promise<string> {
  if (ch.kind === 'telegram') {
    const config = JSON.parse(ch.config_json) as Record<string, string>;
    if (config.via === 'app') {
      try {
        return await appBotToken(env, ch.workspace_id, config);
      } catch (e) {
        throw new PublishError(403, e instanceof Error ? e.message : 'Telegram link missing.', false);
      }
    }
  }
  const secret = await unseal(env, ch.secret_ciphertext);
  if (!isOAuthPlatform(ch.kind)) return secret;
  const p = ch.kind;
  const t = JSON.parse(secret) as TokenSet;
  if (!needsRefresh(p, t)) return secret;
  const app = await getApp(env, ch.workspace_id, p, appSourceOf(ch));
  if (!app) throw new PublishError(401, `The ${OAUTH_PROVIDERS[p].name} app was removed. Add it again and reconnect.`, false);
  let next: TokenSet;
  try {
    next = await refreshTokens(p, app, t);
  } catch (e) {
    // Another request (cron vs. Check) may have refreshed first: X and others rotate the refresh token, so ours is now
    // spent. Use what that request saved.
    const cur = await env.DB.prepare('SELECT secret_ciphertext FROM channel WHERE id = ?').bind(ch.id).first<{ secret_ciphertext: string }>();
    if (cur && cur.secret_ciphertext !== ch.secret_ciphertext) {
      const latest = await unseal(env, cur.secret_ciphertext);
      if (!needsRefresh(p, JSON.parse(latest) as TokenSet)) return latest;
    }
    // Meta tokens can still work until they expire even if a refresh fails.
    if ((p === 'instagram' || p === 'threads') && t.expiresAt && t.expiresAt > now()) return secret;
    // The network is busy or unreachable: the sign-in itself is fine, so try again later instead of asking to reconnect.
    if (e instanceof PublishError && e.retryable) throw e;
    throw new PublishError(401, `${OAUTH_PROVIDERS[p].name} sign-in ran out. Connect it again. ${e instanceof PublishError ? e.message : ''}`.trim(), false);
  }
  await saveTokens(env, ch, p, next);
  return JSON.stringify(next);
}

const WARN_MS = 7 * 86_400_000;

/**
 * One channel per call whose sign-in ends within 7 days: renew it if the platform allows, otherwise warn once on
 * Telegram. Runs in the publisher cron only on ticks that sent nothing, so it never adds to a busy tick.
 */
export async function watchExpiry(env: Env): Promise<number> {
  const ch = await env.DB.prepare(
    'SELECT * FROM channel WHERE token_expires_at IS NOT NULL AND token_expires_at < ? AND token_warned_at IS NULL ORDER BY token_expires_at LIMIT 1',
  ).bind(now() + WARN_MS).first<ChannelRow>();
  if (!ch || !isOAuthPlatform(ch.kind)) return 0;
  const p = ch.kind;
  try {
    const t = JSON.parse(await unseal(env, ch.secret_ciphertext)) as TokenSet;
    const app = canRefresh(p, t) ? await getApp(env, ch.workspace_id, p, appSourceOf(ch)) : null;
    if (app) {
      const next = await refreshTokens(p, app, t);
      const end = hardExpiry(p, next);
      if (!end || end > now() + WARN_MS) { await saveTokens(env, ch, p, next); return 1; }
      await saveTokens(env, ch, p, next);
    }
  } catch (e) {
    // A passing network problem isn't an expired sign-in: try again on a later tick while a day or more is left.
    if (e instanceof PublishError && e.retryable && (ch.token_expires_at ?? 0) > now() + DAY) return 0;
  }
  await env.DB.prepare('UPDATE channel SET token_warned_at = ? WHERE id = ?').bind(now(), ch.id).run();
  const days = Math.max(0, Math.ceil(((ch.token_expires_at ?? now()) - now()) / 86_400_000));
  await notify(env, ch.workspace_id, `${ch.label} (${OAUTH_PROVIDERS[p].name}) ${days ? `stops posting in ${days} day${days === 1 ? '' : 's'}` : 'has stopped posting'}. Open Channels and connect it again.`);
  return 1;
}
