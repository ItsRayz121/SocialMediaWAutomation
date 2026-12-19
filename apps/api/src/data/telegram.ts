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
