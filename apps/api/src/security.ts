import type { MiddlewareHandler } from 'hono';
import { trustedOrigins, type AppEnv } from './env';

export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('X-Frame-Options', 'DENY');
  h.set('Cache-Control', 'no-store');
};

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

// Cookie-authenticated API: every state-changing request must come from our own origin.
export const originCheck: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!SAFE.has(c.req.method)) {
    const origin = c.req.header('origin');
    if (!origin || !trustedOrigins(c.env).includes(origin)) {
      return c.json({ error: 'Forbidden origin' }, 403);
    }
  }
  await next();
};
