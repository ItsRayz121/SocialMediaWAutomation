import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { runAutomation, TICK } from '../src/data/automation';
import { ensureWebhook } from '../src/data/telegram';
import { seal } from '../src/data/vault';
import { setSharedXRead } from '../src/data/xread';
import { syncXPush, xAlertsToday, xPushRow, xPushStatus, xSign } from '../src/data/xpush';
import { ORIGIN, signUp } from './helpers';

const ADMIN = `push${Date.now()}@example.com`;
const adminEnv = { ...env, ADMIN_EMAIL: ADMIN };
const SECRET = 'x-app-secret-do-not-leak';
const TOKEN = 'x-bearer-do-not-leak';
const HOOK = `${ORIGIN}/api/x/webhook`;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

function req(path: string, method = 'GET', cookie = '', body?: unknown) {
  return app.request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, adminEnv);
}

let boss = '';
/** X, the AI and Telegram in one stub. X checks the webhook while it is being registered, like the real one. */
function stub(over: { crc?: boolean; deny?: string; status?: number; token?: string; refuse?: string; onAi?: () => Promise<unknown> } = {}) {
  const x = { hooks: [] as any[], subs: [] as any[], calls: [] as string[], sent: [] as any[], ai: 0 };
  let n = 100;
  vi.stubGlobal('fetch', vi.fn(async (u: any, init: RequestInit = {}) => {
    const url = new URL(String(u instanceof Request ? u.url : u));
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    if (url.hostname === 'api.x.com') {
      const p = url.pathname.slice(2);
      x.calls.push(`${method} ${p}`);
      expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${over.token ?? TOKEN}`);
      if (over.deny && `${method} ${p}`.startsWith(over.deny)) return json({ title: 'Forbidden', detail: `no ${TOKEN}` }, over.status ?? 403);
      if (p === '/webhooks' && method === 'GET') return json(x.hooks.length ? { data: x.hooks } : { meta: { result_count: 0 } });
      if (p === '/webhooks') {
        const crc = 'a'.repeat(48);
        const res = await app.request(`${body.url}?crc_token=${crc}&nonce=1`, {}, adminEnv);
        if (over.crc === false || ((await res.json()) as any).response_token !== (await xSign(SECRET, crc))) return json({ errors: [{ message: 'CrcValidationFailed' }] }, 400);
        x.hooks.push({ id: x.hooks.length ? '78' : '77', url: body.url, valid: true });
        return json({ data: x.hooks.at(-1) });
      }
      if (p.startsWith('/webhooks/') && method === 'PUT') {
        const crc = 'b'.repeat(48);
        const ok = ((await (await app.request(`${HOOK}?crc_token=${crc}`, {}, adminEnv)).json()) as any).response_token === (await xSign(SECRET, crc));
        return ok ? json({ data: { valid: true } }) : json({ errors: [{ message: 'CrcValidationFailed' }] }, 400);
      }
      if (p.startsWith('/webhooks/')) { x.hooks = x.hooks.filter((h) => h.id !== p.split('/').pop()); return json({ data: { deleted: true } }); }
      if (p === '/activity/subscriptions' && method === 'GET') return json({ data: x.subs });
      if (p === '/activity/subscriptions' && over.refuse === body.filter.user_id) return json({ detail: 'Account is suspended' }, 400);
      if (p === '/activity/subscriptions') { const s = { subscription_id: String(n++), ...body }; x.subs.push(s); return json({ data: s }); }
      if (p.startsWith('/activity/subscriptions/')) { x.subs = x.subs.filter((s) => s.subscription_id !== p.split('/').pop()); return json({ data: { deleted: true } }); }
      const m = p.match(/^\/users\/by\/username\/(\w+)$/);
      if (m) return json({ data: { id: m[1] === 'alice' ? '111' : '222', username: m[1], name: m[1] } });
      return json({ meta: { result_count: 0 } });
    }
    if (url.hostname === 'api.groq.com') { x.ai++; await over.onAi?.(); return json({ choices: [{ message: { content: 'Clear short update about the story.' } }] }); }
    if (url.hostname === 'api.telegram.org') { if (url.pathname.endsWith('/sendMessage')) x.sent.push(body); return json({ ok: true, result: { message_id: 9, title: 'News' } }); }
    return json({}, 404);
  }));
  return x;
}

let pid = 0n;
const postId = (ageMs = 0) => (((BigInt(Date.now() - ageMs) - 1288834974657n) << 22n) + pid++).toString();
const alert = (id: string, text: string, over: Record<string, unknown> = {}, uid = '111') =>
  ({ data: { event_uuid: id, event_type: 'post.create', filter: { user_id: uid }, payload: { id, author_id: uid, text, ...over } } });
async function deliver(body: unknown, over: { header?: string; sig?: string } = {}) {
  const raw = JSON.stringify(body);
  return app.request(HOOK, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', [over.header ?? 'x-twitter-webhooks-signature-oauth2']: over.sig ?? (await xSign(SECRET, raw)) } }, adminEnv);
}
const setPush = (b: Record<string, unknown>) => req('/api/admin/xpush', 'PUT', boss, b);
const titles = async (cookie: string) => ((await (await req('/api/inbox', 'GET', cookie)).json()) as any).items.map((i: any) => i.title);
const flags = async (cookie: string) => ((await (await req('/api/sources', 'GET', cookie)).json()) as any).sources.map((s: any) => s.instant);
const addX = async (cookie: string, handles: string) => ((await (await req('/api/sources/x', 'POST', cookie, { handles })).json()) as any).added as { id: string }[];

beforeEach(async () => {
  boss ||= (await signUp(ADMIN)).cookie;
  await env.DB.batch([
    env.DB.prepare('UPDATE rule SET enabled = 0'),
    env.DB.prepare("UPDATE automation_run SET status = 'skipped' WHERE status IN ('pending', 'drafting')"),
    env.DB.prepare("DELETE FROM source WHERE catalog_id = 'x-account'"),
    env.DB.prepare("DELETE FROM platform_app WHERE platform LIKE 'x%'"),
    env.DB.prepare("DELETE FROM rate_limit WHERE bucket LIKE 'xpush%' OR bucket LIKE 'xread%'"),
    env.DB.prepare("DELETE FROM app_setting WHERE key = 'xpush_status'"),
  ]);
  await setSharedXRead(env, 'x', { ciphertext: await seal(env, TOKEN), masked: 'x', enabled: true, wsDailyCap: 1000, dailyCap: 1000 });
});
afterEach(() => { vi.unstubAllGlobals(); TICK.spread = false; });

describe('instant X alerts: setup', () => {
  it('registers once, follows accounts as they are added, paused and removed, and never shows the secrets', async () => {
    const x = stub();
    expect((await setPush({})).status).toBe(400); // no secret
    expect((await setPush({ secret: SECRET })).status).toBe(200);
    expect((await xPushRow(env))!.hookId).toBe('77');
    const u = await signUp();
    const [a] = await addX(u.cookie, 'alice');
    expect(x.subs).toMatchObject([{ event_type: 'post.create', filter: { user_id: '111' }, webhook_id: '77' }]);
    const other = await signUp();
    await addX(other.cookie, 'alice bob'); // alice is already watched: one subscription serves both
    expect(x.subs.map((s) => s.filter.user_id)).toEqual(['111', '222']);
    expect(await flags(u.cookie)).toEqual([true]);

    await req(`/api/sources/${a!.id}`, 'PATCH', u.cookie, { enabled: false });
    expect(x.subs).toHaveLength(2); // the other user still reads it
    const mine = ((await (await req('/api/sources', 'GET', other.cookie)).json()) as any).sources;
    for (const s of mine) await req(`/api/sources/${s.id}`, 'DELETE', other.cookie);
    expect(x.subs).toHaveLength(0);
    expect(x.calls.filter((c) => c === 'POST /webhooks')).toHaveLength(1);

    const text = await (await req('/api/admin/xread', 'GET', boss)).text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text).push).toMatchObject({ enabled: true, dailyCap: 50, usedToday: 0, watching: 0, error: null });
    expect((await req('/api/admin/xpush', 'PUT', u.cookie, { secret: 'a' })).status).toBe(404);
  });

  it('leaves the X app\u2019s other subscriptions alone', async () => {
    const x = stub();
    x.subs.push({ subscription_id: '1', event_type: 'post.create', filter: { user_id: '9' }, webhook_id: '5' }, { subscription_id: '2', event_type: 'post.create', filter: { user_id: '9' } });
    await setPush({ secret: SECRET });
    expect(x.subs.map((s) => s.subscription_id)).toEqual(['1', '2']);
  });

  it('says why when X refuses, without the token, and tries again on the next sync', async () => {
    stub({ crc: false });
    const r = await setPush({ secret: SECRET });
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).error).toMatch(/CrcValidationFailed/);
    const x = stub();
    expect((await syncXPush(env))!.error).toBeNull();
    expect(x.hooks).toHaveLength(1);
    stub({ deny: 'GET /webhooks' });
    const s = await syncXPush(env);
    expect(s!.error).toMatch(/X refused access/);
    expect(s!.error).not.toContain(TOKEN);
  });

  it('turning it off, or removing the shared token, stops the billing at X first', async () => {
    let x = stub();
    await setPush({ secret: SECRET });
    await addX((await signUp()).cookie, 'alice');
    await setPush({ enabled: false });
    expect(x.subs).toHaveLength(0);
    await setPush({ enabled: true });
    expect(x.subs).toHaveLength(1);
    const subs = x.subs;
    const hooks = x.hooks;
    x = stub({ deny: 'DELETE /activity' });
    x.subs = subs; x.hooks = hooks;
    expect((await req('/api/admin/xread/x', 'DELETE', boss)).status).toBe(502); // still billing: the token stays
    expect(await xPushRow(env)).toMatchObject({ enabled: false });
    x = stub();
    x.subs = subs; x.hooks = hooks;
    expect((await req('/api/admin/xread/x', 'DELETE', boss)).status).toBe(200);
    expect(x.subs).toHaveLength(0);
    expect(x.hooks).toHaveLength(0);
    expect(await xPushRow(env)).toBeNull();
  });
});

describe('instant X alerts: when things go wrong at X', () => {
  it('one refused account doesn\u2019t stop the others', async () => {
    const x = stub({ refuse: '111' });
    await setPush({ secret: SECRET });
    const u = await signUp();
    await addX(u.cookie, 'alice bob');
    expect(x.subs.map((s) => s.filter.user_id)).toEqual(['222']);
    expect(await xPushStatus(env)).toMatchObject({ error: null, refused: ['@alice'], ids: ['222'] });
    expect((await flags(u.cookie)).sort()).toEqual([false, true]);
  });

  it('proves a new secret at X instead of showing On', async () => {
    stub();
    expect((await setPush({ secret: SECRET })).status).toBe(200);
    expect((await setPush({ secret: 'secret-of-another-app' })).status).toBe(502);
    expect((await xPushStatus(env))!.error).toMatch(/CrcValidationFailed/);
    expect((await setPush({ secret: SECRET })).status).toBe(200);
  });

  it('a subscription that is already gone counts as removed', async () => {
    const x = stub({ deny: 'DELETE /activity', status: 404 });
    await setPush({ secret: SECRET });
    await addX((await signUp()).cookie, 'alice');
    expect(x.subs).toHaveLength(1);
    await setPush({ enabled: false });
    expect(await xPushStatus(env)).toMatchObject({ error: null, watching: 0 });
  });

  it('a revoked token can still be removed, with a warning', async () => {
    stub();
    await setPush({ secret: SECRET });
    stub({ deny: 'GET', status: 401 });
    const r = await req('/api/admin/xread/x', 'DELETE', boss);
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).warning).toMatch(/X console/);
    expect(await xPushRow(env)).toBeNull();
  });

  it('a new token takes the old one\u2019s alerts off X first', async () => {
    const x = stub();
    await setPush({ secret: SECRET });
    await addX((await signUp()).cookie, 'alice');
    const seen: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (u: any, init: any = {}) => {
      const h = new Headers(init.headers);
      if (String(u).includes('api.x.com')) { seen.push(`${h.get('authorization')} ${init.method} ${x.subs.length}`); h.set('authorization', `Bearer ${TOKEN}`); }
      return real(u, { ...init, headers: h });
    }));
    expect((await req('/api/admin/xread/x', 'PUT', boss, { token: 'new-token' })).status).toBe(200);
    const first = seen.findIndex((s) => s.startsWith('Bearer new-token'));
    expect(seen.slice(0, first).some((s) => s === `Bearer ${TOKEN} DELETE 1`)).toBe(true);
    expect(seen[first]).toBe('Bearer new-token GET 0');
    expect(x.subs).toHaveLength(1);
  });

  it('a new app address moves the alerts and cleans up the old webhook', async () => {
    const x = stub();
    await setPush({ secret: SECRET });
    await addX((await signUp()).cookie, 'alice');
    await syncXPush({ ...env, APP_URL: 'https://new.example' });
    expect(x.hooks.map((h) => h.url)).toEqual(['https://new.example/api/x/webhook']);
    expect(x.subs.map((s) => s.webhook_id)).toEqual([x.hooks[0].id]);
    expect((await xPushRow(env))!.hookId).toBe(x.hooks[0].id);
  });
});

describe('instant X alerts: X calling', () => {
  it('refuses unsigned, forged and malformed calls', async () => {
    expect((await deliver(alert('1', 'x'))).status).toBe(404); // not set up
    stub();
    await setPush({ secret: SECRET });
    expect((await deliver(alert('1', 'x'), { sig: await xSign('other', 'x') })).status).toBe(403);
    expect((await app.request(HOOK, { method: 'POST', body: '{}' }, adminEnv)).status).toBe(403);
    expect((await app.request(`${HOOK}?crc_token=${encodeURIComponent('{"data":1}')}`, {}, adminEnv)).status).toBe(400);
    expect((await deliver({ data: { event_type: 'post.create' } })).status).toBe(200);
    expect(await xAlertsToday(env)).toBe(0);
  });

  it('stores own posts once, for everyone who follows the account, and leaves the hourly check as it was', async () => {
    stub();
    await setPush({ secret: SECRET });
    const a = await signUp();
    const b = await signUp();
    await addX(a.cookie, 'alice');
    await addX(b.cookie, 'alice');
    const id = postId();
    const news = { ...alert(id, 'Short\u2026', { note_tweet: { text: 'The whole long post' }, attachments: { media_keys: ['m1'] } }) } as any;
    news.data.includes = { media: [{ media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/a.jpg' }] };
    expect((await deliver(news, { header: 'x-twitter-webhooks-signature' })).status).toBe(200);
    await deliver(news); // X can send an alert twice
    await deliver(alert(postId(), '@bob thanks', { in_reply_to_user_id: '222' }));
    await deliver(alert(postId(), 'RT @bob: hi', { referenced_tweets: [{ type: 'retweeted', id: '5' }] }));
    await deliver(alert(postId(), 'My take', { referenced_tweets: [{ type: 'quoted', id: '5' }] }));
    await deliver(alert(postId(), 'Someone else', {}, '999'));
    expect(await titles(a.cookie)).toEqual(['My take', 'The whole long post']);
    expect(await titles(b.cookie)).toEqual(['My take', 'The whole long post']);
    const item = ((await (await req('/api/inbox', 'GET', a.cookie)).json()) as any).items[1];
    expect(item).toMatchObject({ imageUrl: 'https://pbs.twimg.com/a.jpg', url: `https://x.com/alice/status/${id}` });
    // The check still asks for everything since its own last read, on its own clock: it is what finds a lost alert.
    const { results } = await env.DB.prepare("SELECT etag, last_fetched_at AS t, last_ok AS ok FROM source WHERE url LIKE '%/111/tweets'").all();
    expect(results).toEqual([{ etag: null, t: null, ok: null }, { etag: null, t: null, ok: null }]);
  });

  it('drops the subscriptions at the daily cap and takes them back when it is raised', async () => {
    const x = stub();
    await setPush({ secret: SECRET, dailyCap: 1 });
    const u = await signUp();
    await addX(u.cookie, 'alice');
    await deliver(alert(postId(), 'One'));
    expect(x.subs).toHaveLength(1);
    await deliver(alert(postId(), 'Two')); // X billed it already, so it still counts as news
    expect(x.subs).toHaveLength(0);
    expect(await flags(u.cookie)).toEqual([false]);
    expect(await titles(u.cookie)).toEqual(['Two', 'One']);
    expect((await xPushStatus(env))!.watching).toBe(0);
    await setPush({ dailyCap: 10 });
    expect(x.subs).toHaveLength(1);
  });
});

describe('instant rules', () => {
  async function user() {
    const u = await signUp();
    await env.DB.prepare(`UPDATE workspace SET plan = 'pro' WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)`).bind(u.email).run();
    const send = async (path: string, body: unknown, method = 'POST') => (await req(path, method, u.cookie, body)).json() as Promise<any>;
    const k = await send('/api/keys', { provider: 'groq', apiKey: ['gsk', 'TESTKEY0123456789'].join('_') });
    await send('/api/model-settings/draft', { chain: [{ keyId: k.id, model: 'llama-test' }] }, 'PUT');
    const ch = await send('/api/channels', { kind: 'telegram', label: 'News', fields: { botToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0', chatId: '@mynews' } });
    const ws = (await env.DB.prepare('SELECT w.id, w.owner_id AS o FROM workspace w JOIN "user" u ON u.id = w.owner_id WHERE u.email = ?').bind(u.email).first<{ id: string; o: string }>())!;
    await env.DB.prepare('INSERT INTO tg_link (workspace_id, user_id, chat_id, created_at) VALUES (?, ?, ?, 0)').bind(ws.id, ws.o, `7${Date.now()}`).run();
    const rule = (over: Record<string, unknown>) => send('/api/automations', { name: 'Now', channelIds: [ch.id], promptId: 'news-summary', mode: 'approve', tz: 'UTC', dailyCap: 6, unslop: false, ...over });
    return { ...u, ws: ws.id, rule };
  }
  const runs = async (ruleId: string) => (await env.DB.prepare('SELECT item_title AS t, status, reason FROM automation_run WHERE rule_id = ? ORDER BY created_at, rowid').bind(ruleId).all<{ t: string; status: string; reason: string | null }>()).results;

  it('an alert reaches Telegram as a finished draft at once, every time, without waiting for its turn', async () => {
    TICK.spread = true;
    const x = stub();
    await setPush({ secret: SECRET });
    const u = await user();
    await addX(u.cookie, 'alice');
    const rule = await u.rule({ instant: true });
    expect(rule.instant).toBe(true);
    x.sent.length = 0;
    for (const t of ['First news', 'Second news', 'Third news']) await deliver(alert(postId(), t));
    expect((await runs(rule.id)).map((r) => [r.t, r.status])).toEqual([['First news', 'awaiting'], ['Second news', 'awaiting'], ['Third news', 'awaiting']]);
    expect(x.sent).toHaveLength(3);
    expect(x.sent[0].text).toContain('Clear short update');
    await deliver(alert(postId(), '@bob ok', { in_reply_to_user_id: '2' }));
    expect(x.sent).toHaveLength(3);
    expect(x.ai).toBe(3);
  });

  it('keeps the daily limit, and leaves an ordinary rule to the cron', async () => {
    TICK.spread = true;
    stub();
    await setPush({ secret: SECRET });
    const u = await user();
    await addX(u.cookie, 'alice');
    const now = await u.rule({ instant: true, dailyCap: 1 });
    const slow = await u.rule({ name: 'Slow' });
    await deliver(alert(postId(), 'One'));
    await deliver(alert(postId(), 'Two'));
    expect((await runs(now.id)).map((r) => r.status)).toEqual(['awaiting', 'capped']);
    expect(await runs(slow.id)).toEqual([]);
  });

  it('one story matched by two instant rules is never written twice at once', async () => {
    let during: unknown = null;
    const x = stub({ onAi: async () => { if (!during) { during = true; during = (await runAutomation(env)).outcome; } } });
    await setPush({ secret: SECRET });
    const u = await user();
    await addX(u.cookie, 'alice');
    await u.rule({ instant: true, mode: 'auto' });
    await u.rule({ instant: true, mode: 'auto', name: 'Two' });
    await deliver(alert(postId(), 'Only once'));
    expect(during).toBeNull(); // the cron found nothing it may take
    await runAutomation(env);
    expect(x.ai).toBe(1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM draft WHERE workspace_id = ?').bind(u.ws).first<{ n: number }>())!.n).toBe(1);
  });

  it('turning it on doesn\u2019t release held stories, and a new rule ignores what came before it', async () => {
    TICK.spread = true;
    const x = stub();
    await setPush({ secret: SECRET });
    const u = await user();
    await addX(u.cookie, 'alice');
    const rule = await u.rule({});
    await env.DB.prepare('UPDATE rule SET last_scan_at = 0 WHERE id = ?').bind(rule.id).run();
    for (const t of ['A', 'B', 'C']) await deliver(alert(postId(), t));
    await runAutomation(env);
    expect((await runs(rule.id)).filter((r) => r.status === 'capped')).toHaveLength(2);
    await req(`/api/automations/${rule.id}`, 'PUT', u.cookie, { ...rule, instant: true });
    const before = x.ai;
    await runAutomation(env);
    expect(x.ai).toBe(before);
    const fresh = await u.rule({ instant: true, name: 'Fresh' });
    await new Promise((r) => setTimeout(r, 5));
    await deliver(alert(postId(), 'D'));
    expect((await runs(fresh.id)).map((r) => r.t)).toEqual(['D']);
  });

  it('a slow reader\u2019s late posts still count, but not a new feed\u2019s old articles', async () => {
    stub();
    const u = await user();
    await setPush({ secret: SECRET });
    const [s] = await addX(u.cookie, 'alice');
    const rule = await u.rule({ instant: true });
    await env.DB.prepare('UPDATE workspace_source SET created_at = ? WHERE id = ?').bind(Date.now() - 30 * 86_400_000, s!.id).run();
    await deliver(alert(postId(5 * 3_600_000), 'Found five hours late'));
    expect((await runs(rule.id)).map((r) => r.t)).toEqual(['Found five hours late']);

    const src = (await env.DB.prepare('SELECT source_id AS id FROM workspace_source WHERE id = ?').bind(s!.id).first<{ id: string }>())!.id;
    await env.DB.prepare("UPDATE source SET catalog_id = NULL, kind = 'rss' WHERE id = ?").bind(src).run();
    await env.DB.prepare('UPDATE workspace_source SET created_at = ? WHERE id = ?').bind(Date.now(), s!.id).run();
    const { addItems } = await import('../src/data/sources');
    await addItems(env, src, [
      { guid: 'o', title: 'Old article', url: 'https://f.example/o', summary: '', publishedAt: Date.now() - 86_400_000 },
      { guid: 'u', title: 'Undated article', url: 'https://f.example/u', summary: '' },
      { guid: 'n', title: 'New article', url: 'https://f.example/n', summary: '', publishedAt: Date.now() - 60_000 },
    ]);
    await env.DB.prepare('UPDATE rule SET last_scan_at = last_scan_at - 300000 WHERE id = ?').bind(rule.id).run();
    await runAutomation(env);
    expect((await runs(rule.id)).map((r) => r.t).sort()).toEqual(['Found five hours late', 'New article']);
  });

  it('old posts of a new account stay in the Inbox, and an interrupted draft gets one more try', async () => {
    stub();
    await setPush({ secret: SECRET });
    const u = await user();
    await addX(u.cookie, 'alice');
    const rule = await u.rule({ instant: true });
    await deliver(alert(postId(5 * 3_600_000), 'Five hours old'));
    expect(await runs(rule.id)).toEqual([]);

    await ensureWebhook(env);
    await env.DB.prepare(`INSERT INTO automation_run (id, workspace_id, rule_id, item_id, item_title, status, drafted_at, created_at, updated_at)
      SELECT 'ar_cut', ?, ?, i.id, 'Cut', 'drafting', 1, ?, 1 FROM item i JOIN source s ON s.id = i.source_id WHERE s.owner_workspace_id = ? LIMIT 1`).bind(u.ws, rule.id, Date.now(), u.ws).run();
    await runAutomation(env);
    expect((await runs(rule.id))[0]).toMatchObject({ t: 'Cut', status: 'awaiting' });
    expect((await env.DB.prepare("SELECT regen FROM automation_run WHERE id = 'ar_cut'").first<{ regen: number }>())!.regen).toBe(0);
    await env.DB.prepare("UPDATE automation_run SET status = 'drafting', draft_id = NULL, regen = 1, updated_at = 1 WHERE id = 'ar_cut'").run();
    await runAutomation(env);
    expect((await runs(rule.id))[0]).toMatchObject({ status: 'failed', reason: 'Timed out.' });
  });
});
