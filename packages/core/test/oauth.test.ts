import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import {
  authorizeUrl, exchangeCode, refreshTokens, needsRefresh, hardExpiry, listAccounts, parseSubreddit, linkedInText,
  publishTo, checkChannel, validateChannel, validateOAuthApp, signMediaPath, verifyMediaPath, pollTiming, PublishError,
  CHANNEL_KINDS, OAUTH_PROVIDERS, type PublishPost, type TokenSet,
} from '../src/index';

afterEach(() => vi.unstubAllGlobals());
beforeAll(() => { pollTiming.ms = 0; });

const APP = { clientId: 'client-123', clientSecret: 'shh-client-secret-value' };
const TOKEN = 'AQXtoken0123456789abcdef';
const tokens = (over: Partial<TokenSet> = {}) => JSON.stringify({ access: TOKEN, ...over });
const post = (over: Partial<PublishPost> = {}): PublishPost => ({ id: 'po_1', text: 'Big news today\nMore detail here https://example.com/a', images: [], ...over });
const JPG = { url: 'https://app.example/m/me_1/9999999999/sig.jpg', mime: 'image/jpeg', alt: 'A robot' };

type Call = { url: string; init: RequestInit };
function stub(responder: (url: string, init: RequestInit, i: number) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit = {}) => { calls.push({ url: String(u), init }); return responder(String(u), init, calls.length - 1); }));
  return calls;
}
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const formOf = (c: Call) => new URLSearchParams(String(c.init.body));
const hdr = (c: Call, name: string) => new Headers(c.init.headers).get(name);

describe('authorize URL', () => {
  it('uses each platform\'s client param and scope separator', () => {
    const li = new URL(authorizeUrl('linkedin', { clientId: 'abc', redirectUri: 'https://app.example/cb', state: 's1' }));
    expect(li.origin + li.pathname).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(li.searchParams.get('scope')).toBe('openid profile w_member_social');
    expect(li.searchParams.get('state')).toBe('s1');
    const tt = new URL(authorizeUrl('tiktok', { clientId: 'key1', redirectUri: 'https://app.example/cb', state: 's' }));
    expect(tt.searchParams.get('client_key')).toBe('key1');
    expect(tt.searchParams.get('client_id')).toBeNull();
    expect(tt.searchParams.get('scope')).toBe('user.info.basic,video.publish');
    const rd = new URL(authorizeUrl('reddit', { clientId: 'r', redirectUri: 'https://app.example/cb', state: 's' }));
    expect(rd.searchParams.get('duration')).toBe('permanent');
  });

  it('checks app credentials', () => {
    expect(validateOAuthApp({ clientId: 'ab', clientSecret: 'x' }).ok).toBe(false);
    expect(validateOAuthApp({ clientId: ' 86abc ', clientSecret: 'secret-1234' })).toEqual({ ok: true, app: { clientId: '86abc', clientSecret: 'secret-1234' } });
  });
});

describe('token exchange and refresh', () => {
  it('Facebook swaps the short token for a long-lived one', async () => {
    const calls = stub((u, _i, n) => json(n === 0 ? { access_token: 'SHORTtoken12345678' } : { access_token: 'LONGtoken123456789', expires_in: 5_184_000 }));
    const t = await exchangeCode('facebook', APP, 'code-1', 'https://app.example/cb');
    expect(t.access).toBe('LONGtoken123456789');
    expect(new URL(calls[1]!.url).searchParams.get('grant_type')).toBe('fb_exchange_token');
    expect(new URL(calls[1]!.url).searchParams.get('fb_exchange_token')).toBe('SHORTtoken12345678');
  });

  it('Pinterest uses Basic auth and asks for a continuous refresh token', async () => {
    const calls = stub(() => json({ access_token: 'pina_1234567890', refresh_token: 'pinr_1234567890', expires_in: 2_592_000, refresh_token_expires_in: 5_184_000 })); // gitleaks:allow (fake test fixture)
    const t = await exchangeCode('pinterest', APP, 'c', 'https://app.example/cb');
    expect(hdr(calls[0]!, 'authorization')).toBe(`Basic ${btoa('client-123:shh-client-secret-value')}`);
    expect(formOf(calls[0]!).get('continuous_refresh')).toBe('true');
    expect(t.refresh).toBe('pinr_1234567890');
    expect(hardExpiry('pinterest', t)).toBe(t.refreshExpiresAt);
  });

  it('TikTok sends client_key and keeps the refresh token', async () => {
    const calls = stub(() => json({ access_token: 'act.1234567890', refresh_token: 'rft.1234567890', expires_in: 86400, refresh_expires_in: 15_552_000 })); // gitleaks:allow (fake test fixture)
    await exchangeCode('tiktok', APP, 'c', 'https://app.example/cb');
    expect(formOf(calls[0]!).get('client_key')).toBe('client-123');
    const fresh = await refreshTokens('tiktok', APP, { access: 'old-access-token', refresh: 'rft.1234567890' });
    expect(formOf(calls[1]!).get('grant_type')).toBe('refresh_token');
    expect(fresh.refresh).toBe('rft.1234567890');
  });

  it('Reddit refresh keeps the old refresh token when none comes back', async () => {
    const calls = stub(() => json({ access_token: 'new-access-abcdef', expires_in: 3600 }));
    const t = await refreshTokens('reddit', APP, { access: 'old-access-abcdef', refresh: 'keep-refresh-token' });
    expect(t).toMatchObject({ access: 'new-access-abcdef', refresh: 'keep-refresh-token' });
    expect(hdr(calls[0]!, 'user-agent')).toBe('web:client-123:1.0');
  });

  it('knows when to refresh', () => {
    const now = 1_000_000_000_000;
    expect(needsRefresh('reddit', { access: 'a', refresh: 'r', expiresAt: now + 60_000 }, now)).toBe(true);
    expect(needsRefresh('reddit', { access: 'a', refresh: 'r', expiresAt: now + 3_600_000 }, now)).toBe(false);
    expect(needsRefresh('instagram', { access: 'a', expiresAt: now + 5 * 86_400_000 }, now)).toBe(true);
    expect(needsRefresh('linkedin', { access: 'a', expiresAt: now + 1000 }, now)).toBe(false);
    expect(hardExpiry('reddit', { access: 'a', refresh: 'r', expiresAt: now })).toBeUndefined();
  });

  it('LinkedIn can\'t refresh', async () => {
    await expect(refreshTokens('linkedin', APP, { access: 'a' })).rejects.toThrow(/connect again/);
  });

  it('keeps secrets out of errors', async () => {
    stub(() => json({ error: { message: `bad secret ${APP.clientSecret}` } }, 400));
    const err = await exchangeCode('linkedin', APP, 'c', 'https://app.example/cb').catch((e) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect(err.message).not.toContain(APP.clientSecret);
  });
});

describe('accounts', () => {
  it('lists Facebook pages with their own tokens', async () => {
    stub(() => json({ data: [{ id: '111', name: 'My Page', access_token: 'PAGEtoken1234567' }, { id: '222', name: 'No token' }] }));
    expect(await listAccounts('facebook', APP, { access: TOKEN })).toEqual([{ id: '111', name: 'My Page', token: 'PAGEtoken1234567' }]);
  });

  it('lists Pinterest boards', async () => {
    stub(() => json({ items: [{ id: '55', name: 'Robots' }], bookmark: null }));
    expect(await listAccounts('pinterest', APP, { access: TOKEN })).toEqual([{ id: '55', name: 'Robots' }]);
  });

  it('parses subreddits', () => {
    expect(parseSubreddit('r/Technology')).toBe('Technology');
    expect(parseSubreddit('/r/ab_c')).toBe('ab_c');
    expect(parseSubreddit('bad name')).toBeNull();
    expect(parseSubreddit('a')).toBeNull();
  });
});

describe('gated connectors', () => {
  it('every sign-in kind is marked oauth and refuses pasted fields', () => {
    for (const p of Object.keys(OAUTH_PROVIDERS)) {
      expect(CHANNEL_KINDS[p as keyof typeof CHANNEL_KINDS].auth).toBe('oauth');
      expect(validateChannel(p as any, {}).ok).toBe(false);
    }
  });

  it('LinkedIn escapes markup, uploads the image to LinkedIn only and reads the id header', async () => {
    expect(linkedInText('Hi (all) @you #tag')).toBe('Hi \\(all\\) \\@you #tag');
    const calls = stub((u) => {
      if (u.includes('initializeUpload')) return json({ value: { uploadUrl: 'https://www.linkedin.com/dms-uploads/abc', image: 'urn:li:image:1' } });
      if (u.includes('dms-uploads')) return new Response(null, { status: 201 });
      return json({}, 201, { 'x-restli-id': 'urn:li:share:9' });
    });
    const r = await publishTo('linkedin', { accountId: 'abc123' }, tokens(), post({ images: [{ bytes: new Uint8Array([1, 2]), mime: 'image/png', alt: 'pic' }] }));
    expect(r).toEqual({ id: 'urn:li:share:9', url: 'https://www.linkedin.com/feed/update/urn:li:share:9/' });
    const body = JSON.parse(String(calls[2]!.init.body));
    expect(body.author).toBe('urn:li:person:abc123');
    expect(body.content.media.id).toBe('urn:li:image:1');
    expect(hdr(calls[2]!, 'linkedin-version')).toBe('202611');
  });

  it('LinkedIn refuses an upload address off LinkedIn', async () => {
    stub(() => json({ value: { uploadUrl: 'https://evil.example/up', image: 'urn:li:image:1' } }));
    await expect(publishTo('linkedin', { accountId: 'a' }, tokens(), post({ images: [{ bytes: new Uint8Array([1]), mime: 'image/png', alt: '' }] })))
      .rejects.toThrow(/unexpected upload/);
  });

  it('Facebook posts text to the page feed with the page token in the body', async () => {
    const calls = stub(() => json({ id: '111_222' }));
    const r = await publishTo('facebook', { accountId: '111' }, tokens(), post());
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v27.0/111/feed');
    expect(formOf(calls[0]!).get('access_token')).toBe(TOKEN);
    expect(formOf(calls[0]!).get('link')).toBe('https://example.com/a');
    expect(r.url).toBe('https://www.facebook.com/111_222');
  });

  it('Instagram needs a JPEG, waits for the container and publishes it', async () => {
    await expect(publishTo('instagram', { accountId: '9' }, tokens(), post())).rejects.toThrow(/JPEG/);
    const calls = stub((u, _i, n) => {
      if (u.endsWith('/9/media')) return json({ id: 'c1' });
      if (u.includes('/c1?')) return json({ status_code: n < 2 ? 'IN_PROGRESS' : 'FINISHED' });
      return json({ id: 'm1' });
    });
    const r = await publishTo('instagram', { accountId: '9' }, tokens(), post({ images: [JPG] }));
    expect(r.id).toBe('m1');
    expect(formOf(calls[0]!).get('image_url')).toBe(JPG.url);
    expect(calls.at(-1)!.url).toContain('/9/media_publish');
    expect(formOf(calls.at(-1)!).get('creation_id')).toBe('c1');
  });

  it('Threads posts text without waiting', async () => {
    const calls = stub((u) => json({ id: u.endsWith('/threads') ? 'c2' : 't2' }));
    expect((await publishTo('threads', { accountId: '7' }, tokens(), post())).id).toBe('t2');
    expect(formOf(calls[0]!).get('media_type')).toBe('TEXT');
    expect(calls).toHaveLength(2);
  });

  it('Reddit makes a self post from the first line and reports its errors', async () => {
    const calls = stub(() => json({ json: { errors: [], data: { name: 't3_x', url: 'https://reddit.com/r/t/x' } } }));
    const r = await publishTo('reddit', { accountId: 'me', subreddit: 'tech', clientId: 'cid' }, tokens(), post());
    const f = formOf(calls[0]!);
    expect([f.get('sr'), f.get('kind'), f.get('title'), f.get('text')]).toEqual(['tech', 'self', 'Big news today', 'More detail here https://example.com/a']);
    expect(r.url).toBe('https://reddit.com/r/t/x');
    stub(() => json({ json: { errors: [['SUBREDDIT_NOEXIST', 'that subreddit does not exist', 'sr']] } }));
    await expect(publishTo('reddit', { accountId: 'me', subreddit: 'nope' }, tokens(), post())).rejects.toThrow(/does not exist/);
  });

  it('Pinterest pins to the picked board', async () => {
    await expect(publishTo('pinterest', { accountId: '55' }, tokens(), post())).rejects.toThrow(/needs an image/);
    const calls = stub(() => json({ id: '777' }));
    const r = await publishTo('pinterest', { accountId: '55' }, tokens(), post({ images: [JPG] }));
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ board_id: '55', title: 'Big news today', link: 'https://example.com/a', media_source: { source_type: 'image_url', url: JPG.url } });
    expect(r.url).toBe('https://www.pinterest.com/pin/777/');
  });

  it('TikTok uses the privacy levels the creator allows', async () => {
    const calls = stub((u) => (u.includes('creator_info')
      ? json({ data: { privacy_level_options: ['SELF_ONLY'] }, error: { code: 'ok' } })
      : json({ data: { publish_id: 'p_1' }, error: { code: 'ok' } })));
    const r = await publishTo('tiktok', { accountId: 'me' }, tokens(), post({ images: [JPG] }));
    expect(r.id).toBe('p_1');
    const body = JSON.parse(String(calls[1]!.init.body));
    expect(body.post_info.privacy_level).toBe('SELF_ONLY');
    expect(body.source_info.photo_images).toEqual([JPG.url]);
  });

  it('WhatsApp checks fields and sends the text as a one-line template parameter', async () => {
    expect(validateChannel('whatsapp', { accessToken: 'x', phoneNumberId: '1', to: '1', template: 'T' }).ok).toBe(false);
    const v = validateChannel('whatsapp', { accessToken: 'EAAG'.padEnd(40, 'x'), phoneNumberId: '1234567', to: '+1 (555) 123-4567', template: 'daily_update' });
    expect(v).toMatchObject({ ok: true, config: { phoneNumberId: '1234567', to: '15551234567', template: 'daily_update', language: 'en_US' } });
    if (!v.ok) return;
    const calls = stub(() => json({ messages: [{ id: 'wamid.1' }] }));
    await publishTo('whatsapp', v.config, v.secret, post({ text: 'Line one\n\nLine two' }));
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.template.components[0].parameters[0].text).toBe('Line one Line two');
    expect(body.to).toBe('15551234567');
  });

  it('checks a Facebook page by its own id', async () => {
    const calls = stub(() => json({ name: 'My Page' }));
    expect(await checkChannel('facebook', { accountId: '111' }, tokens())).toEqual({ ok: true, name: 'My Page' });
    expect(calls[0]!.url).toContain('/111?');
  });
});

describe('signed media links', () => {
  const KEY = 'test-media-key-0123456789';
  it('round-trips and rejects tampering or expiry', async () => {
    const now = 1_800_000_000_000;
    const path = await signMediaPath(KEY, 'me_abc', 'image/jpeg', now + 3_600_000);
    const [, , id, exp, sig] = path.split('/');
    expect(path).toMatch(/^\/m\/me_abc\/\d+\/[\w-]+\.jpg$/);
    expect(await verifyMediaPath(KEY, id!, exp!, sig!, now)).toBe(true);
    expect(await verifyMediaPath(KEY, 'me_other', exp!, sig!, now)).toBe(false);
    expect(await verifyMediaPath(KEY, id!, String(Number(exp) + 1), sig!, now)).toBe(false);
    expect(await verifyMediaPath(KEY, id!, exp!, sig!, now + 2 * 3_600_000)).toBe(false);
    expect(await verifyMediaPath('other-key-0123456789', id!, exp!, sig!, now)).toBe(false);
  });
});
