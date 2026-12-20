import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { cloudflareUsage, findAlerts, FREE_LIMITS, heartbeat, runHealthCheck } from '../src/data/health';
import { signUp } from './helpers';

afterEach(() => vi.unstubAllGlobals());

const usage = (over: Partial<Record<keyof typeof FREE_LIMITS, number>> = {}) =>
  ({ requests: 0, errors: 0, rowsRead: 0, rowsWritten: 0, dbBytes: 0, neurons: 0, at: Date.now(), ...over });

describe('health', () => {
  it('alerts at 50/75/90% of a free limit and on a stopped cron', () => {
    const t = Date.now();
    const crons = { publisher: t, automation: t - 30 * 60_000, health: null };
    const a = findAlerts(usage({ rowsRead: 4_000_000, neurons: 9_500, requests: 10 }), crons, 12, t);
    expect(a.map((x) => x.key).sort()).toEqual(['cron:automation', 'failed', 'neurons:90', 'rowsRead:75']);
    expect(findAlerts(null, { publisher: t, automation: t, health: t }, 0, t)).toEqual([]);
  });

  it('reads the account analytics and caches them', async () => {
    const e = { ...env, CF_API_TOKEN: 'cf-token-test', CF_ACCOUNT_ID: 'acc1' };
    const f = vi.fn(async () => new Response(JSON.stringify({ data: { viewer: { accounts: [{
      w: [{ sum: { requests: 600, errors: 2 } }], d1: [{ sum: { rowsRead: 90_000, rowsWritten: 1200 } }],
      s: [{ max: { databaseSizeBytes: 600_000 } }], ai: [{ sum: { totalNeurons: 186.4 } }],
    }] } } }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const u = await cloudflareUsage(e, true);
    expect(u).toMatchObject({ requests: 600, errors: 2, rowsRead: 90_000, rowsWritten: 1200, dbBytes: 600_000, neurons: 186 });
    await cloudflareUsage(e);
    expect(f).toHaveBeenCalledTimes(1); // second read came from the cache
    expect(await cloudflareUsage(env)).toBeNull(); // no token: nothing
  });

  it('tells the admin on Telegram once per alert per day', async () => {
    const email = `hadmin${Date.now()}@example.com`;
    await signUp(email);
    const ws: any = await env.DB.prepare('SELECT w.id FROM workspace w JOIN "user" u ON u.id = w.owner_id WHERE u.email = ?').bind(email).first();
    const u: any = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind(email).first();
    await env.DB.prepare('INSERT INTO tg_link (workspace_id, user_id, chat_id, username, created_at) VALUES (?, ?, ?, ?, ?)').bind(ws.id, u.id, '9001', 'boss', Date.now()).run();
    await heartbeat(env, 'publisher');
    await env.DB.prepare("UPDATE app_setting SET value = ? WHERE key = 'cron:publisher'").bind(String(Date.now() - 60 * 60_000)).run();
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit = {}) => { sent.push(String(init.body)); return new Response('{"ok":true,"result":{"message_id":1}}'); }));
    const e = { ...env, ADMIN_EMAIL: email };
    const first = await runHealthCheck(e);
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect(sent.some((b) => b.includes('9001') && b.includes('publisher'))).toBe(true);
    const again = await runHealthCheck(e);
    expect(again.sent).toBe(0);
    await env.DB.prepare("DELETE FROM app_setting WHERE key LIKE 'cron:%' OR key LIKE 'alerts:%'").run();
  });
});
