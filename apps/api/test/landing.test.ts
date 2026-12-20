import { describe, expect, it } from 'vitest';
import headersFile from '../../web/public/_headers?raw';
import { hasSessionCookie, PAGE_HEADERS, servePage } from '../src/landing';

// A stand-in asset server: names the file it would serve, and honours If-None-Match like the real one.
function fakeAssets(files: Record<string, string> = { '/landing': 'LANDING', '/': 'APP' }) {
  const seen: string[] = [];
  const ASSETS = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input as RequestInfo, init);
      const path = new URL(req.url).pathname;
      seen.push(path);
      const body = files[path] ?? files['/']!; // SPA fallback
      const etag = `"${body}"`;
      if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(req.method === 'HEAD' ? null : body, { headers: { 'content-type': 'text/html', etag } });
    },
  } as unknown as Fetcher;
  return { env: { ASSETS }, seen };
}

const get = (headers: Record<string, string> = {}, method = 'GET') => new Request('https://q.test/', { method, headers });

describe('session cookie check', () => {
  it.each([
    ['better-auth.session_token=abc.sig', true],
    ['__Secure-better-auth.session_token=abc.sig', true],
    ['theme=dark; better-auth.session_token=abc', true],
    ['better-auth-session_token=abc', true],
    [null, false],
    ['', false],
    ['better-auth.session_token=', false],
    ['better-auth.session_data=abc', false],
    ['xbetter-auth.session_token=abc', false],
    ['theme=dark', false],
  ])('%s → %s', (cookie, want) => expect(hasSessionCookie(cookie)).toBe(want));
});

describe('GET /', () => {
  it('serves the landing page to a visitor with no session', async () => {
    const { env } = fakeAssets();
    const res = await servePage(get(), env);
    expect(await res.text()).toBe('LANDING');
  });

  it('serves the app to a visitor with a session cookie, without fetching the landing page', async () => {
    const { env, seen } = fakeAssets();
    const res = await servePage(get({ cookie: '__Secure-better-auth.session_token=t.s' }), env);
    expect(await res.text()).toBe('APP');
    expect(seen).toEqual(['/']);
  });

  it('keeps a landing 304 instead of swapping in the app', async () => {
    const { env } = fakeAssets();
    const res = await servePage(get({ 'if-none-match': '"LANDING"' }), env);
    expect(res.status).toBe(304);
  });

  it('falls back to the app when landing.html is missing from the build', async () => {
    const { env } = fakeAssets({ '/': 'APP' });
    expect(await (await servePage(get(), env)).text()).toBe('APP');
  });

  it('always serves the app at /index.html, the service worker\'s app shell, even without a session', async () => {
    const { env, seen } = fakeAssets();
    const res = await servePage(new Request('https://q.test/index.html'), env);
    expect(await res.text()).toBe('APP');
    expect(seen).toEqual(['/']);
    expect(res.headers.get('content-security-policy')).toBe(PAGE_HEADERS['Content-Security-Policy']);
  });

  it('answers HEAD', async () => {
    const { env } = fakeAssets();
    const res = await servePage(get({}, 'HEAD'), env);
    expect(res.status).toBe(200);
  });

  it('sets the security headers, no-cache and Vary: Cookie on both answers', async () => {
    for (const cookie of ['', 'better-auth.session_token=t']) {
      const { env } = fakeAssets();
      const res = await servePage(get(cookie ? { cookie } : {}), env);
      for (const [k, v] of Object.entries(PAGE_HEADERS)) expect(res.headers.get(k)).toBe(v);
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(res.headers.get('vary')).toContain('Cookie');
    }
  });

  it('matches web/public/_headers, which covers every other page', () => {
    const fromFile = Object.fromEntries(
      headersFile.split('\n').filter((l) => /^\s+\S/.test(l)).map((l) => {
        const i = l.indexOf(':');
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
      }),
    );
    expect(PAGE_HEADERS).toEqual(fromFile);
  });
});
