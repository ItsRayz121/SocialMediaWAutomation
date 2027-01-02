import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { call, connectSource, ingestItems, makePro, ORIGIN, signUp, sourceIdOf } from './helpers';
import { runAutomation, scanRules, TICK } from '../src/data/automation';
import { priorityFirst, setPriorityShare } from '../src/data/admin';
import { ensureWebhook } from '../src/data/telegram';
import { runScheduled } from '../src/routes/publish';

afterEach(() => vi.unstubAllGlobals());
// The cron is global and the test database is shared: start each test with no live rules or runs from earlier tests.
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE rule SET enabled = 0'),
    env.DB.prepare("UPDATE automation_run SET status = 'skipped' WHERE status IN ('pending', 'drafting')"),
    env.DB.prepare("UPDATE post SET status = 'canceled' WHERE status IN ('queued', 'sending')"),
  ]);
});

const KEY = ['gsk', 'TESTKEY0123456789'].join('_');
const CH_TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const BOT = env.TG_BOT_TOKEN!;
const post = (cookie: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie, body: JSON.stringify(body) });
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

interface Net { ai: string; aiStatus: number; aiMsg?: string; aiMsgFor?: (model: string) => string; aiRewrite?: string; channelStatus: number; calls: { url: string; body: any }[] }
/** One fetch stub for the AI provider, the posting channel and the companion bot. */
function stubNet(over: Partial<Net> = {}): Net {
  const net: Net = { ai: 'Clear short update about the story.', aiStatus: 200, channelStatus: 200, calls: [], ...over };
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => {
    const url = String(u);
    let body: any = null;
    try { body = JSON.parse(String(init.body)); } catch { /* form data */ }
    net.calls.push({ url, body });
    if (url.includes('api.groq.com')) {
      const msg = net.aiMsgFor?.(String(body?.model)) ?? net.aiMsg ?? 'bad key';
      const isRewrite = JSON.stringify(body?.messages ?? '').includes('You rewrite social posts');
      const content = isRewrite && net.aiRewrite !== undefined ? net.aiRewrite : net.ai;
      return net.aiStatus === 200 ? json({ choices: [{ message: { content } }] }) : json({ error: { message: msg } }, net.aiStatus);
    }
    if (url.includes('api.openai.com/v1/images')) return json({ data: [{ b64_json: btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)) }] });
    if (url.includes(`bot${BOT}/`)) return json({ ok: true, result: url.endsWith('/sendMessage') ? { message_id: 500 + net.calls.length } : true });
    if (url.includes(`bot${CH_TOKEN}/`)) {
      if (net.channelStatus !== 200) return json({ ok: false, description: `Forbidden bot${CH_TOKEN}` }, net.channelStatus);
      return json({ ok: true, result: url.includes('getChat') ? { title: 'My News' } : { message_id: 7 } });
    }
    if (url.includes('discord.com/api/webhooks')) return json({ id: '1', name: 'Hook' });
    if (url.includes('verify_credentials')) return json({ acct: 'me' });
    if (url.includes('/api/v1/statuses') || url.includes('hooks.slack.com')) return json({ id: '9', url: 'https://m.example/9' });
    return json({}, 404);
  }));
  return net;
}
const botCalls = (n: Net, method: string) => n.calls.filter((c) => c.url.endsWith(`bot${BOT}/${method}`));

/** Runs fn with D1 queries and fetches counted: both count toward a Worker invocation's subrequest limit. */
async function counted<T>(net: Net, fn: () => Promise<T>) {
  let d1 = 0;
  const db = env.DB as any;
  const proto = Object.getPrototypeOf(db.prepare('SELECT 1'));
  const orig = { first: proto.first, all: proto.all, run: proto.run, raw: proto.raw, batch: db.batch };
  for (const k of ['first', 'all', 'run', 'raw'] as const) proto[k] = function (this: unknown, ...a: unknown[]) { d1++; return orig[k].apply(this, a); };
  db.batch = (x: unknown[]) => { d1++; return orig.batch.call(db, x); };
  const before = net.calls.length;
  try {
    const result = await fn();
    return { result, used: d1 + net.calls.length - before };
  } finally {
    Object.assign(proto, { first: orig.first, all: orig.all, run: orig.run, raw: orig.raw });
    db.batch = orig.batch;
  }
}

async function setup() {
  const u = await signUp();
  await makePro(u.email);
  stubNet();
  const k: any = await (await post(u.cookie, '/api/keys', { provider: 'groq', apiKey: KEY })).json();
  await call('/api/model-settings/draft', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'llama-test' }] }) });
  const channel: any = await (await post(u.cookie, '/api/channels', { kind: 'telegram', label: 'News', fields: { botToken: CH_TOKEN, chatId: '@mynews' } })).json();
  const src: any = await (await connectSource(u.cookie, { catalogId: 'verge' })).json();
  vi.unstubAllGlobals();
  return { ...u, channel, wsSource: src.id as string, sourceId: await sourceIdOf(src.id) };
}

async function makeRule(u: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) {
  const res = await post(u.cookie, '/api/automations', { name: 'AI news', include: 'robots', channelIds: [u.channel.id], promptId: 'news-summary', mode: 'approve', tz: 'UTC', ...over });
  expect(res.status).toBe(201);
  const rule: any = await res.json();
  // Pretend the rule was made 5 minutes ago so the next tick scans it.
  await env.DB.prepare('UPDATE rule SET last_scan_at = ? WHERE id = ?').bind(Date.now() - 300_000, rule.id).run();
  return rule;
}
const dueAgain = (ruleId: string) => env.DB.prepare('UPDATE rule SET last_scan_at = ? WHERE id = ?').bind(Date.now() - 300_000, ruleId).run();
const story = (title: string) => ({ title, url: `https://v.example/${crypto.randomUUID()}`, summary: 'Robots did a thing today.' });

async function linkTelegram(cookie: string, chatId = 4242) {
  stubNet();
  const r: any = await (await post(cookie, '/api/telegram/link')).json();
  const res = await webhook({ update_id: 1, message: { chat: { id: chatId, type: 'private' }, from: { username: 'me' }, text: `/start ${r.code}` } });
  expect(res.status).toBe(200);
  await webhook({ callback_query: { id: 'q', data: `link:${r.code}`, from: { id: chatId, username: 'me' }, message: { message_id: 5, chat: { id: chatId, type: 'private' } } } });
  vi.unstubAllGlobals();
  return chatId;
}
function webhook(update: unknown, secret = env.TG_WEBHOOK_SECRET!) {
  return app.request(`${ORIGIN}/api/telegram/webhook`, { method: 'POST', body: JSON.stringify(update), headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret } }, env);
}

describe('rules', () => {
  it('creates, lists, updates and deletes a rule', async () => {
    const u = await setup();
    const rule = await makeRule(u);
    expect(rule).toMatchObject({ name: 'AI news', mode: 'approve', dailyCap: 3, include: ['robots'], enabled: true });
    const list: any = await (await call('/api/automations', { cookie: u.cookie })).json();
    expect(list.rules).toHaveLength(1);
    const put = await call(`/api/automations/${rule.id}`, { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ ...rule, mode: 'auto', quietStart: 1320, quietEnd: 420 }) });
    expect(await put.json()).toMatchObject({ mode: 'auto', quiet: { start: 1320, end: 420 } });
    expect((await call(`/api/automations/${rule.id}`, { method: 'DELETE', cookie: u.cookie })).status).toBe(204);
  });

  it('refuses another workspace’s channels and sources, and bad input', async () => {
    const a = await setup();
    const b = await setup();
    const base = { name: 'x', channelIds: [a.channel.id], promptId: 'news-summary' };
    expect((await post(b.cookie, '/api/automations', base)).status).toBe(400);
    expect((await post(a.cookie, '/api/automations', { ...base, sourceIds: [b.wsSource] })).status).toBe(400);
    expect((await post(a.cookie, '/api/automations', { ...base, promptId: 'nope' })).status).toBe(400);
    expect((await post(a.cookie, '/api/automations', { ...base, tz: 'Mars/Base' })).status).toBe(400);
    const rule = await makeRule(a);
    expect((await call(`/api/automations/${rule.id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
  });
});

describe('automation cron', () => {
  it('drafts a matching new item and asks for approval on Telegram', async () => {
    const u = await setup();
    const rule = await makeRule(u);
    await linkTelegram(u.cookie);
    await ingestItems(u.sourceId, [story('Robots build a bridge'), { ...story('Cats nap all day'), summary: 'Sleepy cats.' }]);
    const net = stubNet();
    const t = await runAutomation(env);
    expect(t).toMatchObject({ scanned: 1, outcome: 'awaiting' });
    const list: any = await (await call('/api/automations', { cookie: u.cookie })).json();
    const run = list.runs[0];
    expect(run).toMatchObject({ status: 'awaiting', itemTitle: 'Robots build a bridge', ruleName: 'AI news' });
    const d: any = await (await call(`/api/drafts/${run.draftId}`, { cookie: u.cookie })).json();
    expect(d.variants.telegram).toBe('Clear short update about the story.');
    const sent = botCalls(net, 'sendMessage');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.chat_id).toBe('4242');
    expect(sent[0]!.body.text).toContain('Robots build a bridge');
    expect(sent[0]!.body.reply_markup.inline_keyboard.flat().map((b: any) => b.text)).toContain('Approve');
    expect(sent[0]!.body.parse_mode).toBeUndefined();
    // The item is marked drafted, and a second tick finds nothing new.
    await dueAgain(rule.id);
    expect(await runAutomation(env)).toMatchObject({ scanned: 0, outcome: null });
  });

  it('approves in the app: queues the posts and the publisher sends them', async () => {
    const u = await setup();
    await makeRule(u);
    await ingestItems(u.sourceId, [story('Robots win award')]);
    stubNet();
    await runAutomation(env);
    const run = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs[0];
    const ok = await post(u.cookie, `/api/automations/runs/${run.id}/approve`);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).run.status).toBe('queued');
    expect((await post(u.cookie, `/api/automations/runs/${run.id}/approve`)).status).toBe(400); // only once
    const net = stubNet();
    await runScheduled(env);
    expect(net.calls.some((c) => c.url.includes(`bot${CH_TOKEN}/sendMessage`))).toBe(true);
  });

  it('autopilot queues clean drafts, after quiet hours', async () => {
    const u = await setup();
    const nowMin = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    // Quiet from 1 minute ago for 2 hours: the post must wait until the end of the window.
    const start = (nowMin + 1439) % 1440;
    const end = (start + 120) % 1440;
    await makeRule(u, { mode: 'auto', quietStart: start, quietEnd: end });
    await ingestItems(u.sourceId, [story('Robots plant trees')]);
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('queued');
    const p: any = await env.DB.prepare("SELECT next_at, status FROM post WHERE workspace_id = (SELECT workspace_id FROM channel WHERE id = ?)").bind(u.channel.id).first();
    expect(p.status).toBe('queued');
    expect(p.next_at).toBeGreaterThan(Date.now() + 100 * 60_000);
  });

  const SLOP = 'In today’s fast-paced world, robots are a game-changer. Let’s delve in! 🚀🚀🚀 #ai #robots #tech #future';
  const lastRun = async (cookie: string) => ((await (await call('/api/automations', { cookie })).json()) as any).runs[0];

  it('autopilot never asks: it rewrites a sloppy draft twice, then drops it with the reason', async () => {
    const u = await setup();
    await linkTelegram(u.cookie, 7000 + Math.floor(Math.random() * 90000));
    await makeRule(u, { mode: 'auto', maxSlop: 0, include: 'walrus' });
    await ingestItems(u.sourceId, [story('Walrus delve deeper')]);
    const net = stubNet({ ai: SLOP });
    expect((await runAutomation(env)).outcome).toBe('retrying');
    expect((await runAutomation(env)).outcome).toBe('retrying');
    expect((await runAutomation(env)).outcome).toBe('skipped');
    expect((await lastRun(u.cookie)).reason).toMatch(/^Not posted\. Slop \d+ is over your limit of 0/);
    expect(botCalls(net, 'sendMessage')).toHaveLength(0);
    expect((await runAutomation(env)).outcome).toBe(null);
  });

  it('autopilot posts the rewrite when it comes out clean', async () => {
    const u = await setup();
    await makeRule(u, { mode: 'auto', maxSlop: 0, include: 'pelican' });
    await ingestItems(u.sourceId, [story('Pelican delve deeper')]);
    stubNet({ ai: SLOP });
    expect((await runAutomation(env)).outcome).toBe('retrying');
    stubNet({ ai: 'Robots built a footbridge in Leeds this week.' });
    expect((await runAutomation(env)).outcome).toBe('queued');
    const p: any = await env.DB.prepare('SELECT text FROM post WHERE draft_id = ?').bind((await lastRun(u.cookie)).draftId).first();
    expect(p.text).toContain('footbridge in Leeds');
  });

  it('autopilot tries an interrupted draft again, and posts it once', async () => {
    const u = await setup();
    await makeRule(u, { mode: 'auto', maxSlop: 100, image: true, imageFrom: 'site', include: 'ferret' });
    await ingestItems(u.sourceId, [story('Ferret stop halfway')]);
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('imaging');
    const run = await lastRun(u.cookie);
    await env.DB.prepare("UPDATE automation_run SET status = 'drafting', updated_at = ? WHERE id = ?").bind(Date.now() - 11 * 60_000, run.id).run();
    expect((await runAutomation(env)).outcome).toBe('queued');
    const n: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM post WHERE draft_id = ?').bind(run.draftId).first();
    expect(n.n).toBe(1);
  });

  it('keeps a story picture that is too big to store as a link', async () => {
    const u = await setup();
    await makeRule(u, { mode: 'auto', maxSlop: 100, image: true, imageFrom: 'site', include: 'ocelot' });
    await ingestItems(u.sourceId, [{ ...story('Ocelot paint big'), imageUrl: 'https://cdn.example/huge.png' }]);
    const net = stubNet();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (x: string, init: RequestInit = {}) => {
      if (String(x) === 'https://cdn.example/huge.png') return new Response(new Uint8Array(2_000_000), { headers: { 'content-type': 'image/png' } });
      return base(x, init);
    }));
    expect((await runAutomation(env)).outcome).toBe('imaging');
    expect((await runAutomation(env)).outcome).toBe('queued');
    await runScheduled(env);
    const photo = net.calls.find((c) => c.url.endsWith('/sendPhoto'))!;
    expect(photo.body.photo).toBe('https://cdn.example/huge.png');
    expect(photo.body.caption).toContain('Image: ');
  });

  it('stops at the daily cap without calling the AI', async () => {
    const u = await setup();
    await makeRule(u, { dailyCap: 1, include: 'quokkas' });
    await ingestItems(u.sourceId, [story('Quokkas one'), story('Quokkas two')]);
    stubNet();
    await runAutomation(env);
    const net = stubNet();
    // The second story was held during the scan, so there is nothing left to write.
    expect((await runAutomation(env)).outcome).toBeNull();
    expect(net.calls.some((c) => c.url.includes('groq'))).toBe(false);
  });

  it('holds stories over the daily limit and writes the newest when the limit has room', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 1, include: 'wombats' });
    await ingestItems(u.sourceId, [story('Wombats one'), story('Wombats two'), story('Wombats three')]);
    stubNet();
    // One story fits; the other two are held during the scan, without taking a tick.
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    // Limit still full: nothing to pick, and no AI call.
    let net = stubNet();
    expect((await runAutomation(env)).outcome).toBeNull();
    expect(net.calls.some((c) => c.url.includes('groq'))).toBe(false);
    const held = (await env.DB.prepare("SELECT id, reason FROM automation_run WHERE rule_id = ? AND status = 'capped' ORDER BY id").bind(rule.id).all<{ id: string; reason: string }>()).results;
    expect(held.map((h) => h.reason)).toEqual(['Waiting. Daily limit of 1 reached.', 'Waiting. Daily limit of 1 reached.']);
    // 25 hours later the limit has room: the newest held story is written, the older one keeps waiting.
    await env.DB.prepare('UPDATE automation_run SET drafted_at = drafted_at - 90000000 WHERE rule_id = ?').bind(rule.id).run();
    await env.DB.prepare('UPDATE automation_run SET created_at = created_at - 60000 WHERE id = ?').bind(held[0]!.id).run();
    net = stubNet();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    const status = async (id: string) => (await env.DB.prepare('SELECT status FROM automation_run WHERE id = ?').bind(id).first<{ status: string }>())!.status;
    expect(await status(held[1]!.id)).toBe('awaiting');
    expect(await status(held[0]!.id)).toBe('capped');
    expect((await runAutomation(env)).outcome).toBeNull();
  });

  it('tells Telegram once a day when the limit is reached, and drops held stories that got old', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 1, include: 'numbats' });
    await linkTelegram(u.cookie, 6_000_000 + Math.floor(Math.random() * 1e6));
    await ingestItems(u.sourceId, [story('Numbats one'), story('Numbats two'), story('Numbats three')]);
    let net = stubNet();
    await runAutomation(env);
    await runAutomation(env);
    await runAutomation(env);
    const notes = botCalls(net, 'sendMessage').filter((c) => String(c.body.text).startsWith('Daily limit reached'));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body.text).toContain('AI news');
    // Held 13 hours ago and the limit has room again: too old, so nothing is written.
    await env.DB.prepare('UPDATE automation_run SET drafted_at = drafted_at - 90000000, created_at = created_at - 46800000 WHERE rule_id = ?').bind(rule.id).run();
    net = stubNet();
    expect((await runAutomation(env)).outcome).toBeNull();
    const { runs }: any = await (await call('/api/automations', { cookie: u.cookie })).json();
    const old = runs.filter((r: any) => r.status === 'capped' && r.itemTitle.startsWith('Numbats'));
    expect(old.map((r: any) => r.reason)).toEqual(['Daily limit of 1 reached. Too old to post now.', 'Daily limit of 1 reached. Too old to post now.']);
  });

  it('Post now in Telegram writes a waiting story at once, and keeps the daily limit', async () => {
    const u = await setup();
    await makeRule(u, { dailyCap: 2 });
    const chat = await linkTelegram(u.cookie, 7_000_000 + Math.floor(Math.random() * 1e6));
    await ingestItems(u.sourceId, [story('Robots one'), story('Robots two'), story('Robots three')]);
    stubNet();
    await runAutomation(env);
    const tapNow = () => webhook({ callback_query: { id: 'q', data: 'now:menu', from: { id: chat }, message: { message_id: 9, chat: { id: chat, type: 'private' } } } });
    let net = stubNet();
    await tapNow();
    expect(botCalls(net, 'answerCallbackQuery')[0]!.body.text).toContain('Writing it now');
    expect(botCalls(net, 'sendMessage').map((c) => c.body.text).join()).toMatch(/New draft/);
    const runs: any = await (await call('/api/automations', { cookie: u.cookie })).json();
    expect(runs.runs.filter((r: any) => r.status === 'awaiting')).toHaveLength(2);
    net = stubNet();
    await tapNow();
    expect(botCalls(net, 'answerCallbackQuery')[0]!.body.text).toContain('Daily limit of 2');
    expect(net.calls.some((c) => c.url.includes('groq'))).toBe(false);
  });

  it('writes in the rule’s copied style, and a deleted style falls back to the house style', async () => {
    const u = await setup();
    const other = await setup();
    const addVoice = async (cookie: string) => ((await (await post(cookie, '/api/voices', { name: 'Pro', card: 'Opening: a bold number first.\nEmoji: none.', examples: ['Post one about the markets today.', 'Post two about the markets today.', 'Post three about the markets today.'] })).json()) as any).id as string;
    const mine = await addVoice(u.cookie);
    const theirs = await addVoice(other.cookie);
    expect((await post(u.cookie, '/api/automations', { name: 'x', channelIds: [u.channel.id], promptId: 'news-summary', voiceId: theirs })).status).toBe(400);
    const rule = await makeRule(u, { voiceId: mine });
    expect(rule.voiceId).toBe(mine);
    await ingestItems(u.sourceId, [story('Robots win')]);
    const net = stubNet();
    await runAutomation(env);
    const asked = net.calls.find((c) => c.url.includes('groq'))!.body.messages;
    expect(asked[0].content).toContain('a bold number first');
    expect((await call(`/api/voices/${mine}`, { method: 'DELETE', cookie: u.cookie })).status).toBe(204);
    const list: any = await (await call('/api/automations', { cookie: u.cookie })).json();
    expect(list.rules.find((r: any) => r.id === rule.id).voiceId).toBeNull();
  });

  it('pauses a rule after three drafting failures and says why', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 10 });
    await linkTelegram(u.cookie);
    await ingestItems(u.sourceId, [story('Robots a'), story('Robots b'), story('Robots c')]);
    const net = stubNet({ aiStatus: 401 });
    for (let i = 0; i < 3; i++) expect((await runAutomation(env)).outcome).toBe('failed');
    const r: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).rules.find((x: any) => x.id === rule.id);
    expect(r.enabled).toBe(false);
    expect(r.pausedReason).toBeTruthy();
    expect(botCalls(net, 'sendMessage').some((c) => c.body.text.startsWith('Rule paused'))).toBe(true);
    expect(JSON.stringify(net.calls.filter((c) => c.url.includes(`bot${BOT}`)))).not.toContain(KEY);
  });
});

describe('unslop and image switches', () => {
  // The cron claims the oldest pending run across all workspaces: clear what earlier tests left behind.
  beforeEach(async () => { await env.DB.prepare("UPDATE automation_run SET status = 'skipped' WHERE status IN ('pending', 'drafting')").run(); });
  const SLOPPY = 'In today’s fast-paced world, robots delve into a rich tapestry of bridges.';
  const CLEAN = 'Robots built a footbridge in Leeds this week.';
  const draftText = async (cookie: string) => {
    const runs: any = ((await (await call('/api/automations', { cookie })).json()) as any).runs;
    const d: any = await (await call(`/api/drafts/${runs[0].draftId}`, { cookie })).json();
    return Object.values(d.variants)[0] as string;
  };

  it('rewrites a sloppy draft with the Unslop step by default', async () => {
    const u = await setup();
    const rule = await makeRule(u);
    expect(rule).toMatchObject({ unslop: true, image: false });
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    const net = stubNet({ ai: SLOPPY, aiRewrite: CLEAN });
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect(await draftText(u.cookie)).toBe(CLEAN);
    expect(net.calls.filter((c) => c.url.includes('api.groq.com')).length).toBe(2);
  });

  const COPY = 'Otters build a new bridge in Leeds.';
  it.each([
    ['keeps a rewrite that copies less', 'Leeds has a footbridge made by machines.', true],
    ['drops a rewrite that copies as much and reads worse', `${COPY} Let’s delve in.`, false],
  ])('sends a draft with no slop that copies the story to Unslop: %s', async (_, aiRewrite, kept) => {
    const u = await setup();
    await makeRule(u, { include: 'otters' }); // its own word: every test here shares one source
    await ingestItems(u.sourceId, [story(COPY)]);
    const net = stubNet({ ai: COPY, aiRewrite });
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    const ai = net.calls.filter((c) => c.url.includes('api.groq.com'));
    expect(ai).toHaveLength(2);
    expect(JSON.stringify(ai[1]!.body)).toContain('copied from the original story');
    expect(await draftText(u.cookie)).toBe(kept ? aiRewrite : COPY);
  });

  it('sends a clean draft that runs long back to be shortened, and puts the link on its own line', async () => {
    const u = await setup();
    await makeRule(u, { include: 'badgers' });
    await ingestItems(u.sourceId, [story('Badgers dig a tunnel')]);
    const net = stubNet({ ai: 'A plain sentence on the tunnel. '.repeat(8), aiRewrite: 'The tunnel is finished. https://v.example/t' });
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    const ai = net.calls.filter((c) => c.url.includes('api.groq.com'));
    expect(ai).toHaveLength(2);
    expect(JSON.stringify(ai[1]!.body)).toContain('Shorten it to at most 25 words');
    expect(await draftText(u.cookie)).toBe('The tunnel is finished.\n\nhttps://v.example/t');
  });

  it('keeps the draft as written when Unslop is off', async () => {
    const u = await setup();
    await makeRule(u, { unslop: false });
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    const net = stubNet({ ai: SLOPPY, aiRewrite: CLEAN });
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect(await draftText(u.cookie)).toBe(SLOPPY);
    expect(net.calls.filter((c) => c.url.includes('api.groq.com')).length).toBe(1);
  });

  it('attaches an image on the next tick, and each tick stays inside the subrequest budget', async () => {
    const u = await setup();
    await linkTelegram(u.cookie, 7000 + Math.floor(Math.random() * 90000));
    const k: any = await (await post(u.cookie, '/api/keys', { provider: 'openai', apiKey: ['sk', 'proj', 'IMAGETEST0123456789abcdef'].join('-') })).json();
    await call('/api/model-settings/image', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'gpt-image-1' }] }) });
    await makeRule(u, { image: true });
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    const net = stubNet({ ai: 'In today’s fast-paced world, robots delve into bridges.', aiRewrite: 'Robots built a bridge.' });
    await ensureWebhook(env); // registered once in production; keep it out of the count
    // Free plan: 50 subrequests per invocation, and D1 queries count. Keep headroom for more platforms.
    const t1 = await counted(net, () => runAutomation(env));
    expect(t1.result.outcome).toBe('imaging');
    expect(t1.used).toBeLessThan(45);
    const t2 = await counted(net, () => runAutomation(env));
    expect(t2.result.outcome).toBe('awaiting');
    expect(t2.used).toBeLessThan(45);
    const runs: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs;
    const d: any = await (await call(`/api/drafts/${runs[0].draftId}`, { cookie: u.cookie })).json();
    expect(d.media).toHaveLength(1);
    expect(Object.values(d.variants)[0]).toBe('Robots built a bridge.');
    expect(botCalls(net, 'sendMessage').at(-1)!.body.text).toContain('Image attached');
  });

  async function imageRule(u: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) {
    await linkTelegram(u.cookie, 7000 + Math.floor(Math.random() * 90000));
    const k: any = await (await post(u.cookie, '/api/keys', { provider: 'openai', apiKey: ['sk', 'proj', 'IMAGETEST0123456789abcdef'].join('-') })).json();
    await call('/api/model-settings/image', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'gpt-image-1' }] }) });
    const rule = await makeRule(u, { image: true, ...over });
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    return rule;
  }

  it('does not post twice when the draft was published from Studio before its image', async () => {
    const u = await setup();
    await imageRule(u, { mode: 'auto', maxSlop: 100 });
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('imaging');
    const runs: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs.filter((r: any) => r.draftId);
    expect((await post(u.cookie, `/api/drafts/${runs[0].draftId}/publish`, { channelIds: [u.channel.id] })).status).toBe(200);
    expect((await runAutomation(env)).outcome).toBe('queued');
    const n: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM post WHERE draft_id = ?').bind(runs[0].draftId).first();
    expect(n.n).toBe(1);
  });

  it('stops at the image tick when the rule was turned off', async () => {
    const u = await setup();
    const rule = await imageRule(u, { mode: 'auto', maxSlop: 100 });
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('imaging');
    await post(u.cookie, `/api/automations/${rule.id}/enabled`, { enabled: false });
    expect((await runAutomation(env)).outcome).toBe('skipped');
    const n: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM post WHERE workspace_id = (SELECT workspace_id FROM rule WHERE id = ?)').bind(rule.id).first();
    expect(n.n).toBe(0);
  });

  it('automatic images do not use the Studio library allowance', async () => {
    const u = await setup();
    await imageRule(u);
    const ws: any = await env.DB.prepare('SELECT workspace_id FROM channel WHERE id = ?').bind(u.channel.id).first();
    // Fill the Studio library (40 files).
    for (let i = 0; i < 40; i++) {
      await env.DB.prepare("INSERT INTO media (id, workspace_id, kind, mime, size, alt, created_at) VALUES (?, ?, 'upload', 'image/png', 10, '', ?)").bind(`md_fill${i}${Date.now()}`, ws.workspace_id, Date.now()).run();
    }
    const net = stubNet();
    await runAutomation(env);
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect(botCalls(net, 'sendMessage').at(-1)!.body.text).toContain('Image attached');
    const auto: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM media WHERE workspace_id = ? AND auto = 1').bind(ws.workspace_id).first();
    expect(auto.n).toBe(1);
  });

  it('keeps a rewrite only if it still fits the platform', async () => {
    const u = await setup();
    await makeRule(u);
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    const SLOPPY = 'In today’s fast-paced world, robots delve into bridges.';
    stubNet({ ai: SLOPPY, aiRewrite: 'Robots built a bridge. '.repeat(250) }); // far over Telegram's 4096
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    const runs: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs;
    const d: any = await (await call(`/api/drafts/${runs[0].draftId}`, { cookie: u.cookie })).json();
    expect(Object.values(d.variants)[0]).toBe(SLOPPY);
  });

  it('takes the image from the story page when the rule says so, with no AI key, inside the budget', async () => {
    const u = await setup();
    await linkTelegram(u.cookie, 7100 + Math.floor(Math.random() * 90000));
    const rule = await makeRule(u, { image: true, imageFrom: 'site' });
    expect(rule).toMatchObject({ image: true, imageFrom: 'site' });
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    const net = stubNet();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (x: string, init: RequestInit = {}) => {
      if (String(x) === 'https://cdn.example/hero.png') return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]), { headers: { 'content-type': 'image/png' } });
      if (!init.method) return new Response('<meta property="og:image" content="https://cdn.example/hero.png">', { headers: { 'content-type': 'text/html' } });
      return base(x, init);
    }));
    expect((await runAutomation(env)).outcome).toBe('imaging');
    const { result, used } = await counted(net, () => runAutomation(env));
    expect(result.outcome).toBe('awaiting');
    expect(used).toBeLessThan(43);
    const runs: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs;
    const d: any = await (await call(`/api/drafts/${runs[0].draftId}`, { cookie: u.cookie })).json();
    expect(d.media).toHaveLength(1);
    const m: any = await env.DB.prepare('SELECT provider, attribution, auto, size FROM media WHERE id = ?').bind(d.media[0]).first();
    expect(m).toMatchObject({ provider: 'web', auto: 1, size: 10 });
    expect(m.attribution).toMatch(/^Image: /);
  });

  it('still asks when the image fails, and says why', async () => {
    const u = await setup();
    await linkTelegram(u.cookie, 7000 + Math.floor(Math.random() * 90000));
    await makeRule(u, { image: true });
    await ingestItems(u.sourceId, [story('Robots build a bridge')]);
    // Groq can't draw and there's no built-in model in tests: the image step has no model.
    const net = stubNet();
    expect((await runAutomation(env)).outcome).toBe('imaging');
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    const msg = botCalls(net, 'sendMessage').at(-1)!.body.text as string;
    expect(msg).toContain('No image: Set an image model with your own key in Models.');
  });
});

describe('priority', () => {
  it('gives priority users exactly the share of minutes, spread out', () => {
    const minutes = (share: number, from: number) => Array.from({ length: 100 }, (_, i) => priorityFirst(share, (from + i) * 60_000 + 5_000));
    for (const share of [0, 50, 80, 100]) expect(minutes(share, 12_345).filter(Boolean).length).toBe(share);
    // 80%: never more than one non-priority minute in a row.
    expect(minutes(80, 0).map((p) => (p ? 'p' : '-')).join('')).not.toContain('--');
  });

  async function twoWaiting(tag: string) {
    const a = await setup();
    const b = await setup();
    const ruleA = await makeRule(a, { include: tag });
    const ruleB = await makeRule(b, { include: tag });
    await ingestItems(a.sourceId, [story(`${tag} one`)]);
    await scanRules(env);
    const runOf = (ruleId: string) => env.DB.prepare('SELECT id, status FROM automation_run WHERE rule_id = ?').bind(ruleId).first<{ id: string; status: string }>();
    await env.DB.prepare('UPDATE automation_run SET created_at = created_at - 60000 WHERE id = ?').bind((await runOf(ruleA.id))!.id).run();
    await env.DB.prepare('UPDATE workspace SET priority = 1 WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)').bind(b.email).run();
    return { a, b, ruleA, ruleB, runOf, done: () => env.DB.prepare('UPDATE workspace SET priority = 0 WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)').bind(b.email).run() };
  }

  it('in a non-priority minute, the user who waited longer goes first', async () => {
    const w = await twoWaiting('okapis');
    await setPriorityShare(env, 0);
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect((await w.runOf(w.ruleA.id))!.status).toBe('awaiting');
    expect((await w.runOf(w.ruleB.id))!.status).toBe('pending');
    await w.done();
    await setPriorityShare(env, 80);
  });

  it('writes a priority workspace’s story first, even when another waited longer', async () => {
    await setPriorityShare(env, 100);
    const a = await setup();
    const b = await setup();
    const ruleA = await makeRule(a, { include: 'tapirs' });
    const ruleB = await makeRule(b, { include: 'tapirs' });
    await ingestItems(a.sourceId, [story('Tapirs one')]);
    await scanRules(env);
    const runOf = (ruleId: string) => env.DB.prepare('SELECT id, status FROM automation_run WHERE rule_id = ?').bind(ruleId).first<{ id: string; status: string }>();
    await env.DB.prepare('UPDATE automation_run SET created_at = created_at - 60000 WHERE id = ?').bind((await runOf(ruleA.id))!.id).run();
    await env.DB.prepare('UPDATE workspace SET priority = 1 WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)').bind(b.email).run();
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect((await runOf(ruleB.id))!.status).toBe('awaiting');
    expect((await runOf(ruleA.id))!.status).toBe('pending');
    await env.DB.prepare('UPDATE workspace SET priority = 0 WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)').bind(b.email).run();
    await setPriorityShare(env, 80);
  });
});

describe('priority share across waiting stories', () => {
  it.each([[0, 'A'], [100, 'B']] as const)('at %i%%, group %s gets the slot with all its work', async (share, winner) => {
    const tag = `numbats${share}`;
    const a = await setup();
    const b = await setup();
    const rules = { A: await makeRule(a, { include: tag }), B: await makeRule(b, { include: tag }) };
    await ingestItems(a.sourceId, [story(`${tag} one`)]);
    await scanRules(env);
    const setPriority = (n: number) => env.DB.prepare('UPDATE workspace SET priority = ? WHERE owner_id = (SELECT id FROM "user" WHERE email = ?)').bind(n, b.email).run();
    await setPriority(1);
    await setPriorityShare(env, share);
    // The favoured user's only story was held by a daily limit that has room again; the other user's is pending.
    await env.DB.prepare("UPDATE automation_run SET status = 'capped', reason = 'Waiting. Daily limit of 5 reached.' WHERE rule_id = ?").bind(rules[winner].id).run();
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    const status = async (id: string) => (await env.DB.prepare('SELECT status FROM automation_run WHERE rule_id = ?').bind(id).first<{ status: string }>())!.status;
    expect(await status(rules[winner].id)).toBe('awaiting');
    expect(await status(rules[winner === 'A' ? 'B' : 'A'].id)).toBe('pending');
    // Nothing left for the favoured group: the slot goes to the other one.
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    await setPriority(0);
    await setPriorityShare(env, 80);
  });
});

describe('several runs per tick', () => {
  afterEach(() => { Object.assign(TICK, { heavy: 1, steps: 1 }); });

  it('writes up to 3 stories in one tick, with outside calls under the free 50', async () => {
    Object.assign(TICK, { heavy: 3, steps: 10 });
    const u = await setup();
    await linkTelegram(u.cookie, 8_000_000 + Math.floor(Math.random() * 1e6));
    await makeRule(u, { dailyCap: 10, include: 'axolotls' });
    await ingestItems(u.sourceId, [1, 2, 3, 4].map((n) => story(`Axolotls ${n}`)));
    const net = stubNet({ ai: 'In today’s fast-paced world, axolotls delve into ponds.', aiRewrite: 'Axolotls swam.' });
    await ensureWebhook(env);
    const before = net.calls.length;
    const tick = await runAutomation(env);
    expect(tick.outcomes).toEqual(['awaiting', 'awaiting', 'awaiting']);
    expect(net.calls.length - before).toBeLessThan(50);
    expect((await runAutomation(env)).outcomes).toEqual(['awaiting']);
  });

  it('never draws the image in the same tick that wrote the draft', async () => {
    Object.assign(TICK, { heavy: 3, steps: 10 });
    const u = await setup();
    await makeRule(u, { image: true, imageFrom: 'site', include: 'capybaras' });
    await ingestItems(u.sourceId, [story('Capybaras relax')]);
    stubNet();
    expect((await runAutomation(env)).outcomes).toEqual(['imaging']);
  });

  it('scans read only new items, by source and time', async () => {
    const { results } = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT i.id FROM item i JOIN workspace_source ws ON ws.source_id = i.source_id AND ws.workspace_id = ?1 AND ws.enabled = 1
       LEFT JOIN item_state st ON st.workspace_id = ?1 AND st.item_id = i.id WHERE i.fetched_at > ?2 AND (st.state IS NULL OR st.state = 'saved')
       ORDER BY i.fetched_at, i.id LIMIT 200`,
    ).bind('ws_x', 0).all<{ detail: string }>();
    expect(results.map((r) => r.detail).join(' | ')).toContain('item_source_fetched_idx (source_id=? AND fetched_at>?)');
  });
});

describe('free model limit in automations', () => {
  it('marks runs capped, not failed, when the free daily drafts are used, so the rule keeps going', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 10 });
    await ingestItems(u.sourceId, [story('Robots x'), story('Robots y'), story('Robots z')]);
    stubNet({ aiStatus: 429, aiMsg: 'You’ve used today’s 25 free drafts. They reset at 00:00 UTC, or add your own key in AI keys.' });
    for (let i = 0; i < 3; i++) expect((await runAutomation(env)).outcome).toBe('capped');
    const r: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).rules.find((x: any) => x.id === rule.id);
    expect(r.enabled).toBe(true);
  });
  it('a story the free model could not write does not use up the daily limit', async () => {
    const u = await setup();
    await makeRule(u, { dailyCap: 1 });
    await ingestItems(u.sourceId, [story('Robots x')]);
    stubNet({ aiStatus: 503, aiMsg: 'The free model is busy or has used today’s allowance. Try again later, or add your own key in AI keys.' });
    expect((await runAutomation(env)).outcome).toBe('capped');
    await ingestItems(u.sourceId, [story('Robots y')]);
    await env.DB.prepare('UPDATE rule SET last_scan_at = last_scan_at - 600000').run();
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
  });

  it('treats the shared allowance being used or the admin pause the same way', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 10 });
    await ingestItems(u.sourceId, [story('Robots x'), story('Robots y'), story('Robots z')]);
    stubNet({ aiStatus: 503, aiMsg: 'The free model is busy or has used today’s allowance. Try again later, or add your own key in AI keys.' });
    for (let i = 0; i < 3; i++) expect((await runAutomation(env)).outcome).toBe('capped');
    const r: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).rules.find((x: any) => x.id === rule.id);
    expect(r.enabled).toBe(true);
  });

  it('still fails (and pauses) when another model in the chain is broken, even if the free one is capped', async () => {
    const u = await setup();
    const k: any = await (await post(u.cookie, '/api/keys', { provider: 'groq', apiKey: KEY })).json();
    await call('/api/model-settings/draft', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'broken' }, { keyId: k.id, model: 'capped' }] }) });
    const rule = await makeRule(u, { dailyCap: 10 });
    await ingestItems(u.sourceId, [story('Robots x'), story('Robots y'), story('Robots z')]);
    stubNet({ aiStatus: 401, aiMsgFor: (m) => (m === 'capped' ? 'You’ve used today’s 25 free drafts. They reset at 00:00 UTC.' : 'invalid api key') });
    for (let i = 0; i < 3; i++) expect((await runAutomation(env)).outcome).toBe('failed');
    const r: any = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).rules.find((x: any) => x.id === rule.id);
    expect(r.enabled).toBe(false);
  });
});

describe('telegram bot', () => {
  it('rejects calls without the webhook secret', async () => {
    expect((await webhook({ message: {} }, 'wrong')).status).toBe(403);
    expect((await app.request(`${ORIGIN}/api/telegram/webhook`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }, env)).status).toBe(403);
  });

  it('linking adds a Telegram inbox channel once, and a relink moves it to the new chat', async () => {
    const u = await signUp();
    stubNet();
    const link = async (chat: number) => {
      const r: any = await (await post(u.cookie, '/api/telegram/link')).json();
      await webhook({ message: { chat: { id: chat, type: 'private' }, from: { username: 'sam' }, text: `/start ${r.code}` } });
      await webhook({ callback_query: { id: 'q', data: `link:${r.code}`, from: { id: chat, username: 'sam' }, message: { message_id: 5, chat: { id: chat, type: 'private' } } } });
    };
    await link(91);
    let list: any = await (await call('/api/channels', { cookie: u.cookie })).json();
    expect(list.channels).toHaveLength(1);
    expect(list.channels[0]).toMatchObject({ kind: 'telegram', label: 'Telegram inbox', account: '@sam', config: { chatId: '91', via: 'app', owner: '91', inbox: '1' } });
    // Adding the inbox by hand again is refused.
    expect((await post(u.cookie, '/api/channels', { kind: 'telegram', fields: { chatId: 'me' } })).status).toBe(409);
    await link(92);
    list = await (await call('/api/channels', { cookie: u.cookie })).json();
    expect(list.channels).toHaveLength(1);
    expect(list.channels[0].config).toMatchObject({ chatId: '92', owner: '92' });
  });

  it('own bot is Pro only', async () => {
    const u = await signUp();
    stubNet();
    const r = await post(u.cookie, '/api/channels', { kind: 'telegram', fields: { botToken: CH_TOKEN, chatId: '@mynews' } });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).pro).toBe(true);
    await makePro(u.email);
    expect((await post(u.cookie, '/api/channels', { kind: 'telegram', fields: { botToken: CH_TOKEN, chatId: '@mynews' } })).status).toBe(201);
  });

  it('links with a one-time code; /stop never unlinks', async () => {
    const u = await signUp();
    const net = stubNet();
    const r: any = await (await post(u.cookie, '/api/telegram/link')).json();
    expect(r.url).toBe(`https://t.me/quilark_test_bot?start=${r.code}`);
    await webhook({ message: { chat: { id: 77, type: 'private' }, text: `/start ${r.code}` } });
    await webhook({ callback_query: { id: 'q', data: `link:${r.code}`, from: { id: 77, username: 'me' }, message: { message_id: 5, chat: { id: 77, type: 'private' } } } });
    expect(((await (await call('/api/telegram', { cookie: u.cookie })).json()) as any).linked).toBeTruthy();
    // The code is single use.
    await webhook({ message: { chat: { id: 78, type: 'private' }, text: `/start ${r.code}` } });
    expect(botCalls(net, 'sendMessage').at(-1)!.body.text).toMatch(/wrong or expired/);
    const row: any = await env.DB.prepare('SELECT chat_id FROM tg_link WHERE chat_id = ?').bind('77').first();
    expect(row.chat_id).toBe('77');
    // Group chats are ignored.
    const before = net.calls.length;
    await webhook({ message: { chat: { id: -5, type: 'group' }, text: '/stop' } });
    expect(net.calls.length).toBe(before);
    await webhook({ message: { chat: { id: 77, type: 'private' }, text: '/stop' } });
    expect(botCalls(net, 'sendMessage').at(-1)!.body.text).toMatch(/Nothing was changed/);
    expect(((await (await call('/api/telegram', { cookie: u.cookie })).json()) as any).linked).toBeTruthy();
    // Codes are stored hashed.
    const codes: any = await env.DB.prepare('SELECT code_hash FROM tg_code').all();
    expect(JSON.stringify(codes.results)).not.toContain(r.code);
  });

  it('acts on buttons only from the linked chat', async () => {
    const u = await setup();
    await makeRule(u);
    const chat = await linkTelegram(u.cookie, 9001);
    await ingestItems(u.sourceId, [story('Robots ship it')]);
    stubNet();
    await runAutomation(env);
    const runById = async (id: string) => ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs.find((r: any) => r.id === id);
    const run = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs.find((r: any) => r.draftId);
    const net = stubNet();
    await webhook({ callback_query: { id: 'cq1', data: `ok:${run.id}`, message: { message_id: 3, chat: { id: 1234 }, text: 'x' } } });
    expect(botCalls(net, 'answerCallbackQuery').at(-1)!.body.text).toMatch(/Not linked/);
    expect((await runById(run.id)).status).toBe('awaiting');
    await webhook({ callback_query: { id: 'cq2', data: `ok:${run.id}`, message: { message_id: 3, chat: { id: chat }, text: 'Draft text' } } });
    expect(botCalls(net, 'answerCallbackQuery').at(-1)!.body.text).toMatch(/Approved/);
    expect(botCalls(net, 'editMessageText').at(-1)!.body.text).toContain('— Approved');
    expect((await runById(run.id)).status).toBe('queued');
  });

  it('alerts the linked chat when a post fails for good, with a Retry button', async () => {
    const u = await setup();
    await linkTelegram(u.cookie, 555);
    const d: any = await (await post(u.cookie, '/api/drafts', {})).json();
    await call(`/api/drafts/${d.id}`, { method: 'PATCH', cookie: u.cookie, body: JSON.stringify({ revision: d.revision, platforms: ['telegram'], variants: { telegram: 'Hello' } }) });
    const net = stubNet({ channelStatus: 403 });
    const res: any = await (await post(u.cookie, `/api/drafts/${d.id}/publish`, { channelIds: [u.channel.id] })).json();
    expect(res.posts[0].status).toBe('failed');
    const alert = botCalls(net, 'sendMessage').at(-1)!;
    expect(alert.body.chat_id).toBe('555');
    expect(alert.body.text).toMatch(/^Post failed · News/);
    expect(alert.body.text).not.toContain(CH_TOKEN);
    expect(alert.body.reply_markup.inline_keyboard[0][0]).toMatchObject({ text: 'Retry', callback_data: `retry:${res.posts[0].id}` });
  });
});

describe('review fixes', () => {
  it('keeps every match in a big batch, not just the first few', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 20 });
    const tag = crypto.randomUUID().slice(0, 8);
    await ingestItems(u.sourceId, Array.from({ length: 8 }, (_, i) => story(`Robots ${tag} ${i}`)));
    stubNet();
    await runAutomation(env);
    const r: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM automation_run WHERE rule_id = ? AND item_title LIKE ?').bind(rule.id, `Robots ${tag} %`).first();
    expect(r.n).toBe(8);
  });

  it('writes a version for every platform the rule posts to', async () => {
    const u = await setup();
    stubNet();
    const add = async (kind: string, fields: Record<string, string>) => ((await (await post(u.cookie, '/api/channels', { kind, fields })).json()) as any).id;
    const ids = [
      u.channel.id,
      await add('discord', { webhookUrl: 'https://discord.com/api/webhooks/123/abc' }),
      await add('slack', { webhookUrl: 'https://hooks.slack.com/services/T0/B0/xyz12' }),
      await add('mastodon', { instance: 'https://mastodon.example', accessToken: 'tok_1234567890' }), // gitleaks:allow (fake test fixture)
    ];
    vi.unstubAllGlobals();
    await makeRule(u, { channelIds: ids });
    await ingestItems(u.sourceId, [story('Robots everywhere')]);
    stubNet();
    await runAutomation(env);
    const run = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs[0];
    const d: any = await (await call(`/api/drafts/${run.draftId}`, { cookie: u.cookie })).json();
    expect(Object.keys(d.variants).sort()).toEqual(['discord', 'mastodon', 'slack', 'telegram']);
    expect((await post(u.cookie, `/api/automations/runs/${run.id}/approve`)).status).toBe(200);
    const n: any = await env.DB.prepare("SELECT COUNT(*) AS n FROM post WHERE draft_id = ? AND status = 'queued'").bind(run.draftId).first();
    expect(n.n).toBe(4);
  });

  it('never posts twice when the draft was already published from Studio', async () => {
    const u = await setup();
    await makeRule(u);
    await ingestItems(u.sourceId, [story('Robots publish')]);
    stubNet();
    await runAutomation(env);
    const run = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs[0];
    expect((await post(u.cookie, `/api/drafts/${run.draftId}/publish`, { channelIds: [u.channel.id] })).status).toBe(200);
    expect((await post(u.cookie, `/api/automations/runs/${run.id}/approve`)).status).toBe(400);
    const n: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM post WHERE draft_id = ?').bind(run.draftId).first();
    expect(n.n).toBe(1);
  });

  it('clears a run whose draft was deleted', async () => {
    const u = await setup();
    await makeRule(u);
    await ingestItems(u.sourceId, [story('Robots vanish')]);
    stubNet();
    await runAutomation(env);
    const run = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs.find((r: any) => r.draftId);
    await call(`/api/drafts/${run.draftId}`, { method: 'DELETE', cookie: u.cookie });
    expect((await post(u.cookie, `/api/automations/runs/${run.id}/approve`)).status).toBe(400);
    // Read directly: the list shows 60 runs, and earlier tests' stories share this feed.
    expect((await env.DB.prepare('SELECT status FROM automation_run WHERE id = ?').bind(run.id).first<{ status: string }>())!.status).toBe('skipped');
  });

  it('puts a run back in Needs you when a rewrite fails', async () => {
    const u = await setup();
    await makeRule(u);
    await ingestItems(u.sourceId, [story('Robots rewrite')]);
    stubNet();
    await runAutomation(env);
    const run = ((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs[0];
    stubNet({ aiStatus: 500 });
    expect((await post(u.cookie, `/api/automations/runs/${run.id}/regenerate`)).status).toBe(400);
    expect(((await (await call('/api/automations', { cookie: u.cookie })).json()) as any).runs[0].status).toBe('awaiting');
  });

  it('turns a rule off even after its channel is gone, but not back on', async () => {
    const u = await setup();
    const rule = await makeRule(u);
    await call(`/api/channels/${u.channel.id}`, { method: 'DELETE', cookie: u.cookie });
    expect((await post(u.cookie, `/api/automations/${rule.id}/enabled`, { enabled: false })).status).toBe(200);
    expect((await post(u.cookie, `/api/automations/${rule.id}/enabled`, { enabled: true })).status).toBe(400);
  });
});

describe('webhook self-registration', () => {
  it('registers the bot webhook once, then skips Telegram until something changes', async () => {
    const { ensureWebhook } = await import('../src/data/telegram');
    await env.DB.prepare("DELETE FROM app_setting WHERE key = 'tg_webhook'").run();
    const net = stubNet();
    expect(await ensureWebhook(env)).toBe(true);
    const set = botCalls(net, 'setWebhook');
    expect(set).toHaveLength(1);
    expect(set[0]!.body).toMatchObject({ url: 'http://localhost:8787/api/telegram/webhook', secret_token: env.TG_WEBHOOK_SECRET });
    expect(await ensureWebhook(env)).toBe(false);
    expect(botCalls(net, 'setWebhook')).toHaveLength(1);
    const row: any = await env.DB.prepare("SELECT value FROM app_setting WHERE key = 'tg_webhook'").first();
    expect(row.value).not.toContain(env.TG_WEBHOOK_SECRET!);
  });
});

describe('posts spread over the day', () => {
  beforeEach(() => { TICK.spread = true; });
  afterEach(() => { TICK.spread = false; });
  const runs = async (ruleId: string) => (await env.DB.prepare('SELECT id, item_title AS title, status, reason FROM automation_run WHERE rule_id = ? ORDER BY item_title').bind(ruleId).all<{ id: string; title: string; status: string; reason: string | null }>()).results;
  const ago = (ruleId: string, ms: number) => env.DB.prepare('UPDATE automation_run SET drafted_at = drafted_at - ? WHERE rule_id = ? AND drafted_at IS NOT NULL').bind(ms, ruleId).run();
  const list = async (cookie: string, id: string) => ((await (await call('/api/automations', { cookie })).json()) as any).rules.find((r: any) => r.id === id);

  it('of stories that arrive together, writes the most recently published first', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 6, include: 'zorillas' });
    const h = 3_600_000;
    await ingestItems(u.sourceId, [5, 1, 6, 3, 2, 4].map((n) => ({ ...story(`Zorillas ${n}`), publishedAt: Date.now() - n * h })));
    stubNet();
    const written = async () => (await env.DB.prepare('SELECT item_title AS t FROM automation_run WHERE rule_id = ? AND drafted_at IS NOT NULL ORDER BY item_title').bind(rule.id).all<{ t: string }>()).results.map((r) => r.t);
    await runAutomation(env);
    expect(await written()).toEqual(['Zorillas 1']);
    await ago(rule.id, 5 * h);
    await runAutomation(env);
    expect(await written()).toEqual(['Zorillas 1', 'Zorillas 2']);
  });

  it('leaves the old posts of a newly added X account in the Inbox', async () => {
    const u = await setup();
    const ws = (await env.DB.prepare('SELECT workspace_id AS w FROM workspace_source WHERE id = ?').bind(u.wsSource).first<{ w: string }>())!.w;
    const sid = `src_${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO source (id, url, kind, api, catalog_id, title, owner_workspace_id, created_at) VALUES (?, ?, 'api', 'getxapi', 'x-account', '@a', ?, 0)").bind(sid, `https://x.example/${sid}`, ws),
      env.DB.prepare("INSERT INTO workspace_source (id, workspace_id, source_id, label, include_json, exclude_json, created_at) VALUES (?, ?, ?, 'X: @a', '[]', '[]', 0)").bind(`ws_${sid}`, ws, sid),
    ]);
    const rule = await makeRule(u, { dailyCap: 6, include: 'fossas' });
    const day = 86_400_000;
    const { recordResult } = await import('../src/data/sources');
    await recordResult(env, sid, { ok: true, items: [['old', 30], ['new', 0.1]].map(([t, d]) => ({ guid: `x:${t}`, title: `Fossas ${t}`, url: `https://x.com/a/status/${t}`, summary: '', publishedAt: Date.now() - Number(d) * day })) });
    await scanRules(env, 50);
    expect((await runs(rule.id)).map((r) => r.title)).toEqual(['Fossas new']);
    const kept = await env.DB.prepare('SELECT title FROM item WHERE source_id = ? ORDER BY title').bind(sid).all<{ title: string }>();
    expect(kept.results.map((r) => r.title)).toEqual(['Fossas new', 'Fossas old']); // both are stored for the Inbox
  });

  it('does not write an X post again when its account is removed and added back', async () => {
    const u = await setup();
    const ws = (await env.DB.prepare('SELECT workspace_id AS w FROM workspace_source WHERE id = ?').bind(u.wsSource).first<{ w: string }>())!.w;
    const rule = await makeRule(u, { dailyCap: 6, include: 'kowaris' });
    const { recordResult } = await import('../src/data/sources');
    const add = async (api: string) => {
      const sid = `src_${crypto.randomUUID()}`;
      await env.DB.batch([
        env.DB.prepare("INSERT INTO source (id, url, kind, api, catalog_id, title, owner_workspace_id, created_at) VALUES (?, ?, 'api', ?, 'x-account', '@n', ?, 0)").bind(sid, `https://x.example/${sid}`, api, ws),
        env.DB.prepare("INSERT INTO workspace_source (id, workspace_id, source_id, label, include_json, exclude_json, created_at) VALUES (?, ?, ?, 'X: @n', '[]', '[]', 0)").bind(`ws_${sid}`, ws, sid),
      ]);
      await recordResult(env, sid, { ok: true, items: [{ guid: 'x:77', title: 'Kowaris rise', url: 'https://x.com/n/status/77', summary: '', publishedAt: Date.now() - 60_000 }] });
      await env.DB.prepare('UPDATE rule SET last_scan_at = 1 WHERE id = ?').bind(rule.id).run();
      return sid;
    };
    stubNet();
    const sid = await add('getxapi');
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    await env.DB.prepare('DELETE FROM source WHERE id = ?').bind(sid).run();
    await add('twitterapis');
    await env.DB.prepare('UPDATE automation_run SET drafted_at = drafted_at - 20000000 WHERE rule_id = ?').bind(rule.id).run(); // past the gap
    await runAutomation(env);
    expect((await runs(rule.id)).map((r) => r.status).sort()).toEqual(['awaiting', 'skipped']);
  });

  it('writes one story, holds the rest, and takes the next only after the gap', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 6, include: 'bilbies' });
    await ingestItems(u.sourceId, [story('Bilbies 1'), story('Bilbies 2'), story('Bilbies 3')]);
    stubNet();
    expect((await list(u.cookie, rule.id)).nextAt).toBeNull();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect((await runAutomation(env)).outcome).toBeNull();
    const held = (await runs(rule.id)).filter((r) => r.status === 'capped');
    expect(held).toHaveLength(2);
    expect(held[0]!.reason).toBe('Waiting. Posts are spread over the day.');
    const { nextAt } = await list(u.cookie, rule.id);
    expect(Math.abs(nextAt - Date.now() - 4 * 3_600_000)).toBeLessThan(60_000);
    // A story that arrives inside the gap waits too.
    await ingestItems(u.sourceId, [story('Bilbies 4')]);
    await dueAgain(rule.id);
    expect((await runAutomation(env)).outcome).toBeNull();
    await ago(rule.id, 4 * 3_600_000 + 1000);
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect((await runAutomation(env)).outcome).toBeNull();
  });

  it('a failed story does not make the next one wait', async () => {
    const u = await setup();
    const rule = await makeRule(u, { dailyCap: 2, include: 'quolls' });
    await ingestItems(u.sourceId, [story('Quolls 1'), story('Quolls 2')]);
    stubNet({ aiStatus: 401 });
    expect((await runAutomation(env)).outcome).toBe('failed');
    stubNet();
    expect((await runAutomation(env)).outcome).toBe('awaiting');
    expect((await runs(rule.id)).map((r) => r.status).sort()).toEqual(['awaiting', 'failed']);
  });

  it('the bot menu says why it is quiet', async () => {
    const u = await setup();
    const chat = await linkTelegram(u.cookie, 7_100_000 + Math.floor(Math.random() * 1e6));
    const rule = await makeRule(u, { dailyCap: 6, include: 'potoroos', mode: 'auto' });
    await ingestItems(u.sourceId, [story('Potoroos 1')]);
    const net = stubNet();
    const menu = async () => {
      await webhook({ message: { chat: { id: chat, type: 'private' }, from: { username: 'me' }, text: 'hi' } });
      return botCalls(net, 'sendMessage').at(-1)!.body.text as string;
    };
    expect(await menu()).not.toMatch(/Next post|is off/);
    expect((await runAutomation(env)).outcome).toBe('queued');
    expect(await menu()).toMatch(/Next post around \d\d:\d\d\./);
    await post(u.cookie, `/api/automations/${rule.id}/enabled`, { enabled: false });
    expect(await menu()).toContain('Your automation is off');
  });
});

describe('automation images make room', () => {
  it('drops the oldest used image when full, never one still needed', async () => {
    const u = await setup();
    const ws = (await env.DB.prepare('SELECT workspace_id AS id FROM workspace_source WHERE id = ?').bind(u.wsSource).first<{ id: string }>())!.id;
    const tag = crypto.randomUUID().slice(0, 8);
    for (let i = 0; i < 15; i++) {
      await env.DB.prepare("INSERT INTO media (id, workspace_id, kind, url, alt, auto, created_at) VALUES (?, ?, 'stock', 'https://p.example/a.png', '', 1, ?)").bind(`md_${tag}_${String(i).padStart(2, '0')}`, ws, Date.now() - 1_000_000 + i).run();
    }
    const d: any = await (await post(u.cookie, '/api/drafts', {})).json();
    await env.DB.prepare("INSERT INTO post (id, workspace_id, draft_id, channel_id, platform, text, media_json, scheduled_at, next_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'telegram', 'x', ?, ?, ?, 'queued', 0, 0)")
      .bind(`po_${tag}`, ws, d.id, u.channel.id, JSON.stringify([`md_${tag}_00`]), Date.now() + 1e7, Date.now() + 1e7).run();
    const { roomForAutoImage } = await import('../src/routes/media');
    expect(await roomForAutoImage(env, ws)).toBeNull();
    const left = (await env.DB.prepare('SELECT id FROM media WHERE workspace_id = ? ORDER BY id').bind(ws).all<{ id: string }>()).results.map((r) => r.id.slice(-2));
    expect(left).toHaveLength(14);
    expect(left).toContain('00');
    expect(left).not.toContain('01');
  });
});
