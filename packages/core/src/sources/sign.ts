const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** First 16 bytes of SHA-256 of guid || url || title. */
export async function itemHash(i: { guid?: string; url?: string; title?: string }): Promise<string> {
  const basis = i.guid || i.url || i.title || '';
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(basis))).slice(0, 32);
}

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

export async function signIngest(secret: string, ts: number, method: string, path: string, body: string): Promise<string> {
  return hmac(secret, `${ts}.${method.toUpperCase()}.${path}.${body}`);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const INGEST_MAX_SKEW_MS = 5 * 60_000;

export async function verifyIngest(
  secret: string, tsHeader: string | undefined, method: string, path: string, body: string, sig: string | undefined, now = Date.now(),
): Promise<boolean> {
  if (!secret || !tsHeader || !sig || !/^\d{10,16}$/.test(tsHeader)) return false;
  const ts = Number(tsHeader);
  if (Math.abs(now - ts) > INGEST_MAX_SKEW_MS) return false;
  return safeEqual(await signIngest(secret, ts, method, path, body), sig.toLowerCase());
}
