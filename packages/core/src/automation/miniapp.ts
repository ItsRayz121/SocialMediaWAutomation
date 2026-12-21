// Telegram Mini App sign-in data: https://core.telegram.org/bots/webapps (Validating data received via the Mini App)

const enc = new TextEncoder();
async function hmac(key: Uint8Array, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** The hash Telegram puts on Mini App data. Exported for tests. */
export async function initDataHash(p: URLSearchParams, botToken: string): Promise<string> {
  const pairs = [...p].filter(([k]) => k !== 'hash').map(([k, v]) => `${k}=${v}`).sort();
  return hex(await hmac(await hmac(enc.encode('WebAppData'), botToken), pairs.join('\n')));
}

/**
 * The Telegram user behind Mini App init data, or null when it isn't signed by this bot or is older than maxAgeMs.
 * In a private chat the chat id equals the user id, so `id` compares with a linked chat.
 */
export async function verifyInitData(raw: unknown, botToken: string, maxAgeMs: number, now = Date.now()): Promise<{ id: string; username: string | null; name: string | null } | null> {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get('hash') ?? '';
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const good = await initDataHash(p, botToken);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= good.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff) return null;
  const at = Number(p.get('auth_date')) * 1000;
  if (!Number.isFinite(at) || at <= 0 || now - at > maxAgeMs || at - now > 5 * 60_000) return null;
  try {
    const u = JSON.parse(p.get('user') ?? '') as { id?: unknown; username?: unknown; first_name?: unknown };
    if (typeof u.id !== 'number' || !Number.isSafeInteger(u.id)) return null;
    return { id: String(u.id), username: typeof u.username === 'string' ? `@${u.username}`.slice(0, 40) : null, name: typeof u.first_name === 'string' ? u.first_name.slice(0, 80) : null };
  } catch {
    return null;
  }
}
