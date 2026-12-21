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

/** Puts the user's workspaces on Pro (own Telegram bot and other Pro-only features). */
export async function makePro(email: string) {
  await env.DB.prepare(`UPDATE workspace SET plan = 'pro' WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)`).bind(email).run();
}

// ---- Sources / ingest helpers (shared by sources and drafts tests) ----
import { signIngest } from '@autopilot/core';

export async function signed(method: 'GET' | 'POST', path: string, body = '', opts: { ts?: number; secret?: string; sig?: string } = {}) {
  const ts = opts.ts ?? Date.now();
  const sig = opts.sig ?? (await signIngest(opts.secret ?? env.INGEST_SECRET!, ts, method, path, body));
  return app.request(`${ORIGIN}${path}`, { method, body: method === 'POST' ? body : undefined, headers: { 'content-type': 'application/json', 'x-ingest-timestamp': String(ts), 'x-ingest-signature': sig } }, env);
}

export async function connectSource(cookie: string, body: Record<string, unknown>) {
  return call('/api/sources/connect', { method: 'POST', cookie, body: JSON.stringify(body) });
}

export async function sourceIdOf(wsSourceId: string) {
  const r: any = await env.DB.prepare('SELECT source_id FROM workspace_source WHERE id = ?').bind(wsSourceId).first();
  return r.source_id as string;
}

export async function ingestItems(sourceId: string, items: { title: string; url: string; summary?: string; guid?: string; imageUrl?: string }[]) {
  const body = JSON.stringify({ results: [{ sourceId, ok: true, items: items.map((i) => ({ guid: i.guid ?? i.url, summary: '', ...i })) }] });
  return signed('POST', '/api/ingest', body);
}

/** Sign up, connect a catalogue source, ingest one item; returns the inbox item. */
export async function userWithItem(title = 'Story title', summary = 'Story body') {
  const u = await signUp();
  const s: any = await (await connectSource(u.cookie, { catalogId: 'verge' })).json();
  await ingestItems(await sourceIdOf(s.id), [{ title, url: `https://v.example/${crypto.randomUUID()}`, summary }]);
  const inbox: any = await (await call('/api/inbox', { cookie: u.cookie })).json();
  return { ...u, item: inbox.items.find((i: any) => i.title === title) };
}
