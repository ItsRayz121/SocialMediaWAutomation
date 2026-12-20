import type { Env } from './env';

// The page at "/". Visitors without a session cookie get the prebuilt landing page (web/dist/landing.html: plain
// HTML and one small script, no React), everyone else gets the app. Only the cookie's presence is checked, so this
// costs no database query; a stale cookie gets the app, which clears it and reloads (web main.tsx, ToLanding).

const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-)?better-auth[.-]session_token=[^;\s]/;

export const hasSessionCookie = (cookie: string | null) => !!cookie && SESSION_COOKIE.test(cookie);

// _headers does not apply to responses that pass through Worker code (Cloudflare docs, Workers static assets →
// Headers), so "/" sets them itself. Keep in step with web/public/_headers (a test compares them).
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const usable = (r: Response) => r.status === 200 || r.status === 304;

export async function servePage(req: Request, env: Pick<Env, 'ASSETS'>): Promise<Response> {
  const url = new URL(req.url);
  let res: Response | undefined;
  if (url.pathname === '/index.html') {
    // Always the app. The service worker precaches /index.html as its app shell; the asset server would redirect
    // it to "/", which hands cookie-less requests (like the service worker's) the landing page instead. The binding
    // goes straight to the asset server, where "/" is index.html.
    res = await env.ASSETS.fetch(new Request(new URL('/', url), { method: req.method, headers: req.headers }));
  } else if (!hasSessionCookie(req.headers.get('cookie'))) {
    // "/landing" is how the asset server names landing.html (it redirects the .html form).
    const r = await env.ASSETS.fetch(new Request(new URL('/landing', req.url), { method: req.method, headers: req.headers }));
    if (usable(r)) res = r;
  }
  res ??= await env.ASSETS.fetch(req); // the app (index.html)
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(PAGE_HEADERS)) out.headers.set(k, v);
  // The same URL answers two ways: browsers must ask again each time, and caches must key on the cookie.
  out.headers.set('Cache-Control', 'no-cache');
  out.headers.append('Vary', 'Cookie');
  return out;
}
