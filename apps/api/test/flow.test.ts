import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import app from '../src/index';
import { call, connectSource, ingestItems, ORIGIN, signUp, sourceIdOf } from './helpers';
import { runAutomation } from '../src/data/automation';
import { runScheduled } from '../src/routes/publish';

afterEach(() => vi.unstubAllGlobals());
// The cron is global and the test database is shared: start each test with nothing live from earlier ones.
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE rule SET enabled = 0'),
    env.DB.prepare("UPDATE automation_run SET status = 'skipped' WHERE status IN ('pending', 'drafting')"),
    env.DB.prepare("UPDATE post SET status = 'canceled' WHERE status IN ('queued', 'sending')"),
  ]);
});

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const post = (cookie: string, path: string, body: unknown = {}) => call(path, { method: 'POST', cookie, body: JSON.stringify(body) });
const get = async (cookie: string, path: string): Promise<any> => (await call(path, { cookie })).json();
const KEY = ['gsk', 'TESTKEY0123456789'].join('_');
const SLOPPY = 'In today’s fast-paced world, let’s delve into this game-changer that will revolutionize everything! 🚀🚀';

/** AI answers in order (the last one repeats); every Telegram call is recorded. */
function stub(ai: string[], opts: { editFails?: boolean } = {}) {
  const calls: { method: string; body: any }[] = [];
  let ais = 0;
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => {
    const url = String(u);
    if (url.includes('api.groq.com')) return json({ choices: [{ message: { content: ai[Math.min(ais++, ai.length - 1)] } }] });
    if (url.includes('api.telegram.org')) {
      const method = url.split('/').pop()!;
      calls.push({ method, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
      if (opts.editFails && method.startsWith('edit')) return json({ ok: false, description: 'message can’t be edited' }, 400);
      return json({ ok: true, result: { message_id: 900 + calls.length } });
    }
    return json({}, 404);
  }));
  return { calls, of: (m: string) => calls.filter((c) => c.method === m), ai: () => ais };
}

let chatSeq = 70_000;
/** A user with a source, their Telegram inbox and one rule that wants the word "robots". */
async function setup(over: Record<string, unknown> = {}) {
  const u = await signUp();
  const chat = ++chatSeq;
  stub(['x']);
  const k: any = await (await post(u.cookie, '/api/keys', { provider: 'groq', apiKey: KEY })).json();
  await call('/api/model-settings/draft', { method: 'PUT', cookie: u.cookie, body: JSON.stringify({ chain: [{ keyId: k.id, model: 'llama-test' }] }) });
  const link: any = await (await post(u.cookie, '/api/telegram/link')).json();
  await webhook({ message: { chat: { id: chat, type: 'private' }, from: { username: 'me' }, text: `/start ${link.code}` } });
  await webhook({ callback_query: { id: 'q', data: `link:${link.code}`, from: { id: chat, username: 'me' }, message: { message_id: 5, chat: { id: chat, type: 'private' } } } });
  const channel = (await get(u.cookie, '/api/channels')).channels[0];
  const src: any = await (await connectSource(u.cookie, { catalogId: 'verge' })).json();
  const sourceId = await sourceIdOf(src.id);
  const rule: any = await (await post(u.cookie, '/api/automations', {
    name: 'Robots', include: 'robots', channelIds: [channel.id], sourceIds: [src.id], promptId: 'news-summary', mode: 'approve', tz: 'UTC', ...over,
  })).json();
  await env.DB.prepare('UPDATE rule SET last_scan_at = ? WHERE id = ?').bind(Date.now() - 300_000, rule.id).run();
  vi.unstubAllGlobals();
  return { ...u, chat, rule, sourceId };
}
type U = Awaited<ReturnType<typeof setup>>;
const webhook = (update: unknown) => app.request(`${ORIGIN}/api/telegram/webhook`, {
  method: 'POST', body: JSON.stringify(update), headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': env.TG_WEBHOOK_SECRET! },
}, env);
const tap = (u: U, data: string, message: Record<string, unknown> = { text: 'Old text' }, chat = u.chat) =>
  webhook({ callback_query: { id: 'cq', data, message: { message_id: 5, chat: { id: chat }, ...message } } });
const story = (title: string, summary = 'A short summary.') => ({ title, summary, url: `https://v.example/${crypto.randomUUID()}` });
const flow = (u: U) => get(u.cookie, `/api/automations/${u.rule.id}/flow`);
const tagged = (list: any[], tag: string) => list.filter((s) => s.title.includes(tag));
const newTag = () => crypto.randomUUID().slice(0, 8);
const noLimits = () => env.DB.prepare('DELETE FROM rate_limit').run();

describe('My flow, live', () => {
  it('shows what matched, what was passed over and why, and what each run is doing', async () => {
    const u = await setup({ exclude: 'sponsored' });
    const tag = newTag();
    await ingestItems(u.sourceId, [story(`Robots build ${tag}`), story(`Cats nap ${tag}`), story(`Sponsored robots ${tag}`)]);
    let f = await flow(u);
    expect(tagged(f.matched, tag)).toMatchObject([{ title: `Robots build ${tag}`, note: 'Picked up within 5 minutes', taken: false }]);
    expect(tagged(f.missed, tag).map((s) => s.note).sort()).toEqual(['Has your skip word “sponsored”', 'None of your match words']);

    stub(['Short clear update.']);
    await runAutomation(env);
    f = await flow(u);
    expect(tagged(f.matched, tag)[0]).toMatchObject({ taken: true });
    expect(f.runs[0]).toMatchObject({ title: `Robots build ${tag}`, status: 'awaiting', hasImage: false, posts: [] });
    expect(f.draftedToday).toBe(1);

    await post(u.cookie, `/api/automations/runs/${f.runs[0].id}/approve`);
    expect((await flow(u)).runs[0].posts).toMatchObject([{ status: 'queued', channel: 'Telegram inbox' }]);
    await runScheduled(env);
    expect((await flow(u)).runs[0].posts).toMatchObject([{ status: 'sent' }]);
  });

  it('is private to its workspace', async () => {
    const a = await setup();
    const b = await setup();
    expect((await call(`/api/automations/${a.rule.id}/flow`, { cookie: b.cookie })).status).toBe(404);
    expect((await post(b.cookie, `/api/automations/${a.rule.id}/stories/it_x`)).status).toBe(404);
  });

  it('writes a story the rule passed over, once, and within the daily limit', async () => {
    const u = await setup({ dailyCap: 1 });
    const tag = newTag();
    await ingestItems(u.sourceId, [story(`Cats nap ${tag}`), story(`Dogs nap ${tag}`)]);
    const [one, two] = tagged((await flow(u)).missed, tag);
    const pick = async (id: string): Promise<any> => (await post(u.cookie, `/api/automations/${u.rule.id}/stories/${id}`)).json();
    expect((await pick(one.id)).text).toMatch(/within 5 minutes/);
    expect((await pick(two.id)).error).toMatch(/Daily limit of 1/);
    stub(['Cats nap a lot.']);
    expect(await runAutomation(env)).toMatchObject({ outcome: 'awaiting' });
    expect((await flow(u)).runs[0]).toMatchObject({ title: one.title, status: 'awaiting' });
    expect((await pick(one.id)).error).toMatch(/already has a draft/);
    expect((await pick('it_nope')).error).toMatch(/not found/);
  });

  it('refuses a story while the rule is off, or one that is already waiting', async () => {
    const u = await setup({ dailyCap: 5 });
    const tag = newTag();
    await ingestItems(u.sourceId, [story(`Cats nap ${tag}`)]);
    const s = tagged((await flow(u)).missed, tag)[0];
    const pick = async (): Promise<any> => (await post(u.cookie, `/api/automations/${u.rule.id}/stories/${s.id}`)).json();
    await pick();
    expect((await pick()).error).toMatch(/Already in your flow/);
    await post(u.cookie, `/api/automations/${u.rule.id}/enabled`, { enabled: false });
    expect((await pick()).error).toMatch(/is off/);
  });
});

/** Drafts one story and, with send, posts it to the user's inbox. */
async function drafted(u: U, text: string, send = false) {
  await ingestItems(u.sourceId, [story(`Robots ${crypto.randomUUID()}`)]);
  const net = stub([text]);
  await runAutomation(env);
  const run = (await flow(u)).runs[0];
  if (send) {
    await post(u.cookie, `/api/automations/runs/${run.id}/approve`);
    await runScheduled(env);
  }
  return { run, net, p: send ? (await flow(u)).runs[0].posts[0] : null };
}
const buttons = (c: any): any[] => c.body.reply_markup.inline_keyboard.flat();
const labels = (c: any) => buttons(c).map((b) => b.text);
const textOf = async (id: string) => (await env.DB.prepare('SELECT text FROM post WHERE id = ?').bind(id).first<{ text: string }>())!.text;

describe('Telegram buttons', () => {
  it('puts Copy, Regenerate and Unslop on a waiting draft', async () => {
    const u = await setup({ unslop: false });
    const { net } = await drafted(u, 'Short clear update.');
    const msg = net.of('sendMessage').at(-1)!;
    expect(labels(msg)).toEqual(expect.arrayContaining(['Approve', 'Copy', 'Regenerate', 'Unslop', 'Skip']));
    expect(buttons(msg).find((b) => b.text === 'Copy').copy_text.text).toBe('Short clear update.');
  });

  it('sends long text back as a block that copies on tap', async () => {
    const u = await setup({ unslop: false });
    const long = 'A plain sentence about robots. '.repeat(12).trim();
    const { run } = await drafted(u, long);
    const net = stub(['x']);
    await tap(u, `cp:${run.id}`);
    expect(net.of('sendMessage')[0]!.body).toMatchObject({ text: long, entities: [{ type: 'pre', offset: 0, length: long.length }] });
  });

  it('unslops a waiting draft and asks again; a clean one stays as it is', async () => {
    const u = await setup({ unslop: false });
    const { run } = await drafted(u, SLOPPY);
    let net = stub(['Robots now build bridges.']);
    await tap(u, `un:${run.id}`);
    expect(net.of('sendMessage').at(-1)!.body.text).toContain('Robots now build bridges.');
    expect((await flow(u)).runs[0]).toMatchObject({ status: 'awaiting', slop: 0 });
    await noLimits();
    net = stub(['never used']);
    await tap(u, `un:${run.id}`);
    expect(net.ai()).toBe(0);
    expect(net.of('sendMessage').at(-1)!.body.text).toMatch(/already reads clean/);
    expect((await flow(u)).runs[0].status).toBe('awaiting');
  });

  it('the Unslop button also rewords a clean draft that copies the story', async () => {
    const u = await setup({ unslop: false });
    const { run } = await drafted(u, 'placeholder');
    const copy = 'Robots finish the second bridge today.';
    await env.DB.prepare('UPDATE draft SET source_title = ?, variants_json = json_object(json_extract(platforms_json, \'$[0]\'), ?) WHERE id = ?').bind(copy, copy, run.draftId).run();
    const net = stub(['A second crossing is done, built by machines.']);
    await tap(u, `un:${run.id}`);
    expect(net.ai()).toBe(1);
    expect(net.of('sendMessage').at(-1)!.body.text).toContain('A second crossing is done');
  });

  it('puts the buttons under posts in the inbox, and regenerates in place', async () => {
    const u = await setup({ unslop: false });
    const { net, p } = await drafted(u, 'First version.', true);
    expect(labels(net.of('sendMessage').at(-1)!)).toEqual(expect.arrayContaining(['Copy', 'Regenerate', 'Unslop']));
    const again = stub(['Robots build bridges.']);
    await tap(u, `pr:${p.id}`);
    expect(again.of('editMessageText')[0]!.body).toMatchObject({ message_id: 5, text: 'Robots build bridges.' });
    expect(labels(again.of('editMessageText')[0]!)).toContain('Regenerate');
    expect(await textOf(p.id)).toBe('Robots build bridges.');
    // A double tap costs no second round.
    const spent = again.ai();
    await tap(u, `pr:${p.id}`);
    expect(again.ai()).toBe(spent);
  });

  it('keeps the picture: edits the caption, or sends a new message when that fails', async () => {
    const u = await setup({ unslop: false });
    const { p } = await drafted(u, SLOPPY, true);
    let net = stub(['Robots build bridges.']);
    await tap(u, `pu:${p.id}`, { photo: [{}], caption: 'Old' });
    expect(net.of('editMessageCaption')[0]!.body.caption).toBe('Robots build bridges.');
    await noLimits();
    net = stub(['Bridges built by robots.'], { editFails: true });
    await tap(u, `pr:${p.id}`, { photo: [{}], caption: 'Old' });
    expect(net.of('sendMessage').at(-1)!.body.text).toBe('Bridges built by robots.');
  });

  it('ignores taps from another chat', async () => {
    const u = await setup({ unslop: false });
    const { p } = await drafted(u, 'First version.', true);
    const net = stub(['Hacked.']);
    for (const a of ['pr', 'pu', 'pc']) await tap(u, `${a}:${p.id}`, { text: 'x' }, 1);
    expect(net.ai()).toBe(0);
    expect(net.of('sendMessage')).toHaveLength(0);
    expect(await textOf(p.id)).toBe('First version.');
  });
});
