import { env } from 'cloudflare:test';
import app from '../src/index';

export const ORIGIN = 'http://localhost:8787';

export async function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set('origin', ORIGIN);
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, env);
}

let n = 0;
export async function signUp(email = `u${Date.now()}${n++}@example.com`) {
  const res = await call('/api/auth/sign-up/email', {
    method: 'POST',
    // Each test user signs up from its own IP so the sign-up rate limit doesn't leak between tests.
    headers: { 'cf-connecting-ip': `198.51.100.${n % 250}` },
    body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'Test User' }),
  });
  if (res.status !== 200) throw new Error(`sign-up failed ${res.status}: ${await res.text()}`);
  const setCookie = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  return { email, cookie };
}
