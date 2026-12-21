import type { Env } from '../env';
import { newId, now } from '../ids';
import { getSwitch } from './admin';
import { linkChat, linkedChat } from './telegram';

/**
 * Accounts that start in Telegram: no email, no password. Telegram vouches for the person (webhook secret or signed
 * Mini App data), and an "account" row (providerId 'telegram', accountId = their Telegram id) is their sign-in. That row
 * is separate from tg_link, so unlinking the bot's messages never locks anyone out.
 *
 * user.email can't be empty, so these get a placeholder on a reserved domain that can never receive mail. Its UNIQUE
 * index also stops two taps at once from making two accounts. Nobody can sign up with that domain (see auth.ts).
 */
const PLACEHOLDER = '@telegram.invalid';
export const placeholderEmail = (tgId: string) => `tg${tgId}${PLACEHOLDER}`;
export const isPlaceholder = (email: string) => email.trim().toLowerCase().endsWith(PLACEHOLDER);

export interface TgPerson { id: string; username: string | null; name?: string | null }

const ownerOf = async (env: Env, tgId: string) =>
  (await env.DB.prepare(`SELECT userId FROM "account" WHERE providerId = 'telegram' AND accountId = ? LIMIT 1`).bind(tgId).first<{ userId: string }>())?.userId ?? null;

/** Who this Telegram person is here: their own account, else the one account their chat is linked to. */
export async function findTelegramUser(env: Env, tgId: string): Promise<{ userId: string | null; many: boolean }> {
  const own = await ownerOf(env, tgId);
  if (own) return { userId: own, many: false };
  const { results } = await env.DB.prepare('SELECT DISTINCT user_id FROM tg_link WHERE chat_id = ? LIMIT 2').bind(tgId).all<{ user_id: string }>();
  return { userId: results.length === 1 ? results[0]!.user_id : null, many: results.length > 1 };
}

export const firstWorkspace = async (env: Env, userId: string) =>
  (await env.DB.prepare('SELECT workspace_id FROM workspace_member WHERE user_id = ? ORDER BY rowid LIMIT 1').bind(userId).first<{ workspace_id: string }>())?.workspace_id ?? null;

export type Entry = { state: 'created' | 'existing'; userId: string } | { state: 'closed' } | { state: 'many' };

/** Finds this person's account, or makes one with its workspace and links the chat. */
export async function enterFromTelegram(env: Env, who: TgPerson): Promise<Entry> {
  const found = await findTelegramUser(env, who.id);
  if (found.userId) return { state: 'existing', userId: found.userId };
  if (found.many) return { state: 'many' };
  if (await getSwitch(env, 'signups_closed')) return { state: 'closed' };
  const userId = newId('u');
  const ws = newId('ws');
  const at = new Date().toISOString(); // how Better Auth stores dates in SQLite
  const name = (who.name?.trim() || who.username || 'Telegram user').slice(0, 80);
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)').bind(userId, name, placeholderEmail(who.id), at, at),
      env.DB.prepare(`INSERT INTO "account" (id, accountId, providerId, userId, createdAt, updatedAt) VALUES (?, ?, 'telegram', ?, ?, ?)`).bind(newId('ac'), who.id, userId, at, at),
      env.DB.prepare('INSERT INTO workspace (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').bind(ws, 'My workspace', userId, now()),
      env.DB.prepare("INSERT INTO workspace_member (workspace_id, user_id, role) VALUES (?, ?, 'owner')").bind(ws, userId),
    ]);
  } catch (e) {
    const winner = await ownerOf(env, who.id); // a second tap at the same moment got there first
    if (winner) return { state: 'existing', userId: winner };
    throw e;
  }
  await linkChat(env, ws, userId, who.id, who.username);
  return { state: 'created', userId };
}

/** Start was tapped: bring the bot's messages back if this person had unlinked them. */
export async function relinkOnStart(env: Env, userId: string, who: TgPerson) {
  const ws = await firstWorkspace(env, userId);
  if (ws && !(await linkedChat(env, ws))) await linkChat(env, ws, userId, who.id, who.username);
}

// Anything here means someone worked in the workspace, so it is never removed on its own.
const WORK = ['ai_key', 'workspace_source', 'draft', 'post', 'rule', 'media', 'prompt', 'style', 'oauth_app', 'model_setting', 'item_state'];

/**
 * Before a chat is linked to `userId`: if that Telegram person already has an account of their own, an untouched one
 * (made by tapping Start) gives way. One with an email, a paid plan or any work in it stays, and linking is refused.
 */
export async function makeWayForLink(env: Env, tgId: string, userId: string): Promise<boolean> {
  const own = await ownerOf(env, tgId);
  if (!own || own === userId) return true;
  const inWs = 'workspace_id IN (SELECT id FROM workspace WHERE owner_id = ?1)';
  const row = await env.DB.prepare(
    `SELECT u.email, EXISTS (SELECT 1 FROM workspace WHERE owner_id = ?1 AND plan <> 'free') OR ${WORK.map((t) => `EXISTS (SELECT 1 FROM ${t} WHERE ${inWs})`).join(' OR ')}
       OR EXISTS (SELECT 1 FROM channel WHERE ${inWs} AND COALESCE(json_extract(config_json, '$.inbox'), '') <> '1') AS used FROM "user" u WHERE u.id = ?1`,
  ).bind(own).first<{ email: string; used: number }>();
  if (!row || row.used || !isPlaceholder(row.email)) return false;
  await deleteUser(env, own);
  return true;
}

export const LINK_TAKEN = 'This Telegram already has its own Quilark account with work in it. Open that one in Telegram and delete it in Settings first, or keep using it.';

/**
 * Takes away every way in through Telegram, and signs out every device but `keepSession`. After a password reset (the
 * owner of the address takes the account back) and when someone with an email unlinks Telegram.
 */
export async function dropTelegram(env: Env, userId: string, keepSession = '') {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM "account" WHERE userId = ? AND providerId = 'telegram'`).bind(userId),
    env.DB.prepare('DELETE FROM tg_link WHERE user_id = ?1 OR workspace_id IN (SELECT id FROM workspace WHERE owner_id = ?1)').bind(userId),
    env.DB.prepare('DELETE FROM tg_code WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM "session" WHERE userId = ? AND id <> ?').bind(userId, keepSession),
  ]);
}

/** Removes a user and every workspace they own, with everything in it. */
export async function deleteUser(env: Env, userId: string) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM audit_log WHERE workspace_id IN (SELECT id FROM workspace WHERE owner_id = ?)').bind(userId),
    env.DB.prepare('DELETE FROM workspace WHERE owner_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(userId),
  ]);
}
