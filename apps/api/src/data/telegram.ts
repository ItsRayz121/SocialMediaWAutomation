import { tgCall } from '@autopilot/core';
import type { Env } from '../env';

/** The companion bot works only when both its token and webhook secret are set as Worker secrets. */
export const botReady = (env: Env) => Boolean(env.TG_BOT_TOKEN && env.TG_WEBHOOK_SECRET);

export const appUrl = (env: Env) => (env.APP_URL || env.BETTER_AUTH_URL).replace(/\/+$/, '');

export async function linkedChat(env: Env, ws: string) {
  return env.DB.prepare('SELECT chat_id, username, created_at FROM tg_link WHERE workspace_id = ?').bind(ws).first<{ chat_id: string; username: string | null; created_at: number }>();
}

/**
 * Sends a plain-text message to the workspace's linked chat. Returns the message id, or null when there is no
 * link or Telegram refused. Never throws: an alert must not break the work that triggered it.
 */
export async function notify(env: Env, ws: string, text: string, replyMarkup?: unknown): Promise<number | null> {
  if (!botReady(env)) return null;
  const link = await linkedChat(env, ws);
  if (!link) return null;
  try {
    const r = await tgCall<{ message_id: number }>(env.TG_BOT_TOKEN!, 'sendMessage', {
      chat_id: link.chat_id, text: text.slice(0, 4096), link_preview_options: { is_disabled: true }, ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return r.message_id;
  } catch (e) {
    // 403 = the user blocked the bot: drop the link so we stop trying.
    if (e instanceof Error && 'status' in e && (e as { status: number }).status === 403) {
      await env.DB.prepare('DELETE FROM tg_link WHERE workspace_id = ?').bind(ws).run();
    }
    console.error('tg notify failed', e instanceof Error && 'status' in e ? (e as { status: number }).status : 0);
    return null;
  }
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
 * One D1 read per call; Telegram is called only when the address or secret changed since the last success.
 * Never throws: it tries again on the next tick.
 */
export async function ensureWebhook(env: Env): Promise<boolean> {
  if (!botReady(env)) return false;
  try {
    const url = `${appUrl(env)}/api/telegram/webhook`;
    const want = await sha256(`${url}\n${env.TG_WEBHOOK_SECRET}\n${env.TG_BOT_TOKEN}`);
    const row = await env.DB.prepare("SELECT value FROM app_setting WHERE key = 'tg_webhook'").first<{ value: string }>();
    if (row?.value === want) return false;
    await tgCall(env.TG_BOT_TOKEN!, 'setWebhook', { url, secret_token: env.TG_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
    await tgCall(env.TG_BOT_TOKEN!, 'setMyCommands', {
      commands: [
        { command: 'start', description: 'Link this chat' },
        { command: 'stop', description: 'Unlink this chat' },
        { command: 'help', description: 'What this bot does' },
      ],
    });
    await env.DB.prepare("INSERT INTO app_setting (key, value, updated_at) VALUES ('tg_webhook', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(want, Date.now()).run();
    return true;
  } catch {
    return false;
  }
}
