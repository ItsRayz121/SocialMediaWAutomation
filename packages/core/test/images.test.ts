import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  STOCK_PROVIDERS, buildStockRequest, parseStock, stockHostAllowed,
  sniffImage, generateImage, buildImagePrompt, ProviderError, type ProviderConfig,
} from '../src/index';

afterEach(() => vi.unstubAllGlobals());

describe('stock providers', () => {
  it('marks which need an app key', () => {
    expect(STOCK_PROVIDERS.openverse.needsKey).toBe(false);
    expect(STOCK_PROVIDERS.wikimedia.needsKey).toBe(false);
    expect(STOCK_PROVIDERS.pexels.needsKey).toBe(true);
  });
  it('builds requests with the key in the right place', () => {
    expect(buildStockRequest('openverse', 'red fox', undefined).url).toContain('q=red+fox');
    const p = buildStockRequest('pexels', 'fox', 'PK');
    expect(p.headers.authorization).toBe('PK');
    expect(buildStockRequest('unsplash', 'fox', 'UK').headers.authorization).toBe('Client-ID UK');
    expect(buildStockRequest('pixabay', 'fox', 'XK').url).toContain('key=XK');
    expect(buildStockRequest('wikimedia', 'fox', undefined).url).toContain('commons.wikimedia.org');
  });
  it('normalises results with licence and attribution', () => {
    const ov = parseStock('openverse', { results: [{ id: 'a', title: 'Fox', url: 'https://live.staticflickr.com/1/a.jpg', thumbnail: 'https://api.openverse.org/v1/images/a/thumb/', creator: 'Jo', creator_url: 'https://flickr.com/jo', license: 'by', license_version: '2.0', license_url: 'https://creativecommons.org/licenses/by/2.0/', foreign_landing_url: 'https://flickr.com/p/a', width: 800, height: 600 }] })[0]!;
    expect(ov).toMatchObject({ provider: 'openverse', id: 'a', creator: 'Jo', license: 'CC BY 2.0', attributionRequired: true });
    const px = parseStock('pexels', { photos: [{ id: 1, width: 10, height: 10, url: 'https://www.pexels.com/photo/1', photographer: 'Pat', photographer_url: 'https://www.pexels.com/@pat', alt: 'a fox', src: { medium: 'https://images.pexels.com/m.jpg', large2x: 'https://images.pexels.com/l.jpg' } }] })[0]!;
    expect(px).toMatchObject({ license: 'Pexels License', attributionRequired: false, full: 'https://images.pexels.com/l.jpg', title: 'a fox' });
    const wm = parseStock('wikimedia', { query: { pages: { '9': { title: 'File:Fox.jpg', imageinfo: [{ url: 'https://upload.wikimedia.org/f.jpg', thumburl: 'https://upload.wikimedia.org/t.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Fox.jpg', width: 5, height: 5, extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' }, Artist: { value: '<a href="x">Ann <b>Lee</b></a>' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' } } }] } } } })[0]!;
    expect(wm).toMatchObject({ title: 'Fox', creator: 'Ann Lee', license: 'CC BY-SA 4.0', attributionRequired: true });
    const us = parseStock('unsplash', { results: [{ id: 'u', alt_description: 'fox', width: 1, height: 1, urls: { small: 'https://images.unsplash.com/s', regular: 'https://images.unsplash.com/r' }, user: { name: 'Uma', links: { html: 'https://unsplash.com/@uma' } }, links: { html: 'https://unsplash.com/photos/u', download_location: 'https://api.unsplash.com/photos/u/download' } }] })[0]!;
    expect(us).toMatchObject({ creator: 'Uma', license: 'Unsplash License', downloadLocation: 'https://api.unsplash.com/photos/u/download' });
    expect(parseStock('pixabay', { hits: [{ id: 3, pageURL: 'https://pixabay.com/p/3', previewURL: 'https://cdn.pixabay.com/p.jpg', webformatURL: 'https://pixabay.com/get/w.jpg', largeImageURL: 'https://pixabay.com/get/l.jpg', user: 'Pix', tags: 'fox, animal' }] })[0]).toMatchObject({ creator: 'Pix', license: 'Pixabay Content License' });
    expect(parseStock('pexels', { nope: 1 })).toEqual([]);
  });
  it('only accepts image hosts that belong to the provider', () => {
    expect(stockHostAllowed('pexels', 'https://images.pexels.com/a.jpg')).toBe(true);
    expect(stockHostAllowed('pexels', 'https://evil.example/a.jpg')).toBe(false);
    expect(stockHostAllowed('wikimedia', 'https://upload.wikimedia.org/x.jpg')).toBe(true);
    expect(stockHostAllowed('openverse', 'http://10.0.0.1/a.jpg')).toBe(false);
  });
});

describe('sniffImage', () => {
  it('detects png, jpeg, webp, gif and refuses svg or html', () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(new TextEncoder().encode('GIF89a'))).toBe('image/gif');
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImage(new TextEncoder().encode('<html>'))).toBeNull();
  });
});

describe('generateImage', () => {
  const png64 = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a));
  const cfg = (provider: ProviderConfig['provider'], extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ provider, apiKey: 'sk-image-test-key-123', ...extra });

  it('calls OpenAI-style images endpoints and decodes base64', async () => {
    const calls: { url: string; body: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      calls.push({ url: u, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ data: [{ b64_json: png64 }] }), { status: 200 });
    }));
    const out = await generateImage(cfg('openai'), { model: 'gpt-image-1', prompt: 'a fox', aspect: 'landscape' });
    expect(out.mime).toBe('image/png');
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/images/generations');
    expect(calls[0]!.body).toMatchObject({ model: 'gpt-image-1', prompt: 'a fox', size: '1536x1024' });
    await generateImage(cfg('together'), { model: 'black-forest-labs/FLUX.1-schnell-Free', prompt: 'a fox', aspect: 'portrait' });
    expect(calls[1]!.body).toMatchObject({ response_format: 'b64_json', width: 768, height: 1024 });
  });

  it('calls Cloudflare Workers AI run endpoint', async () => {
    let url = '';
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { url = u; return new Response(JSON.stringify({ result: { image: png64 } }), { status: 200 }); }));
    const out = await generateImage(cfg('cloudflare', { accountId: 'abc123def456' }), { model: '@cf/black-forest-labs/flux-1-schnell', prompt: 'a fox', aspect: 'square' });
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/abc123def456/ai/run/@cf/black-forest-labs/flux-1-schnell');
    expect(out.bytes.length).toBe(8);
  });

  it('calls Gemini Imagen predict', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ predictions: [{ bytesBase64Encoded: png64, mimeType: 'image/png' }] }), { status: 200 })));
    const out = await generateImage(cfg('gemini'), { model: 'imagen-4.0-generate-001', prompt: 'a fox', aspect: 'landscape' });
    expect(out.mime).toBe('image/png');
  });

  it('refuses providers without image support and redacts errors', async () => {
    await expect(generateImage(cfg('groq'), { model: 'x', prompt: 'p', aspect: 'square' })).rejects.toThrow(/images/i);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'bad key sk-image-test-key-123' } }), { status: 401 })));
    const err = await generateImage(cfg('openai'), { model: 'm', prompt: 'p', aspect: 'square' }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).not.toContain('sk-image-test-key-123');
  });
});

describe('buildImagePrompt', () => {
  it('fills the subject and appends the negative prompt', () => {
    const p = buildImagePrompt({ id: 'photo', name: 'Photo', prompt: 'Editorial photo of {subject}.', negative: 'no text, no watermark' }, 'a red <b>fox</b>');
    expect(p).toContain('Editorial photo of a red fox.');
    expect(p).toMatch(/Avoid: no text, no watermark/);
  });
});
