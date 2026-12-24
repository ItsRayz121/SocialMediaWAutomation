import { Hono, type Context } from 'hono';
import { chatText, menuKeyboard, MENU_ACTIONS, parseCallback, POST_ACTIONS, parseStart, tgCall, verifyInitData } from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { approveRun, postNow, quietReason, regenerateRun, runText, skipRun, unslopRun, type Decision } from '../data/automation';
import { rewritePost } from '../data/inbox-post';
import { resendLatest, retryPost } from '../data/queue';
import { allow } from '../data/rate-limit';
import { audit } from '../data/audit';
import { appUrl, botReady, closeMessage, linkChat, linkedChat, notify, setBlocked } from '../data/telegram';
import { dropTelegram, enterFromTelegram, findTelegramUser, isPlaceholder, LINK_TAKEN, makeWayForLink, relinkOnStart, type TgPerson } from '../data/telegram-account';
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
  const own = link ? null : await c.env.DB.prepare(`SELECT 1 FROM "account" a JOIN "user" u ON u.id = a.userId WHERE a.userId = ? AND a.providerId = 'telegram' AND u.email NOT LIKE '%@telegram.invalid'`).bind(c.var.userId).first();
  return c.json({
    signIn: !!own, // messages are off, but that Telegram can still open this account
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
  const who = await verifyInitData(body?.initData, c.env.TG_BOT_TOKEN!, 10 * 60_000);
  if (!who) return c.json({ error: 'Telegram didn’t confirm who you are. Close the app and open it again.' }, 400);
  if (!(await makeWayForLink(c.env, who.id, c.var.userId))) return c.json({ error: LINK_TAKEN }, 409);
  await linkChat(c.env, c.var.workspaceId, c.var.userId, who.id, who.username);
  return c.json({ ok: true });
});

telegram.delete('/telegram/link', async (c) => {
  // With an email there is another way in, so Unlink removes Telegram's too. Without one it only stops the messages.
  const user = await c.env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(c.var.userId).first<{ email: string }>();
  const r = await c.env.DB.prepare('DELETE FROM tg_link WHERE workspace_id = ?').bind(c.var.workspaceId).run();
  const full = !!user && !isPlaceholder(user.email);
  if (full) await dropTelegram(c.env, c.var.userId, c.var.sessionId);
  if (full || r.meta.changes) await audit(c.env, c.var.workspaceId, c.var.userId, 'telegram.unlink', c.var.workspaceId).run();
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
  const { results: spaces } = await env.DB.prepare('SELECT workspace_id FROM tg_link WHERE chat_id = ? LIMIT 2').bind(chatId).all<{ workspace_id: string }>();
  const quiet = spaces.length === 1 ? await quietReason(env, spaces[0]!.workspace_id) : '';
  return reply(env, chatId, [`${lead}\n\n${state}`, quiet].filter(Boolean).join('\n'), true);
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

/** Start: opens this person's account, making it the first time. */
async function begin(env: Env, who: TgPerson) {
  const chatId = who.id;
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

const personOf = (from: any, chatId: string): TgPerson => ({
  id: chatId, username: typeof from?.username === 'string' ? `@${from.username}`.slice(0, 40) : null,
  name: typeof from?.first_name === 'string' ? from.first_name : null,
});

const BAD_CODE = 'That code is wrong or expired. Get a new one in the app.';
type CodeRow = { workspace_id: string; user_id: string };

/** Uses up a code and links the chat. Only after the person agreed, or when the account is already theirs. */
async function useCode(env: Env, who: TgPerson, code: string): Promise<{ text: string; ok: boolean }> {
  const row = await env.DB.prepare('DELETE FROM tg_code WHERE code_hash = ? AND expires_at > ? RETURNING workspace_id, user_id')
    .bind(await sha256(code), now()).first<CodeRow>();
  if (!row) return { ok: false, text: BAD_CODE };
  if (!(await makeWayForLink(env, who.id, row.user_id))) return { ok: false, text: LINK_TAKEN };
  const inbox = await linkChat(env, row.workspace_id, row.user_id, who.id, who.username);
  const user = await env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(row.user_id).first<{ email: string }>();
  return { ok: true, text: `Linked to ${user && !isPlaceholder(user.email) ? maskEmail(user.email) : 'your account'}. New drafts and alerts will arrive here.${inbox ? '\nPosts sent to your “Telegram inbox” channel arrive here too.' : ''}` };
}

/**
 * A link with a code can come from anyone, and Telegram shows only a Start button. So say whose account it is and change
 * nothing until they tap Connect: otherwise a stranger's "invite" would put them in the stranger's account.
 */
async function askToLink(env: Env, who: TgPerson, code: string) {
  const row = await env.DB.prepare('SELECT c.user_id, u.email FROM tg_code c JOIN "user" u ON u.id = c.user_id WHERE c.code_hash = ? AND c.expires_at > ?')
    .bind(await sha256(code), now()).first<{ user_id: string; email: string }>();
  if (!row) return reply(env, who.id, BAD_CODE);
  const mine = await findTelegramUser(env, who.id);
  if (mine.userId === row.user_id) return reply(env, who.id, (await useCode(env, who, code)).text, true);
  // An account with no email already belongs to the one Telegram person who started it.
  if (isPlaceholder(row.email)) return reply(env, who.id, 'That link belongs to someone else’s Quilark account, so nothing was connected. Send /start to open your own.');
  return tgCall(env.TG_BOT_TOKEN!, 'sendMessage', {
    chat_id: who.id, link_preview_options: { is_disabled: true },
    text: `Connect this Telegram to the Quilark account ${maskEmail(row.email)}?\n\nOnly tap Connect if that is your email and you just tapped Link Telegram yourself. Whoever owns that account can use the keys and channels you add to it.${mine.userId ? '\n\nIf the account you have here is still empty, it is replaced.' : ''}`,
    reply_markup: { inline_keyboard: [[{ text: 'Connect', callback_data: `link:${code}` }], [{ text: 'No, use my own account', callback_data: `nolink:${code}` }]] },
  }).catch(() => null);
}

/** Connect / No under that question. Returns false when the button is another kind. */
async function linkAnswer(env: Env, cq: any): Promise<boolean> {
  const m = /^(link|nolink):([A-Z0-9]{10})$/.exec(typeof cq?.data === 'string' ? cq.data : '');
  if (!m) return false;
  const chat = cq.message?.chat;
  if (chat?.type !== 'private' || String(chat.id) !== String(cq.from?.id)) return true;
  const who = personOf(cq.from, String(chat.id));
  await tgCall(env.TG_BOT_TOKEN!, 'answerCallbackQuery', { callback_query_id: cq.id }).catch(() => null);
  const close = (text: string) => (cq.message.message_id ? closeMessage(env, chat.id, cq.message.message_id, text) : Promise.resolve());
  if (m[1] === 'nolink') {
    await close('Not connected.');
    await begin(env, who);
    return true;
  }
  const r = await useCode(env, who, m[2]!);
  await close(r.ok ? 'Connected.' : 'Not connected.');
  await reply(env, who.id, r.text, true);
  return true;
}

async function handleMessage(env: Env, msg: any) {
  const chat = msg?.chat;
  if (!chat || chat.type !== 'private' || typeof msg.text !== 'string') return;
  const chatId = String(chat.id);
  await setBlocked(env, chatId, false); // they wrote to us, so we aren't blocked
  const code = parseStart(msg.text);
  // In a private chat the chat id is the person's Telegram id.
  const who = personOf(msg.from, chatId);
  if (code) {
    if (!(await allow(env, `tglink:${chatId}`, 5, 10 * 60_000))) return reply(env, chatId, 'Too many tries. Wait 10 minutes.');
    return askToLink(env, who, code.toUpperCase());
  }
  if (code === '') return begin(env, who);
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
  if (await linkAnswer(env, cq)) return;
  const answer = (text: string) => tgCall(env.TG_BOT_TOKEN!, 'answerCallbackQuery', { callback_query_id: cq.id, text: text.slice(0, 190) }).catch(() => null);
  const parsed = parseCallback(cq?.data);
  const chatId = cq?.message?.chat?.id;
  const messageId = cq?.message?.message_id;
  if (!parsed || chatId === undefined) return answer('Unknown button.');
  if (MENU_ACTIONS.has(parsed.action)) {
    const { results } = await env.DB.prepare('SELECT workspace_id FROM tg_link WHERE chat_id = ?').bind(String(chatId)).all<{ workspace_id: string }>();
    const spaces = results.map((r) => r.workspace_id);
    if (!spaces.length) return answer('Send /start first.');
    if (!(await allow(env, `tgmenu:${chatId}`, 10, 60_000))) return answer('Too many taps. Try again in a minute.');
    if (parsed.action === 'last') {
      await answer('Sending your latest post…');
      return later(c, resendLatest(env, spaces, String(chatId)).then((sent) => (sent ? null : reply(env, chatId, 'No posts yet. Tap Post now.'))).catch(() => reply(env, chatId, 'Could not send it. Try again.')));
    }
    if (spaces.length > 1) return answer(MANY);
    const d = await postNow(env, spaces[0]!);
    await answer(d.ok ? d.text : d.error);
    return d.work ? later(c, d.work) : undefined;
  }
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
    const raw = parsed.action === 'cp' ? await runText(env, ws, parsed.id)
      : (await env.DB.prepare('SELECT text FROM post WHERE id = ?').bind(parsed.id).first<{ text: string }>())?.text;
    const text = raw && (chatText(raw) || raw);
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
