import { clip, safeHttpUrl, toPlainText } from '../sources/text';

export interface SiteImage {
  url: string;
  /** main: the picture the page names as its own. page: one inside it. logo: the site's icon. */
  kind: 'main' | 'page' | 'logo';
  alt: string;
}

const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[2] ?? m[3] ?? m[4]) : undefined;
};
const SVG = /\.svg(\?|$)/i; // networks refuse SVG
const JUNK = /sprite|pixel|spacer|blank\.|avatar|emoji|\/ads?\/|badge|tracking/i;

/** Pictures a page offers, best first: its share image, then pictures in the article, then the site's icon. */
export function findSiteImages(html: string, base: string, max = 12): { title: string; images: SiteImage[] } {
  const src = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const out: SiteImage[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined, kind: SiteImage['kind'], alt = '') => {
    if (!raw || /^\s*data:/i.test(raw)) return;
    // Our pages load https images only, and nearly every site serves both.
    const url = safeHttpUrl(raw, base)?.replace(/^http:/, 'https:');
    if (!url || url.length > 1500 || SVG.test(url) || (kind === 'page' && JUNK.test(url))) return;
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ url, kind, alt: clip(toPlainText(alt), 200) });
  };

  const metas: Record<string, string> = {};
  for (const m of src.matchAll(/<meta\b[^>]*>/gi)) {
    const k = (attr(m[0], 'property') ?? attr(m[0], 'name') ?? '').toLowerCase();
    const v = attr(m[0], 'content');
    if (k && v && !Object.hasOwn(metas, k)) metas[k] = v;
  }
  const title = clip(toPlainText(metas['og:title'] ?? src.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''), 200);
  for (const k of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']) add(metas[k], 'main', metas['og:image:alt'] ?? title);

  // Pictures in the article if the page marks one, else anywhere on the page. Small ones are icons.
  const body = src.match(/<(article|main)\b[\s\S]*?<\/\1\s*>/i)?.[0] ?? src;
  for (const m of body.matchAll(/<img\b[^>]*>/gi)) {
    if (out.length >= max - 1) break;
    const w = Number(attr(m[0], 'width'));
    const h = Number(attr(m[0], 'height'));
    if ((w && w < 200) || (h && h < 150)) continue;
    add(attr(m[0], 'data-src') ?? attr(m[0], 'src'), 'page', attr(m[0], 'alt') ?? '');
  }
  const icon = [...src.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /apple-touch-icon/i.test(attr(t, 'rel') ?? ''));
  if (icon) add(attr(icon, 'href'), 'logo', 'Logo');
  return { title, images: out.slice(0, max) };
}

/** "https://www.theverge.com/a" → "theverge.com" */
export const siteName = (url: string) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
};

/** Links that only forward to the real article: their share image is the forwarder's own logo. */
export const isForwarder = (url: string) => /^news\.google\.com$/.test(siteName(url));
