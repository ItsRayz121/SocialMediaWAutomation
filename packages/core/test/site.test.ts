import { describe, expect, it } from 'vitest';
import { findSiteImages, isForwarder } from '../src/index';

describe('findSiteImages', () => {
  it('puts the share image first, then article pictures, then the icon', () => {
    const r = findSiteImages(`<title>T</title><link rel="apple-touch-icon" href="/icon.png">
      <meta content='http://cdn.example/hero.jpg?a=1&amp;b=2' property='og:image'><meta name="twitter:image" content="http://cdn.example/hero.jpg?a=1&amp;b=2">
      <img src="/nav.png"><article><img src="/tiny.png" width="40"><img data-src="/one.jpg" src="data:image/gif;base64,x" alt="One &amp; only"><img src="/pixel.gif"><img src="/v.svg"></article>
      <script>'<img src="/js.png">'</script>`, 'https://example.com/post');
    expect(r.title).toBe('T');
    expect(r.images).toEqual([
      { url: 'https://cdn.example/hero.jpg?a=1&b=2', kind: 'main', alt: 'T' },
      { url: 'https://example.com/one.jpg', kind: 'page', alt: 'One & only' },
      { url: 'https://example.com/icon.png', kind: 'logo', alt: 'Logo' },
    ]);
  });
  it('knows pages that only forward', () => {
    expect(isForwarder('https://news.google.com/rss/articles/x')).toBe(true);
    expect(isForwarder('https://blog.google/x')).toBe(false);
  });
});
