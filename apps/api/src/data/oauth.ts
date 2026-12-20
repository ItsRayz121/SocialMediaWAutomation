import {
  canRefresh, hardExpiry, isOAuthPlatform, needsRefresh, OAUTH_PROVIDERS, PublishError, refreshTokens, signMediaPath,
  type OAuthApp, type OAuthPlatform, type TokenSet,
} from '@autopilot/core';
import type { Env } from '../env';
import { now } from '../ids';
import type { ChannelRow } from './queue';
import { appUrl, notify } from './telegram';
import { seal, unseal } from './vault';
import { appBotToken } from './telegram';

export const redirectUri = (env: Env, p: OAuthPlatform) => `${appUrl(env).replace(/\/+$/, '')}/api/oauth/callback/${p}`;

export async function getApp(env: Env, ws: string, p: OAuthPlatform): Promise<OAuthApp | null> {
  const row = await env.DB.prepare('SELECT client_id, secret_ciphertext FROM oauth_app WHERE workspace_id = ? AND platform = ?').bind(ws, p)
    .first<{ client_id: string; secret_ciphertext: string }>();
  return row ? { clientId: row.client_id, clientSecret: await unseal(env, row.secret_ciphertext) } : null;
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
  const app = await getApp(env, ch.workspace_id, p);
  if (!app) throw new PublishError(401, `The ${OAUTH_PROVIDERS[p].name} app was removed. Add it again and reconnect.`, false);
  let next: TokenSet;
  try {
    next = await refreshTokens(p, app, t);
  } catch (e) {
    // Meta tokens can still work until they expire even if a refresh fails.
    if ((p === 'instagram' || p === 'threads') && t.expiresAt && t.expiresAt > now()) return secret;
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
    const app = canRefresh(p, t) ? await getApp(env, ch.workspace_id, p) : null;
    if (app) {
      const next = await refreshTokens(p, app, t);
      const end = hardExpiry(p, next);
      if (!end || end > now() + WARN_MS) { await saveTokens(env, ch, p, next); return 1; }
      await saveTokens(env, ch, p, next);
    }
  } catch { /* fall through to the warning */ }
  await env.DB.prepare('UPDATE channel SET token_warned_at = ? WHERE id = ?').bind(now(), ch.id).run();
  const days = Math.max(0, Math.ceil(((ch.token_expires_at ?? now()) - now()) / 86_400_000));
  await notify(env, ch.workspace_id, `${ch.label} (${OAUTH_PROVIDERS[p].name}) ${days ? `stops posting in ${days} day${days === 1 ? '' : 's'}` : 'has stopped posting'}. Open Channels and connect it again.`);
  return 1;
}
