import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import type { LookupFunction } from 'node:net';
import { assertPublicUrl, isPrivateIp } from '@autopilot/core';

type Resolver = (host: string, opts: { all: true }, cb: (err: NodeJS.ErrnoException | null, addrs: dns.LookupAddress[]) => void) => void;

/**
 * DNS lookup that refuses private addresses at connect time. This closes the
 * DNS-rebinding gap that a URL-only check leaves open.
 */
export function makeGuardedLookup(resolve: Resolver = dns.lookup as unknown as Resolver): LookupFunction {
  return ((hostname: string, options: dns.LookupOptions, callback: (...a: any[]) => void) => {
    resolve(hostname, { all: true }, (err, addrs) => {
      if (err) return callback(err);
      if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
        return callback(Object.assign(new Error('Blocked private address'), { code: 'EBLOCKED' }));
      }
      if (options?.all) return callback(null, addrs);
      return callback(null, addrs[0]!.address, addrs[0]!.family);
    });
  }) as LookupFunction;
}

export interface NodeFetched {
  url: string;
  status: number;
  body: string;
  etag?: string;
  lastModified?: string;
}

const UA = 'ContentAutopilot/1.0 (feed reader)';

function once(url: string, headers: Record<string, string>, timeoutMs: number, maxBytes: number, lookup: LookupFunction) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, {
      lookup,
      agent: false, // no pooled sockets: every request goes through the guarded lookup
      timeout: timeoutMs,
      headers: { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, */*;q=0.5', 'accept-encoding': 'gzip, deflate, br', ...headers },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, headers: res.headers, body: '' });
      }
      const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
      const stream = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) {
          req.destroy(new Error('Response too large'));
          return;
        }
        chunks.push(c);
      });
      stream.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      stream.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
  });
}

export async function nodeFetchText(
  url: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number; lookup?: LookupFunction } = {},
): Promise<NodeFetched> {
  const lookup = opts.lookup ?? makeGuardedLookup();
  let current = url;
  for (let hop = 0; hop <= 3; hop++) {
    assertPublicUrl(current, { allowHttp: true });
    const r = await once(current, opts.headers ?? {}, opts.timeoutMs ?? 15_000, opts.maxBytes ?? 1_500_000, lookup);
    if (r.status >= 300 && r.status < 400 && r.status !== 304) {
      const loc = r.headers.location;
      if (!loc) throw new Error(`Redirect ${r.status} without location`);
      current = new URL(loc, current).toString();
      continue;
    }
    const h = (k: string) => {
      const v = r.headers[k];
      return Array.isArray(v) ? v[0] : v;
    };
    return { url: current, status: r.status, body: r.body, etag: h('etag'), lastModified: h('last-modified') };
  }
  throw new Error('Too many redirects');
}
