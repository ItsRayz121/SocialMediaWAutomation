import { Hono, type Context } from 'hono';
import { menuKeyboard, parseCallback, POST_ACTIONS, parseStart, tgCall, verifyInitData } from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { approveRun, regenerateRun, runText, skipRun, unslopRun, type Decision } from '../data/automation';
import { rewritePost } from '../data/inbox-post';
import { retryPost } from '../data/queue';
import { allow } from '../data/rate-limit';
import { audit } from '../data/audit';
import { appUrl, botReady, closeMessage, linkChat, linkedChat, notify, setBlocked } from '../data/telegram';
import { enterFromTelegram, findTelegramUser, isPlaceholder, LINK_TAKEN, makeWayForLink, relinkOnStart, type TgPerson } from '../data/telegram-account';
import { now } from '../ids';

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
    linked: link ? { username: link.username, linkedAt: link.created_at, blocked: !!link.blocked_at } : null,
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

// One tap when the app is open inside Telegram: Telegram's signed data says which account it is, so no code is needed.
telegram.post('/telegram/link/app', async (c) => {
  if (!botReady(c.env)) return c.json({ error: 'The Telegram bot is not set up on this server.' }, 400);
  if (!(await allow(c.env, `tgcode:${c.var.workspaceId}`, 5, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  const body: any = await c.req.json().catch(() => ({}));
  const who = await verifyInitData(body?.initData, c.env.TG_BOT_TOKEN!, 24 * 3_600_000);
  if (!who) return c.json({ error: 'Telegram didn’t confirm who you are. Close the app and open it again.' }, 400);
  if (!(await makeWayForLink(c.env, who.id, c.var.userId))) return c.json({ error: LINK_TAKEN }, 409);
  await linkChat(c.env, c.var.workspaceId, c.var.userId, who.id, who.username);
  return c.json({ ok: true });
});

telegram.delete('/telegram/link', async (c) => {
  const r = await c.env.DB.prepare('DELETE FROM tg_link WHERE workspace_id = ?').bind(c.var.workspaceId).run();
  if (r.meta.changes) await audit(c.env, c.var.workspaceId, c.var.userId, 'telegram.unlink', c.var.workspaceId).run();
  return c.body(null, 204);
});

telegram.post('/telegram/test', async (c) => {
  if (!(await allow(c.env, `tgtest:${c.var.workspaceId}`, 3, 10 * 60_000))) return c.json({ error: 'Too many tries. Try again in a few minutes.' }, 429);
  const id = await notify(c.env, c.var.workspaceId, 'Test from Quilark. Alerts and drafts will arrive here.', menuKeyboard(appUrl(c.env)));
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

const HELP = 'Quilark sends new drafts and failure alerts here. You approve them with one tap.';
const NOT_LINKED = 'Send /start and your account is ready. No email or password.';
const MANY = 'This Telegram is linked to more than one account. Open the app and sign in with your email.';
const CLOSED = 'New accounts are closed for now. Try again later.';

const reply = (env: Env, chatId: number | string, text: string, menu = false) => {
  const keyboard = menu ? menuKeyboard(appUrl(env)) : undefined;
  return tgCall(env.TG_BOT_TOKEN!, 'sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...(keyboard ? { reply_markup: keyboard } : {}) }).catch(() => null);
};

/** The menu, with how many drafts wait. Any message brings it up, so nobody has to know a command. */
async function sendMenu(env: Env, chatId: string, lead = HELP) {
  const row = await env.DB.prepare(
    `SELECT COUNT(DISTINCT l.workspace_id) AS links, COUNT(r.id) AS waiting FROM tg_link l
     LEFT JOIN automation_run r ON r.workspace_id = l.workspace_id AND r.status = 'awaiting' WHERE l.chat_id = ?`,
  ).bind(chatId).first<{ links: number; waiting: number }>();
  const n = row?.waiting ?? 0;
  const state = !row?.links ? ((await findTelegramUser(env, chatId)).userId ? 'Messages are off. Send /start to turn them back on.' : NOT_LINKED) : n ? `${n} ${n === 1 ? 'draft needs' : 'drafts need'} you.` : 'Nothing needs you right now.';
  return reply(env, chatId, `${lead}\n\n${state}`, true);
}

/** "sam@example.com" → "sa•••@example.com": enough to notice a link to someone else's account. */
const maskEmail = (e: string) => e.replace(/^(.{1,2})[^@]*/, '$1•••');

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
  await setBlocked(env, chatId, false); // they wrote to us, so we aren't blocked
  const code = parseStart(msg.text);
  // In a private chat the chat id is the person's Telegram id.
  const who: TgPerson = {
    id: chatId, username: typeof msg.from?.username === 'string' ? `@${msg.from.username}`.slice(0, 40) : null,
    name: typeof msg.from?.first_name === 'string' ? msg.from.first_name : null,
  };
  if (code) {
    if (!(await allow(env, `tglink:${chatId}`, 5, 10 * 60_000))) return reply(env, chatId, 'Too many tries. Wait 10 minutes.');
    const row = await env.DB.prepare('DELETE FROM tg_code WHERE code_hash = ? AND expires_at > ? RETURNING workspace_id, user_id')
      .bind(await sha256(code.toUpperCase()), now()).first<{ workspace_id: string; user_id: string }>();
    if (!row) return reply(env, chatId, 'That code is wrong or expired. Get a new one in the app.');
    if (!(await makeWayForLink(env, chatId, row.user_id))) return reply(env, chatId, LINK_TAKEN, true);
    const inbox = await linkChat(env, row.workspace_id, row.user_id, chatId, who.username);
    const user = await env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(row.user_id).first<{ email: string }>();
    return reply(env, chatId, `Linked to ${user && !isPlaceholder(user.email) ? maskEmail(user.email) : 'your account'}. New drafts and alerts will arrive here.${inbox ? '\nPosts sent to your “Telegram inbox” channel arrive here too.' : ''}`, true);
  }
  if (code === '') {
    if (!(await allow(env, `tgstart:${chatId}`, 10, 10 * 60_000))) return;
    const entry = await enterFromTelegram(env, who);
    if (entry.state === 'closed') return reply(env, chatId, CLOSED);
    if (entry.state === 'many') return sendMenu(env, chatId, MANY);
    if (entry.state === 'created') {
      return reply(env, chatId, `Your Quilark account is ready. No email or password needed.\n\nTap Open to set up your first automation. Drafts and alerts arrive here.\n\nWant the website too? Add an email in Settings.\nTerms: ${appUrl(env)}/terms`, true);
    }
    await relinkOnStart(env, entry.userId, who);
    return sendMenu(env, chatId);
  }
  // Older messages still show /stop, and Telegram makes it tappable. It must never cut the connection.
  if (/^\/stop(@\w+)?\s*$/.test(msg.text.trim())) return sendMenu(env, chatId, 'Nothing was changed. To unlink, open Settings.');
  return sendMenu(env, chatId);
}

/** Telegram tells us when someone blocks or unblocks the bot in their private chat. */
async function handleMember(env: Env, m: any) {
  if (m?.chat?.type !== 'private') return;
  const status = m.new_chat_member?.status;
  if (status === 'kicked') await setBlocked(env, String(m.chat.id), true);
  else if (status === 'member') await setBlocked(env, String(m.chat.id), false);
}

async function handleCallback(c: Context<AppEnv>, cq: any) {
  const env = c.env;
  const answer = (text: string) => tgCall(env.TG_BOT_TOKEN!, 'answerCallbackQuery', { callback_query_id: cq.id, text: text.slice(0, 190) }).catch(() => null);
  const parsed = parseCallback(cq?.data);
  const chatId = cq?.message?.chat?.id;
  const messageId = cq?.message?.message_id;
  if (!parsed || chatId === undefined) return answer('Unknown button.');
  const table = POST_ACTIONS.has(parsed.action) ? 'post' : 'automation_run';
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
  if (parsed.action === 'cp' || parsed.action === 'pc') {
    const text = parsed.action === 'cp' ? await runText(env, ws, parsed.id)
      : (await env.DB.prepare('SELECT text FROM post WHERE id = ?').bind(parsed.id).first<{ text: string }>())?.text;
    if (!text) return answer('That text is gone.');
    await answer('Tap the text below to copy it.');
    // A "pre" entity makes Telegram copy the whole block on tap. Offsets count UTF-16 units, like JS string length.
    const body = text.slice(0, 4096);
    return tgCall(env.TG_BOT_TOKEN!, 'sendMessage', { chat_id: chatId, text: body, entities: [{ type: 'pre', offset: 0, length: body.length }], link_preview_options: { is_disabled: true } }).catch(() => null);
  }
  if (parsed.action !== 'ok' && parsed.action !== 'later' && parsed.action !== 'skip') {
    // The rest write with AI. One at a time per message, so a double tap costs one call.
    if (!(await allow(env, `tgre:${parsed.id}`, 1, 15_000))) return answer('Still working on it…');
    if (!(await allow(env, `gen:${ws}`, 20, 60_000))) return answer('Too many requests. Try again in a minute.');
    await answer(parsed.action === 'un' || parsed.action === 'pu' ? 'Unslopping…' : 'Rewriting…');
    if (parsed.action === 'pr' || parsed.action === 'pu') {
      const msg = { chatId, messageId, photo: Array.isArray(cq.message?.photo) };
      return later(c, rewritePost(env, ws, parsed.id, parsed.action === 'pr' ? 'regenerate' : 'unslop', msg).then((error) => (error ? reply(env, chatId, error) : null)));
    }
    const work = parsed.action === 're' ? regenerateRun(env, ws, parsed.id) : unslopRun(env, ws, parsed.id);
    return later(c, work.then((d) => (d.ok ? close('Rewritten. See the new version below.') : reply(env, chatId, d.error))));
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
    else if (update?.my_chat_member) await handleMember(c.env, update.my_chat_member);
  } catch (e) {
    console.error('tg webhook', e instanceof Error ? e.name : 'error');
  }
  // Always 200 so Telegram doesn't redeliver the same update.
  return c.json({ ok: true });
});
