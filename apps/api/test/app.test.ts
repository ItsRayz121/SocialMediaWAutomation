import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call, signUp } from './helpers';

describe('auth + workspace', () => {
  it('rejects /api/me without a session', async () => {
    const res = await call('/api/me');
    expect(res.status).toBe(401);
  });
  it('creates a workspace on sign-up and returns it from /api/me', async () => {
    const { cookie, email } = await signUp();
    const res = await call('/api/me', { cookie });
    expect(res.status).toBe(200);
    const me: any = await res.json();
    expect(me.user.email).toBe(email);
    expect(me.workspace.id).toBeTruthy();
    const row = await env.DB.prepare('SELECT role FROM workspace_member WHERE workspace_id = ?').bind(me.workspace.id).first();
    expect(row).toEqual({ role: 'owner' });
  });
});

describe('security headers', () => {
  it('sets strict headers on API responses', async () => {
    const res = await call('/api/me');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('origin check', () => {
  it('rejects state-changing requests from another origin', async () => {
    const { cookie } = await signUp();
    const res = await (await import('../src/index')).default.request('http://localhost:8787/api/keys', {
      method: 'POST',
      headers: { origin: 'https://evil.example', cookie, 'content-type': 'application/json' },
      body: '{}',
    }, env);
    expect(res.status).toBe(403);
  });
});
