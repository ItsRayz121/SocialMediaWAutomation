import { menuKeyboard, tgCall } from '@autopilot/core';
import type { Env } from '../env';
import { newId, now as nowMs } from '../ids';
import { seal } from './vault';

/** The companion bot works only when both its token and webhook secret are set as Worker secrets. */
export const botReady = (env: Env) => Boolean(env.TG_BOT_TOKEN && env.TG_WEBHOOK_SECRET);

export const appUrl = (env: Env) => (env.APP_URL || env.BETTER_AUTH_URL).replace(/\/+$/, '');

export async function linkedChat(env: Env, ws: string) {
  return env.DB.prepare('SELECT chat_id, username, created_at, blocked_at FROM tg_link WHERE workspace_id = ?').bind(ws)
    .first<{ chat_id: string; username: string | null; created_at: number; blocked_at: number | null }>();
}

/**
 * Sends a plain-text message to the workspace's linked chat. Returns the message id, or null when there is no
 * link or Telegram refused. Never throws: an alert must not break the work that triggered it.
 */
export async function notify(env: Env, ws: string, text: string, replyMarkup?: unknown): Promise<number | null> {
  if (!botReady(env)) return null;
  const link = await linkedChat(env, ws);
  if (!link || link.blocked_at) return null;
  try {
    const r = await tgCall<{ message_id: number }>(env.TG_BOT_TOKEN!, 'sendMessage', {
      chat_id: link.chat_id, text: text.slice(0, 4096), link_preview_options: { is_disabled: true }, ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return r.message_id;
  } catch (e) {
    // 403 = the user blocked the bot. Stop sending but keep the link: it works again as soon as they unblock it.
    if (e instanceof Error && 'status' in e && (e as { status: number }).status === 403) await setBlocked(env, link.chat_id, true);
    console.error('tg notify failed', e instanceof Error && 'status' in e ? (e as { status: number }).status : 0);
    return null;
  }
}

/** Marks a chat as blocked by its user, or as back. One chat can be linked to several workspaces. */
export async function setBlocked(env: Env, chatId: string, blocked: boolean) {
  await env.DB.prepare(blocked ? 'UPDATE tg_link SET blocked_at = ?1 WHERE chat_id = ?2 AND blocked_at IS NULL' : 'UPDATE tg_link SET blocked_at = ?1 WHERE chat_id = ?2 AND blocked_at IS NOT NULL')
    .bind(blocked ? nowMs() : null, chatId).run();
}

/** Links a private chat to a workspace and gives it the inbox channel. */
export async function linkChat(env: Env, ws: string, userId: string, chatId: string, username: string | null) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tg_link (workspace_id, user_id, chat_id, username, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET user_id = excluded.user_id, chat_id = excluded.chat_id, username = excluded.username, created_at = excluded.created_at, blocked_at = NULL`,
    ).bind(ws, userId, chatId, username, nowMs()),
    env.DB.prepare('INSERT INTO audit_log (id, workspace_id, user_id, action, target, at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId('au'), ws, userId, 'telegram.link', null, nowMs()),
    // Linking another Telegram replaces the old one's sign-in too. Without an email that sign-in is the only way in, so it stays.
    env.DB.prepare(`DELETE FROM "account" WHERE userId = ?1 AND providerId = 'telegram' AND accountId <> ?2
      AND EXISTS (SELECT 1 FROM "user" WHERE id = ?1 AND email NOT LIKE '%@telegram.invalid')`).bind(userId, chatId),
  ]);
  return ensureInboxChannel(env, ws, userId, chatId, username).catch(() => null);
}

/** Replaces a message's text and removes its buttons. Errors are ignored (the message may be too old to edit). */
export async function closeMessage(env: Env, chatId: string | number, messageId: number, text: string) {
  if (!botReady(env)) return;
  try {
    await tgCall(env.TG_BOT_TOKEN!, 'editMessageText', { chat_id: chatId, message_id: messageId, text: text.slice(0, 4096), link_preview_options: { is_disabled: true } });
  } catch { /* ignore */ }
}

async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Registers the bot's webhook from the Worker itself (some networks can't reach Telegram, Cloudflare can).
 * One D1 read per call; Telegram is called only when the address, a secret or the setup below (bump v2) changed.
 * Never throws: it tries again on the next tick.
 */
export async function ensureWebhook(env: Env): Promise<boolean> {
  if (!botReady(env)) return false;
  try {
    const url = `${appUrl(env)}/api/telegram/webhook`;
    const want = await sha256(`v2\n${url}\n${env.TG_WEBHOOK_SECRET}\n${env.TG_BOT_TOKEN}`);
    const row = await env.DB.prepare("SELECT value FROM app_setting WHERE key = 'tg_webhook'").first<{ value: string }>();
    if (row?.value === want) return false;
    await tgCall(env.TG_BOT_TOKEN!, 'setWebhook', { url, secret_token: env.TG_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query', 'my_chat_member'] });
    await tgCall(env.TG_BOT_TOKEN!, 'setMyCommands', {
      commands: [
        { command: 'menu', description: 'Open Quilark, drafts and settings' },
        { command: 'help', description: 'What this bot does' },
      ],
    });
    // The button beside the message box opens the app inside Telegram.
    if (menuKeyboard(appUrl(env))) await tgCall(env.TG_BOT_TOKEN!, 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'Open', web_app: { url: `${appUrl(env)}/open` } } });
    await env.DB.prepare("INSERT INTO app_setting (key, value, updated_at) VALUES ('tg_webhook', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(want, Date.now()).run();
    return true;
  } catch {
    return false;
  }
}

/**
 * A Telegram channel that posts with the app's own bot instead of the user's. Allowed only for the workspace's
 * linked Telegram account, and for a channel or group only when that account is its creator or an admin and the bot
 * is in it. Returns the config to store (`owner` ties it to the linked account) and a display name.
 */
export async function appBotChannel(env: Env, ws: string, chatId: string): Promise<{ config: Record<string, string>; account: string }> {
  if (!env.TG_BOT_TOKEN) throw new Error('The Quilark bot isn’t set up on this server. Add your own bot token.');
  const link = await linkedChat(env, ws);
  if (!link) throw new Error('Link Telegram in Settings first, or add your own bot token.');
  const token = env.TG_BOT_TOKEN;
  if (chatId === 'me') {
    return { config: { chatId: link.chat_id, via: 'app', owner: link.chat_id }, account: link.username ? `@${link.username}` : 'Your Telegram chat' };
  }
  let you: { status?: string };
  try {
    you = await tgCall<{ status: string }>(token, 'getChatMember', { chat_id: chatId, user_id: Number(link.chat_id) });
  } catch {
    throw new Error('The Quilark bot can’t see that chat. Add it to the channel or group as an admin first.');
  }
  if (you.status !== 'creator' && you.status !== 'administrator') throw new Error('Only an admin of that channel or group can post to it here.');
  const botId = Number(token.split(':')[0]);
  const bot = await tgCall<{ status: string; can_post_messages?: boolean }>(token, 'getChatMember', { chat_id: chatId, user_id: botId }).catch(() => null);
  if (!bot || bot.status === 'left' || bot.status === 'kicked') throw new Error('Add the Quilark bot to that chat first.');
  const chat = await tgCall<{ id: number; title?: string; username?: string; type: string }>(token, 'getChat', { chat_id: chatId });
  if (chat.type === 'channel' && bot.status !== 'administrator') throw new Error('Make the Quilark bot an admin of the channel so it can post.');
  return { config: { chatId: String(chat.id), via: 'app', owner: link.chat_id }, account: chat.title ?? (chat.username ? `@${chat.username}` : String(chat.id)) };
}

/** The bot token for an app-bot channel, refused once the Telegram link that made it is gone or changed. */
export async function appBotToken(env: Env, ws: string, config: Record<string, string>): Promise<string> {
  if (!env.TG_BOT_TOKEN) throw new Error('The Quilark bot isn’t set up on this server.');
  const link = await linkedChat(env, ws);
  if (!link || link.chat_id !== config.owner) throw new Error('Your Telegram link changed. Link Telegram in Settings again, then add this channel again.');
  // A channel or group: the linked account must still run it, or anyone removed as admin could keep posting there.
  if (config.chatId && config.chatId !== config.owner) {
    const you = await tgCall<{ status: string }>(env.TG_BOT_TOKEN, 'getChatMember', { chat_id: config.chatId, user_id: Number(link.chat_id) }).catch(() => null);
    if (you && you.status !== 'creator' && you.status !== 'administrator') throw new Error('You are no longer an admin of that chat, so Quilark won’t post there.');
  }
  return env.TG_BOT_TOKEN;
}

/**
 * Linking Telegram gives the workspace a "Telegram inbox" channel at once: posts go to the user's own chat with the
 * Quilark bot. A relink moves the existing inbox (or an older "me" channel) to the new chat instead of adding another.
 * Returns the channel id, or null when the workspace is at its channel limit.
 */
export async function ensureInboxChannel(env: Env, ws: string, userId: string, chatId: string, username: string | null): Promise<string | null> {
  const { results } = await env.DB.prepare("SELECT id, config_json FROM channel WHERE workspace_id = ? AND kind = 'telegram'").bind(ws).all<{ id: string; config_json: string }>();
  const inbox = results.find((r) => {
    const c = JSON.parse(r.config_json) as Record<string, string>;
    return c.inbox === '1' || (c.via === 'app' && c.chatId === c.owner);
  });
  const config = JSON.stringify({ chatId, via: 'app', owner: chatId, inbox: '1' });
  const account = (username ?? 'Your Telegram chat').slice(0, 120);
  if (inbox) {
    await env.DB.prepare('UPDATE channel SET config_json = ?, account = ?, last_error = NULL WHERE id = ?').bind(config, account, inbox.id).run();
    return inbox.id;
  }
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM channel WHERE workspace_id = ?').bind(ws).first<{ n: number }>();
  if ((count?.n ?? 0) >= 20) return null;
  const id = newId('ch');
  const t = nowMs();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO channel (id, workspace_id, kind, label, account, config_json, secret_ciphertext, secret_masked, last_ok_at, created_at) VALUES (?, ?, \'telegram\', ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, ws, 'Telegram inbox', account, config, await seal(env, ''), 'Quilark bot', t, t),
    env.DB.prepare('INSERT INTO audit_log (id, workspace_id, user_id, action, target, at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId('au'), ws, userId, 'channel.create', id, t),
  ]);
  return id;
}
