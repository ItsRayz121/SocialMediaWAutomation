import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { verifyIngest } from '@autopilot/core';
import { makeGuardedLookup, nodeFetchText } from '../src/safe-fetch';
import { runOnce, type Deps } from '../src/run';

const fakeResolver = (ip: string) => ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: ip, family: ip.includes(':') ? 6 : 4 }])) as any;

describe('guarded lookup', () => {
  it('refuses hosts that resolve to private addresses', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.8', '169.254.169.254', '::1']) {
      const err = await new Promise<any>((r) => makeGuardedLookup(fakeResolver(ip))('feed.example', {}, (e: any) => r(e)));
      expect(err?.code, ip).toBe('EBLOCKED');
    }
  });
  it('passes public addresses through', async () => {
    const addr = await new Promise<string>((r) => makeGuardedLookup(fakeResolver('93.184.216.34'))('feed.example', {}, (_e: any, a: any) => r(a)));
    expect(addr).toBe('93.184.216.34');
  });
});

describe('nodeFetchText against a local server', () => {
  let server: http.Server;
  let port = 0;
  const RSS = '<rss><channel><title>L</title><item><title>One</title><link>https://l.example/1</link></item></channel></rss>';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/gz') { res.writeHead(200, { 'content-encoding': 'gzip', etag: '"v1"' }); res.end(zlib.gzipSync(RSS)); return; }
      if (req.url === '/redirect') { res.writeHead(302, { location: '/gz' }); res.end(); return; }
      if (req.url === '/to-private') { res.writeHead(302, { location: 'http://127.0.0.1/' }); res.end(); return; }
      if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(2_000_000)); return; }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());

  // Unguarded lookup that points feed.example at the local server, to exercise redirects, gzip and caps.
  const toLocal = ((_h: string, o: any, cb: any) => (o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))) as any;

  it('decompresses, follows redirects and reads ETag', async () => {
    const r = await nodeFetchText(`http://feed.example:${port}/redirect`, { lookup: toLocal });
    expect(r.status).toBe(200);
    expect(r.body).toContain('<title>One</title>');
    expect(r.etag).toBe('"v1"');
    expect(r.url).toBe(`http://feed.example:${port}/gz`);
  });
  it('refuses a redirect to a private literal address', async () => {
    await expect(nodeFetchText(`http://feed.example:${port}/to-private`, { lookup: toLocal })).rejects.toThrow(/Private/);
  });
  it('blocks the same host when the real guard sees a private IP', async () => {
    await expect(nodeFetchText(`http://feed.example:${port}/gz`, { lookup: makeGuardedLookup(fakeResolver('127.0.0.1')) })).rejects.toMatchObject({ code: 'EBLOCKED' });
  });
  it('caps the body size', async () => {
    await expect(nodeFetchText(`http://feed.example:${port}/big`, { lookup: toLocal, maxBytes: 100_000 })).rejects.toThrow(/too large/);
  });
});

describe('runOnce', () => {
  it('fetches due sources, posts signed batches, logs counts only', async () => {
    const secret = 'unit-test-secret';
    const posts: { headers: Record<string, string>; body: string }[] = [];
    const logs: string[] = [];
    const deps: Deps = {
      base: 'https://app.example',
      secret,
      fetchText: async (url) => url.includes('good')
        ? { url, status: 200, body: '<rss><channel><item><title>A</title><link>https://g.example/a</link></item></channel></rss>', etag: 'e1' }
        : { url, status: 500, body: '' },
      request: async (method, url, headers, body) => {
        if (method === 'GET') {
          expect(await verifyIngest(secret, headers['x-ingest-timestamp'], 'GET', '/api/ingest/due', '', headers['x-ingest-signature'])).toBe(true);
          return { status: 200, text: JSON.stringify({ sources: [
            { id: 's1', url: 'https://good.example/feed', kind: 'rss', api: null, etag: null, lastModified: null },
            { id: 's2', url: 'https://private-user-blog.example/feed', kind: 'rss', api: null, etag: null, lastModified: null },
          ] }) };
        }
        expect(url).toBe('https://app.example/api/ingest');
        posts.push({ headers, body: body! });
        return { status: 200, text: JSON.stringify({ added: 1 }) };
      },
      log: (m) => logs.push(m),
    };
    const r = await runOnce(deps);
    expect(r).toEqual({ due: 2, failed: 1, added: 1 });
    expect(posts).toHaveLength(1);
    expect(await verifyIngest(secret, posts[0]!.headers['x-ingest-timestamp'], 'POST', '/api/ingest', posts[0]!.body, posts[0]!.headers['x-ingest-signature'])).toBe(true);
    const sent = JSON.parse(posts[0]!.body).results;
    expect(sent[0]).toMatchObject({ sourceId: 's1', ok: true, etag: 'e1' });
    expect(sent[0].items[0].title).toBe('A');
    expect(sent[1]).toMatchObject({ sourceId: 's2', ok: false });
    expect(logs.join('\n')).not.toContain('example');
  });
});
