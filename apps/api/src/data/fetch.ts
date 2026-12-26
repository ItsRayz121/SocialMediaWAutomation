import { assertPublicUrl, UnsafeUrlError } from '@autopilot/core';

export class FetchError extends Error {
  constructor(message: string, public status = 0) {
    super(message);
    this.name = 'FetchError';
  }
}

export interface SafeResponse {
  url: string;
  status: number;
  body: string;
  contentType: string;
  etag?: string;
  lastModified?: string;
  bytes?: Uint8Array; // set when binary: true
}

const UA = 'Quilark/1.0 (feed reader)';

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new FetchError('Response is too large.');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return all;
}

/**
 * Outbound fetch for user-influenced URLs. Every hop is checked by assertPublicUrl,
 * redirects are followed by hand (max 3), and the body is size-capped.
 */
export async function safeFetch(
  url: string,
  opts: { headers?: Record<string, string>; maxBytes?: number; timeoutMs?: number; allowHttp?: boolean; binary?: boolean; redirects?: boolean; method?: 'POST'; body?: string } = {},
): Promise<SafeResponse> {
  let current = url;
  let headers = opts.headers;
  for (let hop = 0; hop <= 3; hop++) {
    try {
      assertPublicUrl(current, { allowHttp: opts.allowHttp ?? true });
    } catch (e) {
      throw new FetchError(e instanceof UnsafeUrlError ? e.message : 'Address not allowed.');
    }
    let res: Response;
    try {
      res = await fetch(current, {
        redirect: 'manual',
        method: opts.method,
        body: opts.body,
        headers: { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, text/html;q=0.8, */*;q=0.5', ...headers },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
    } catch {
      throw new FetchError('Could not reach the address.');
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get('location');
      if (!loc) throw new FetchError('Redirect without a location.', res.status);
      if (opts.redirects === false) throw new FetchError(`The site answered ${res.status}.`, res.status);
      const next = new URL(loc, current);
      // Never carry a token to another host.
      if (next.origin !== new URL(current).origin && headers) {
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(authorization|x-api-key|cookie)$/i.test(k)));
      }
      current = next.toString();
      continue;
    }
    if (res.status === 304) return { url: current, status: 304, body: '', contentType: '' };
    if (!res.ok) {
      await res.body?.cancel();
      throw new FetchError(`The site answered ${res.status}.`, res.status);
    }
    const raw = await readCapped(res, opts.maxBytes ?? 1_500_000);
    return {
      url: current,
      status: res.status,
      body: opts.binary ? '' : new TextDecoder().decode(raw),
      bytes: opts.binary ? raw : undefined,
      contentType: res.headers.get('content-type') ?? '',
      etag: res.headers.get('etag') ?? undefined,
      lastModified: res.headers.get('last-modified') ?? undefined,
    };
  }
  throw new FetchError('Too many redirects.');
}
