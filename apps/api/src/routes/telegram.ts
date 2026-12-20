import { Hono, type Context } from 'hono';
import { parseCallback, parseStart, tgCall } from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { approveRun, regenerateRun, skipRun, type Decision } from '../data/automation';
import { retryPost } from '../data/queue';
import { allow } from '../data/rate-limit';
import { botReady, closeMessage, ensureInboxChannel, linkedChat, notify } from '../data/telegram';
import { newId, now } from '../ids';

// ---------- Linking (signed-in app) ----------

export const telegram = new Hono<AppEnv>();

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_TTL_MS = 10 * 60_000;

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

telegram.get('/telegram', async (c) => {
  const link = await linkedChat(c.env, c.var.workspaceId);
  return c.json({
    ready: botReady(c.env), bot: c.env.TG_BOT_USERNAME ?? null,
    linked: link ? { username: link.username, linkedAt: link.created_at } : null,
  });
});

telegram.post('/telegram/link', async (c) => {
  if (!botReady(c.env)) return c.json({ error: 'The Telegram bot is not set up on this server.' }, 400);
  if (!(await allow(c.env, `tgcode:${c.var.workspaceId}`, 5, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  const code = newCode();
  const expiresAt = now() + CODE_TTL_MS;
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM tg_code WHERE workspace_id = ? OR expires_at < ?').bind(c.var.workspaceId, now()),
    c.env.DB.prepare('INSERT INTO tg_code (code_hash, workspace_id, user_id, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(code), c.var.workspaceId, c.var.userId, expiresAt),
  ]);
  const bot = c.env.TG_BOT_USERNAME;
  return c.json({ code, url: bot ? `https://t.me/${bot}?start=${code}` : null, expiresAt });
});

telegram.delete('/telegram/link', async (c) => {
  await c.env.DB.prepare('DELETE FROM tg_link WHERE workspace_id = ?').bind(c.var.workspaceId).run();
  return c.body(null, 204);
});

telegram.post('/telegram/test', async (c) => {
  if (!(await allow(c.env, `tgtest:${c.var.workspaceId}`, 3, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  const id = await notify(c.env, c.var.workspaceId, 'Test from Quilark. Alerts and drafts will arrive here.');
  return id ? c.json({ ok: true }) : c.json({ error: 'Could not send. Link Telegram again.' }, 400);
});

// ---------- Webhook (called by Telegram) ----------

export const telegramWebhook = new Hono<AppEnv>();

function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i]! ^ y[i]!;
  return d === 0;
}

const HELP = 'Quilark sends new drafts and failure alerts here.\n\nLink: open Quilark → Settings → Link Telegram.\n/stop unlinks this chat.';

const reply = (env: Env, chatId: number | string, text: string) =>
  tgCall(env.TG_BOT_TOKEN!, 'sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } }).catch(() => null);

/** Runs slow work after the response when the runtime allows it (Telegram retries if we answer late). */
function later(c: Context<AppEnv>, p: Promise<unknown>) {
  try {
    c.executionCtx.waitUntil(p);
    return Promise.resolve();
  } catch {
    return p; // no execution context (tests)
  }
}

async function handleMessage(env: Env, msg: any) {
  const chat = msg?.chat;
  if (!chat || chat.type !== 'private' || typeof msg.text !== 'string') return;
  const chatId = String(chat.id);
  const code = parseStart(msg.text);
  if (code !== null) {
    if (!code) return reply(env, chatId, HELP);
    if (!(await allow(env, `tglink:${chatId}`, 5, 10 * 60_000))) return reply(env, chatId, 'Too many tries. Wait 10 minutes.');
    const row = await env.DB.prepare('DELETE FROM tg_code WHERE code_hash = ? AND expires_at > ? RETURNING workspace_id, user_id')
      .bind(await sha256(code.toUpperCase()), now()).first<{ workspace_id: string; user_id: string }>();
    if (!row) return reply(env, chatId, 'That code is wrong or expired. Get a new one in the app.');
    const username = typeof msg.from?.username === 'string' ? `@${msg.from.username}`.slice(0, 40) : null;
    await env.DB.prepare(
      `INSERT INTO tg_link (workspace_id, user_id, chat_id, username, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET user_id = excluded.user_id, chat_id = excluded.chat_id, username = excluded.username, created_at = excluded.created_at`,
    ).bind(row.workspace_id, row.user_id, chatId, username, now()).run();
    await env.DB.prepare('INSERT INTO audit_log (id, workspace_id, user_id, action, target, at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(newId('au'), row.workspace_id, row.user_id, 'telegram.link', null, now()).run();
    const inbox = await ensureInboxChannel(env, row.workspace_id, row.user_id, chatId, username).catch(() => null);
    return reply(env, chatId, `Linked. New drafts and alerts will arrive here.${inbox ? '\nPosts sent to your “Telegram inbox” channel arrive here too.' : ''}\n/stop unlinks.`);
  }
  if (/^\/stop(@\w+)?\s*$/.test(msg.text.trim())) {
    await env.DB.prepare('DELETE FROM tg_link WHERE chat_id = ?').bind(chatId).run();
    return reply(env, chatId, 'Unlinked. You will get no more messages here.');
  }
  return reply(env, chatId, HELP);
}

async function handleCallback(c: Context<AppEnv>, cq: any) {
  const env = c.env;
  const answer = (text: string) => tgCall(env.TG_BOT_TOKEN!, 'answerCallbackQuery', { callback_query_id: cq.id, text: text.slice(0, 190) }).catch(() => null);
  const parsed = parseCallback(cq?.data);
  const chatId = cq?.message?.chat?.id;
  const messageId = cq?.message?.message_id;
  if (!parsed || chatId === undefined) return answer('Unknown button.');
  const table = parsed.action === 'retry' ? 'post' : 'automation_run';
  const owner = await env.DB.prepare(`SELECT workspace_id FROM ${table} WHERE id = ?`).bind(parsed.id).first<{ workspace_id: string }>();
  const link = owner ? await linkedChat(env, owner.workspace_id) : null;
  // Only the chat linked to that workspace may act on it.
  if (!owner || !link || link.chat_id !== String(chatId)) return answer('Not linked to this chat.');
  const ws = owner.workspace_id;
  const original = typeof cq.message?.text === 'string' ? cq.message.text : '';
  const close = (line: string) => (messageId ? closeMessage(env, chatId, messageId, `${original}\n\n— ${line}`) : Promise.resolve());

  if (parsed.action === 'retry') {
    await answer('Retrying…');
    return later(c, retryPost(env, ws, parsed.id).then((r) => close(!r ? 'Already handled.' : r.outcome === 'sent' ? 'Sent.' : r.outcome === 'retry' ? 'Will retry soon.' : 'Failed again.')));
  }
  if (parsed.action === 're') {
    await answer('Rewriting…');
    return later(c, regenerateRun(env, ws, parsed.id).then((d) => (d.ok ? close('Rewritten. See the new version below.') : reply(env, chatId, d.error))));
  }
  const d: Decision = parsed.action === 'skip' ? await skipRun(env, ws, parsed.id) : await approveRun(env, ws, parsed.id, parsed.action === 'later' ? 3_600_000 : 0);
  await answer(d.ok ? d.text : d.error);
  if (d.ok) await close(d.text);
  else if (d.error === 'Already handled.') await close('Already handled.');
}

telegramWebhook.post('/', async (c) => {
  if (!botReady(c.env)) return c.json({ error: 'Not found' }, 404);
  if (!sameSecret(c.req.header('x-telegram-bot-api-secret-token') ?? '', c.env.TG_WEBHOOK_SECRET!)) return c.json({ error: 'Forbidden' }, 403);
  const update: any = await c.req.json().catch(() => null);
  try {
    if (update?.callback_query) await handleCallback(c, update.callback_query);
    else if (update?.message) await handleMessage(c.env, update.message);
  } catch (e) {
    console.error('tg webhook', e instanceof Error ? e.name : 'error');
  }
  // Always 200 so Telegram doesn't redeliver the same update.
  return c.json({ ok: true });
});
