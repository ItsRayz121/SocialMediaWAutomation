import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call, signUp } from './helpers';

describe('login brute force', () => {
  it('limits wrong-password attempts per IP', async () => {
    const { email } = await signUp();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await call('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.7' },
        body: JSON.stringify({ email, password: 'wrong-password-123' }),
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
    expect(statuses.indexOf(429)).toBeLessThanOrEqual(5);
  });
});

describe('missing workspace', () => {
  it('creates a workspace on first request if sign-up hook did not', async () => {
    const { cookie } = await signUp();
    const me1: any = await (await call('/api/me', { cookie })).json();
    await env.DB.prepare('DELETE FROM workspace WHERE id = ?').bind(me1.workspace.id).run();
    const res = await call('/api/me', { cookie });
    expect(res.status).toBe(200);
    const me2: any = await res.json();
    expect(me2.workspace.id).toBeTruthy();
    expect(me2.workspace.id).not.toBe(me1.workspace.id);
  });
});

describe('body limits', () => {
  it('answers 413, not 500, for JSON over 64 KB', async () => {
    const u = await signUp();
    const res = await call('/api/drafts', { method: 'POST', cookie: u.cookie, body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }) });
    expect(res.status).toBe(413);
  });
});
