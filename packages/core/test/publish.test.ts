import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  oauth1Header, percentEncode, publishTo, checkChannel, validateChannel, PublishError, shareLinks, linkFacets, CHANNEL_KINDS,
  type PublishPost,
} from '../src/index';

afterEach(() => vi.unstubAllGlobals());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const TG = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const post = (over: Partial<PublishPost> = {}): PublishPost => ({ id: 'po_1', text: 'Hello world https://example.com/a', images: [], ...over });

type Call = { url: string; init: RequestInit };
function stub(responder: (url: string, init: RequestInit, i: number) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => { calls.push({ url: String(u), init }); return responder(String(u), init, calls.length - 1); }));
  return calls;
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

describe('telegram picture by link', () => {
  const linked = post({ images: [{ url: 'https://cdn.example/a.png', alt: '' }] });
  it('sends the text alone when Telegram cannot load the picture', async () => {
    const calls = stub((u) => (u.endsWith('/sendPhoto') ? json({ ok: false, description: 'Bad Request: failed to get HTTP URL content' }, 400) : json({ ok: true, result: { message_id: 3 } })));
    expect(await publishTo('telegram', { chatId: '@news' }, TG, linked)).toMatchObject({ id: '3' });
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['sendPhoto', 'sendMessage']);
  });
  it('still fails when the bot is not allowed to post', async () => {
    stub(() => json({ ok: false, description: 'Forbidden: bot was kicked' }, 403));
    await expect(publishTo('telegram', { chatId: '@news' }, TG, linked)).rejects.toThrow(/kicked/);
  });
});

describe('oauth1', () => {
  it('matches the "Creating a signature" example in the X docs', async () => {
    const h = await oauth1Header({
      method: 'POST', url: 'https://api.twitter.com/1.1/statuses/update.json',
      params: { include_entities: 'true', status: 'Hello Ladies + Gentlemen, a signed OAuth request!' },
      consumerKey: 'xvz1evFS4wEEPTGEFPHBog', consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', // gitleaks:allow (public X docs sample / fake fixture)
      token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE', // gitleaks:allow (public X docs sample / fake fixture)
      nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', timestamp: 1318622958,
    });
    expect(h).toContain(`oauth_signature="${percentEncode('hCtSmYh+iHYCEqBWrE7C7hYmtUk=')}"`);
    expect(percentEncode("a b!*'()")).toBe('a%20b%21%2A%27%28%29');
  });
});

describe('validateChannel', () => {
  it('checks each kind and splits public config from the secret', () => {
    const ok = validateChannel('telegram', { chatId: '@mychannel', botToken: TG });
    expect(ok).toEqual({ ok: true, config: { chatId: '@mychannel' }, secret: TG });
    expect(validateChannel('telegram', { chatId: 'x', botToken: TG }).ok).toBe(false);
    expect(validateChannel('discord', { webhookUrl: 'https://evil.example/api/webhooks/1/abc' }).ok).toBe(false);
    expect(validateChannel('discord', { webhookUrl: 'https://discord.com/api/webhooks/123/abc_DEF-1' }).ok).toBe(true);
    expect(validateChannel('slack', { webhookUrl: 'https://hooks.slack.com/services/T0/B0/xyz' }).ok).toBe(true);
    expect(validateChannel('webhook', { url: 'http://127.0.0.1/hook' }).ok).toBe(false);
    expect(validateChannel('webhook', { url: 'https://hooks.example.com/in', signingSecret: 'abcdefghijklmnop' }).ok).toBe(true);
    expect(validateChannel('mastodon', { instance: 'https://mastodon.social', accessToken: 'tok_abcdefghijklmnopqrstuvwxyz' }).ok).toBe(true);
    expect(validateChannel('mastodon', { instance: 'https://10.0.0.1', accessToken: 'tok_abcdefghijklmnopqrstuvwxyz' }).ok).toBe(false);
    expect(validateChannel('bluesky', { handle: 'me.bsky.social', appPassword: 'abcd-efgh-ijkl-mnop' }).ok).toBe(true);
    const x = validateChannel('x', { consumerKey: 'ck12345678', consumerSecret: 'cs1234567890', accessToken: '1-at12345678', accessSecret: 'as1234567890' }); // gitleaks:allow (public X docs sample / fake fixture)
    expect(x.ok && JSON.parse(x.secret)).toMatchObject({ consumerKey: 'ck12345678' });
    expect(validateChannel('postiz', { apiKey: 'pz_key_123456789', integrationId: 'abc123', platform: 'linkedin' }).ok).toBe(true); // gitleaks:allow (public X docs sample / fake fixture)
    expect(validateChannel('postiz', { apiKey: 'pz_key_123456789', integrationId: 'abc123', platform: 'nope' }).ok).toBe(false); // gitleaks:allow (public X docs sample / fake fixture)
    expect(Object.keys(CHANNEL_KINDS)).toEqual(['telegram', 'discord', 'slack', 'bluesky', 'mastodon', 'x', 'webhook', 'postiz',
      'whatsapp', 'xoauth', 'linkedin', 'facebook', 'instagram', 'threads', 'reddit', 'pinterest', 'tiktok']);
  });
});

describe('publishTo', () => {
  it('telegram: text, photo by url, photo by upload, link to public channel posts', async () => {
    const calls = stub(() => json({ ok: true, result: { message_id: 42 } }));
    const r1 = await publishTo('telegram', { chatId: '@news' }, TG, post());
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${TG}/sendMessage`);
    expect(r1.url).toBe('https://t.me/news/42');
    await publishTo('telegram', { chatId: '-100123' }, TG, post({ images: [{ url: 'https://upload.wikimedia.org/a.jpg', alt: 'a' }] }));
    expect(calls[1]!.url).toContain('/sendPhoto');
    expect(JSON.parse(String(calls[1]!.init.body))).toMatchObject({ photo: 'https://upload.wikimedia.org/a.jpg', chat_id: '-100123' });
    await publishTo('telegram', { chatId: '-100123' }, TG, post({ images: [{ bytes: PNG, mime: 'image/png', alt: '' }] }));
    expect(calls[2]!.init.body).toBeInstanceOf(FormData);
  });

  it('telegram: long captions go as a separate message', async () => {
    const calls = stub(() => json({ ok: true, result: { message_id: 1 } }));
    await publishTo('telegram', { chatId: '-1' }, TG, post({ text: 'x'.repeat(1500), images: [{ url: 'https://upload.wikimedia.org/a.jpg', alt: '' }] }));
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['sendPhoto', 'sendMessage']);
  });

  it('marks 429 and 5xx retryable, 4xx permanent, and never leaks the token', async () => {
    stub(() => json({ ok: false, description: `Unauthorized bot${TG}` }, 401));
    const e1 = await publishTo('telegram', { chatId: '-1' }, TG, post()).catch((e) => e);
    expect(e1).toBeInstanceOf(PublishError);
    expect(e1.retryable).toBe(false);
    expect(e1.message).not.toContain(TG);
    stub(() => json({ ok: false }, 429));
    expect((await publishTo('telegram', { chatId: '-1' }, TG, post()).catch((e) => e)).retryable).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('socket hang up'); }));
    expect((await publishTo('telegram', { chatId: '-1' }, TG, post()).catch((e) => e)).retryable).toBe(true);
  });

  it('discord and slack webhooks', async () => {
    const calls = stub((u) => (u.includes('discord') ? json({ id: '99', channel_id: '7' }) : new Response('ok')));
    const d = await publishTo('discord', {}, 'https://discord.com/api/webhooks/1/abc', post({ images: [{ bytes: PNG, mime: 'image/png', alt: '' }] }));
    expect(calls[0]!.url).toBe('https://discord.com/api/webhooks/1/abc?wait=true');
    expect(calls[0]!.init.body).toBeInstanceOf(FormData);
    expect(d.id).toBe('99');
    await publishTo('slack', {}, 'https://hooks.slack.com/services/T/B/x', post());
    expect(JSON.parse(String(calls[1]!.init.body)).text).toContain('Hello world');
  });

  it('bluesky: session, blob upload, post with link facet and image embed', async () => {
    const calls = stub((u) => {
      if (u.endsWith('createSession')) return json({ accessJwt: 'jwt-1', did: 'did:plc:abc' });
      if (u.endsWith('uploadBlob')) return json({ blob: { $type: 'blob', ref: { $link: 'b1' }, mimeType: 'image/png', size: 9 } });
      return json({ uri: 'at://did:plc:abc/app.bsky.feed.post/3kxyz', cid: 'c' });
    });
    const r = await publishTo('bluesky', { handle: 'me.bsky.social' }, 'abcd-efgh-ijkl-mnop', post({ images: [{ bytes: PNG, mime: 'image/png', alt: 'chart' }] }));
    expect(r.url).toBe('https://bsky.app/profile/did:plc:abc/post/3kxyz');
    const rec = JSON.parse(String(calls[2]!.init.body)).record;
    expect(rec.facets[0].features[0]).toMatchObject({ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/a' });
    expect(rec.embed.images[0].alt).toBe('chart');
    expect((calls[2]!.init.headers as Record<string, string>).authorization).toBe('Bearer jwt-1');
  });

  it('mastodon: uploads media, posts with an idempotency key', async () => {
    const calls = stub((u) => (u.includes('/media') ? json({ id: 'm1' }) : json({ id: 's1', url: 'https://mastodon.social/@me/s1' })));
    const r = await publishTo('mastodon', { instance: 'https://mastodon.social' }, 'tok', post({ images: [{ bytes: PNG, mime: 'image/png', alt: 'a' }] }));
    expect(calls[0]!.url).toBe('https://mastodon.social/api/v2/media');
    expect(JSON.parse(String(calls[1]!.init.body))).toMatchObject({ media_ids: ['m1'] });
    expect((calls[1]!.init.headers as Record<string, string>)['idempotency-key']).toBe('po_1');
    expect(r.url).toBe('https://mastodon.social/@me/s1');
  });

  it('x: signed post to /2/tweets', async () => {
    const calls = stub(() => json({ data: { id: '1800' } }, 201));
    const secret = JSON.stringify({ consumerKey: 'ck', consumerSecret: 'cs', accessToken: '1-at', accessSecret: 'as' });
    const r = await publishTo('x', {}, secret, post());
    expect(calls[0]!.url).toBe('https://api.x.com/2/tweets');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toMatch(/^OAuth .*oauth_signature=/);
    expect(r.url).toBe('https://x.com/i/web/status/1800');
  });

  it('x: uploads images first and attaches their ids (both sign-in kinds)', async () => {
    const calls = stub((url) => (url.endsWith('/2/media/upload') ? json({ data: { id: 'm9' } }) : json({ data: { id: '1801' } }, 201)));
    const secret = JSON.stringify({ consumerKey: 'ck', consumerSecret: 'cs', accessToken: '1-at', accessSecret: 'as' });
    await publishTo('x', {}, secret, post({ images: [{ bytes: PNG, mime: 'image/png', alt: '' }] }));
    expect(calls[0]!.url).toBe('https://api.x.com/2/media/upload');
    const fd = calls[0]!.init.body as FormData;
    expect(fd.get('media_category')).toBe('tweet_image');
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ text: 'Hello world https://example.com/a', media: { media_ids: ['m9'] } });
    await publishTo('xoauth', { accountId: '42' }, JSON.stringify({ access: 'tok' }), post({ images: [{ bytes: PNG, mime: 'image/png', alt: '' }] }));
    expect((calls[2]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(calls[3]!.init.body)).media.media_ids).toEqual(['m9']);
  });

  it('x: a refused upload says how to fix it', async () => {
    stub((url) => (url.endsWith('/2/media/upload') ? json({ title: 'Forbidden' }, 403) : json({ data: { id: '1' } })));
    await expect(publishTo('xoauth', { accountId: '42' }, JSON.stringify({ access: 'tok' }), post({ images: [{ bytes: PNG, mime: 'image/png', alt: '' }] })))
      .rejects.toThrow(/Reconnect X/);
  });

  it('webhook: signed JSON, no redirects', async () => {
    const calls = stub(() => new Response(null, { status: 204 }));
    await publishTo('webhook', { url: 'https://hooks.example.com/in' }, 'abcdefghijklmnop', post({ images: [{ url: 'https://upload.wikimedia.org/a.jpg', alt: '' }, { bytes: PNG, mime: 'image/png', alt: '' }] }));
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h['x-quilark-signature']).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[0]!.init.redirect).toBe('manual');
    expect(JSON.parse(String(calls[0]!.init.body)).images).toHaveLength(1);
    stub(() => new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/' } }));
    expect((await publishTo('webhook', { url: 'https://hooks.example.com/in' }, 'abcdefghijklmnop', post()).catch((e) => e)).retryable).toBe(false);
  });

  it('postiz: uploads images then creates a now-post for the integration', async () => {
    const calls = stub((u) => (u.endsWith('/upload') ? json({ id: 'u1', path: 'https://uploads.postiz.com/u1.png' }) : json([{ postId: 'p1', integration: 'abc123' }])));
    await publishTo('postiz', { baseUrl: 'https://api.postiz.com/public/v1', integrationId: 'abc123', platform: 'linkedin' }, 'pz_key', post({ images: [{ bytes: PNG, mime: 'image/png', alt: '' }] }));
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('pz_key');
    const b = JSON.parse(String(calls[1]!.init.body));
    expect(b).toMatchObject({ type: 'now', posts: [{ integration: { id: 'abc123' }, value: [{ content: 'Hello world https://example.com/a', image: [{ id: 'u1', path: 'https://uploads.postiz.com/u1.png' }] }] }] });
  });
});

describe('checkChannel', () => {
  it('telegram calls getChat and reports the title', async () => {
    const calls = stub(() => json({ ok: true, result: { title: 'My News' } }));
    expect(await checkChannel('telegram', { chatId: '@news' }, TG)).toEqual({ ok: true, name: 'My News' });
    expect(calls[0]!.url).toContain('/getChat');
  });
});

describe('helpers', () => {
  it('link facets use UTF-8 byte offsets', () => {
    const f = linkFacets('héllo https://a.example/x done');
    expect(f[0]!.index).toEqual({ byteStart: 7, byteEnd: 26 });
  });
  it('share links encode text and skip platforms without a share page', () => {
    const l = shareLinks('Hi & bye', 'https://ex.com/a');
    expect(l.x).toBe('https://x.com/intent/post?text=Hi%20%26%20bye');
    expect(l.whatsapp).toContain('wa.me');
    expect(l.linkedin).toContain(encodeURIComponent('https://ex.com/a'));
    expect(shareLinks('t', undefined).linkedin).toBeUndefined();
  });
});
