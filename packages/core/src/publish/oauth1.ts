/** RFC 3986 percent-encoding, as OAuth 1.0a requires. */
export const percentEncode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function b64(buf: ArrayBuffer) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s);
}

/** OAuth 1.0a (HMAC-SHA1) Authorization header. Body params are signed only for form bodies; JSON bodies pass none. */
export async function oauth1Header(o: {
  method: string; url: string; params?: Record<string, string>;
  consumerKey: string; consumerSecret: string; token: string; tokenSecret: string;
  nonce?: string; timestamp?: number;
}): Promise<string> {
  const oauth: Record<string, string> = {
    oauth_consumer_key: o.consumerKey,
    oauth_nonce: o.nonce ?? crypto.randomUUID().replace(/-/g, ''),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(o.timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_token: o.token,
    oauth_version: '1.0',
  };
  const all = { ...(o.params ?? {}), ...oauth };
  const paramStr = Object.keys(all).map((k) => [percentEncode(k), percentEncode(all[k]!)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const base = `${o.method.toUpperCase()}&${percentEncode(o.url)}&${percentEncode(paramStr)}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${percentEncode(o.consumerSecret)}&${percentEncode(o.tokenSecret)}`), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(base)));
  return 'OAuth ' + Object.entries({ ...oauth, oauth_signature: sig }).map(([k, v]) => `${percentEncode(k)}="${percentEncode(v)}"`).join(', ');
}
