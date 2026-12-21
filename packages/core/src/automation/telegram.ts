import { redact } from '../redact';
import { PLATFORMS, type PlatformId } from '../studio/platforms';

// The app's own companion bot. Its token is a Worker secret; users link a private chat with a one-time code.

export class TelegramError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'TelegramError';
  }
}

/** One Bot API call. Errors never contain the token. */
export async function tgCall<T = any>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new TelegramError(0, redact(`Telegram unreachable: ${e instanceof Error ? e.message : 'network error'}`, [token]));
  }
  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new TelegramError(res.status, redact(String(data?.description ?? `HTTP ${res.status}`).slice(0, 200), [token]));
  return data.result as T;
}

/** ok…un act on an automation run (a draft waiting for you); retry, pc, pr and pu act on a post. */
export type CallbackAction = 'ok' | 'later' | 're' | 'skip' | 'cp' | 'un' | 'retry' | 'pc' | 'pr' | 'pu';
const ACTIONS = new Set<CallbackAction>(['ok', 'later', 're', 'skip', 'cp', 'un', 'retry', 'pc', 'pr', 'pu']);
export const POST_ACTIONS: ReadonlySet<CallbackAction> = new Set(['retry', 'pc', 'pr', 'pu']);

/** callback_data is capped at 64 bytes by Telegram. */
export const callbackData = (action: CallbackAction, id: string) => `${action}:${id}`;

export function parseCallback(data: unknown): { action: CallbackAction; id: string } | null {
  if (typeof data !== 'string' || data.length > 64) return null;
  const m = /^([a-z]+):([\w-]{3,60})$/.exec(data);
  if (!m || !ACTIONS.has(m[1] as CallbackAction)) return null;
  return { action: m[1] as CallbackAction, id: m[2]! };
}

/** "/start CODE" or "/start@Bot CODE" → "CODE"; "/start" → ""; anything else → null. */
export function parseStart(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const m = /^\/start(?:@\w+)?(?:\s+(\S{1,64}))?\s*$/.exec(text.trim());
  return m ? (m[1] ?? '') : null;
}

export interface TgButton { text: string; callback_data?: string; url?: string; web_app?: { url: string }; copy_text?: { text: string } }

/** Opens a screen of the app inside Telegram. null without https (localhost): Telegram refuses those buttons. */
export const appButton = (text: string, appUrl: string, to = '/'): TgButton | null =>
  (/^https:\/\//.test(appUrl) ? { text, web_app: { url: `${appUrl.replace(/\/+$/, '')}/open${to === '/' ? '' : `?to=${encodeURIComponent(to)}`}` } } : null);

/** The bot's menu: the four places people go from a chat. */
export function menuKeyboard(appUrl: string): { inline_keyboard: TgButton[][] } | undefined {
  const b = (text: string, to: string) => appButton(text, appUrl, to)!;
  if (!appButton('', appUrl)) return undefined;
  return { inline_keyboard: [[b('Open Quilark', '/')], [b('Drafts to approve', '/automations'), b('New post', '/studio')], [b('Settings', '/settings')]] };
}

/** Telegram copies up to 256 characters straight from a button. Longer text is sent back as a tap-to-copy message. */
const COPY_MAX = 256;
const copyButton = (text: string, action: 'cp' | 'pc', id: string): TgButton =>
  (text && text.length <= COPY_MAX ? { text: 'Copy', copy_text: { text } } : { text: 'Copy', callback_data: callbackData(action, id) });

export function approvalKeyboard(runId: string, draftId: string, appUrl: string, text = '') {
  const skip: TgButton = { text: 'Skip', callback_data: callbackData('skip', runId) };
  const edit = appButton('Edit', appUrl, `/studio/${draftId}`);
  const rows: TgButton[][] = [
    [{ text: 'Approve', callback_data: callbackData('ok', runId) }, { text: 'In 1 hour', callback_data: callbackData('later', runId) }],
    [copyButton(text, 'cp', runId), { text: 'Regenerate', callback_data: callbackData('re', runId) }, { text: 'Unslop', callback_data: callbackData('un', runId) }],
    edit ? [edit, skip] : [skip],
  ];
  return { inline_keyboard: rows };
}

/** Under a post in the user's own chat. */
export function postKeyboard(postId: string, draftId: string, appUrl: string, text: string, storyUrl?: string | null) {
  const rows: TgButton[][] = [
    [copyButton(text, 'pc', postId), { text: 'Regenerate', callback_data: callbackData('pr', postId) }, { text: 'Unslop', callback_data: callbackData('pu', postId) }],
  ];
  const edit = appButton('Edit', appUrl, `/studio/${draftId}`);
  const last = [edit, /^https?:\/\//.test(storyUrl ?? '') ? { text: 'Read story', url: storyUrl! } : null].filter((b): b is TgButton => !!b);
  if (last.length) rows.push(last);
  return { inline_keyboard: rows };
}

export const retryKeyboard = (postId: string) => ({ inline_keyboard: [[{ text: 'Retry', callback_data: callbackData('retry', postId) }]] });

/** Plain text (no parse_mode), so feed text can't inject markup. */
export function approvalText(o: { rule: string; title: string; text: string; slop: number; platforms: PlatformId[]; url?: string | null; note?: string }) {
  const head = `New draft · ${o.rule}\n${o.title.slice(0, 200)}\n\n`;
  const foot = `\n\nSlop ${o.slop} · ${o.platforms.map((p) => PLATFORMS[p].name).join(', ')}${o.note ? `\n${o.note}` : ''}${o.url ? `\n${o.url.slice(0, 300)}` : ''}`;
  const room = 4000 - head.length - foot.length;
  const body = o.text.length > room ? `${o.text.slice(0, room - 1)}…` : o.text;
  return head + body + foot;
}
