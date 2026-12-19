/**
 * Short-lived public links to uploaded images, for platforms that fetch the image themselves (Instagram,
 * Threads, Pinterest, TikTok). The link names one image and an expiry, signed with HMAC-SHA256, so it can't be
 * changed to reach another image or kept working forever.
 */
const enc = new TextEncoder();
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

async function mac(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  return btoa(String.fromCharCode(...sig.slice(0, 24))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** "/m/<id>/<exp>/<sig>.<ext>" */
export async function signMediaPath(key: string, mediaId: string, mime: string, expMs: number): Promise<string> {
  const exp = Math.floor(expMs / 1000);
  return `/m/${mediaId}/${exp}/${await mac(key, `media:${mediaId}:${exp}`)}.${EXT[mime] ?? 'bin'}`;
}

export async function verifyMediaPath(key: string, mediaId: string, exp: string, sigWithExt: string, nowMs = Date.now()): Promise<boolean> {
  if (!/^\d{9,11}$/.test(exp) || Number(exp) * 1000 < nowMs) return false;
  const sig = sigWithExt.replace(/\.[a-z]{3,4}$/, '');
  const want = await mac(key, `media:${mediaId}:${exp}`);
  if (sig.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}
