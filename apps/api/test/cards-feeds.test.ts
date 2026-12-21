import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:test';
import { cardHtml } from '@autopilot/core';
import { connectSource, signUp, sourceIdOf } from './helpers';
import { makeHeadlineCard } from '../src/routes/media';
import { fillFeedGap } from '../src/data/sources';

afterEach(() => vi.unstubAllGlobals());
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const wsOf = async (id: string) => (await env.DB.prepare('SELECT workspace_id AS w FROM workspace_source WHERE id = ?').bind(id).first<{ w: string }>())!.w;

describe('headline cards', () => {
  it('stores the picture as an automatic card, with scripts off and the headline escaped', async () => {
    const u = await signUp();
    const src: any = await (await connectSource(u.cookie, { catalogId: 'verge' })).json();
    let opts: any;
    const BROWSER = { quickAction: async (_: 'screenshot', o: Record<string, unknown>) => { opts = o; return new Response(PNG); } };
    const r: any = await makeHeadlineCard({ ...env, BROWSER }, await wsOf(src.id), 'A <img src=x> & "B"', 'https://www.blockworks.com/a');
    expect(r.row).toMatchObject({ kind: 'card', mime: 'image/png' });
    expect(opts.setJavaScriptEnabled).toBe(false);
    expect(opts.html).not.toContain('<img');
    expect(opts.html).toContain('blockworks.com');
  });
  it('says so, and never throws, when the browser fails or is missing', async () => {
    const bad = { quickAction: async () => { throw new Error('limit'); } };
    expect(await makeHeadlineCard({ ...env, BROWSER: bad }, 'ws_none', 'T', null)).toHaveProperty('error');
    expect(await makeHeadlineCard({ ...env, BROWSER: { quickAction: async () => new Response('no', { status: 429 }) } }, 'ws_none', 'T', null)).toHaveProperty('error');
    expect(await makeHeadlineCard({ ...env, BROWSER: undefined }, 'ws_none', 'T', null)).toHaveProperty('error');
  });
  it('escapes quotes too', () => expect(cardHtml({ title: `"'`, kicker: '' })).toContain('&#34;&#39;'));
});

describe('overdue feeds', () => {
  const feed = '<rss><channel><title>V</title><item><title>Gap story</title><link>https://v.example/gap</link></item></channel></rss>';
  async function overdue() {
    const u = await signUp();
    const src: any = await (await connectSource(u.cookie, { catalogId: 'verge' })).json();
    const id = await sourceIdOf(src.id);
    await env.DB.batch([
      env.DB.prepare('UPDATE source SET last_fetched_at = ?').bind(Date.now()),
      env.DB.prepare('UPDATE source SET last_fetched_at = 1, fail_count = 0 WHERE id = ?').bind(id),
    ]);
    return id;
  }
  const at = (id: string) => env.DB.prepare('SELECT last_fetched_at AS t, fail_count AS f FROM source WHERE id = ?').bind(id).first<{ t: number; f: number }>();
  it('reads one overdue source, then has nothing to do', async () => {
    const id = await overdue();
    const net = vi.fn(async () => new Response(feed));
    vi.stubGlobal('fetch', net);
    expect(await fillFeedGap(env)).toBe(1);
    expect((await at(id))!.t).toBeGreaterThan(1);
    expect(await fillFeedGap(env)).toBe(0);
    expect(net).toHaveBeenCalledTimes(1);
  });
  it('leaves a source that refuses us, or is too big, to the GitHub fetcher', async () => {
    const id = await overdue();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 403 })));
    expect(await fillFeedGap(env)).toBe(0);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(feed + ' '.repeat(400_000))));
    expect(await fillFeedGap(env)).toBe(0);
    expect(await at(id)).toEqual({ t: 1, f: 0 });
  });
});
