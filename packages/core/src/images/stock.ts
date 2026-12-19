import { assertPublicUrl } from '../net';
import { clip, safeHttpUrl, toPlainText } from '../sources/text';

export type StockProviderId = 'openverse' | 'wikimedia' | 'pexels' | 'pixabay' | 'unsplash';

export interface StockProviderInfo {
  id: StockProviderId;
  name: string;
  needsKey: boolean; // app-level key, set as a Worker secret
  hosts: string[]; // image hosts we will later fetch from
  terms: string;
}

export const STOCK_PROVIDERS: Record<StockProviderId, StockProviderInfo> = {
  openverse: { id: 'openverse', name: 'Openverse', needsKey: false, hosts: ['*'], terms: 'Openly licensed images. Check each licence; most need credit.' },
  wikimedia: { id: 'wikimedia', name: 'Wikimedia Commons', needsKey: false, hosts: ['upload.wikimedia.org'], terms: 'Free media. Most files need credit and the licence name.' },
  pexels: { id: 'pexels', name: 'Pexels', needsKey: true, hosts: ['images.pexels.com'], terms: 'Free to use. Credit is appreciated, not required.' },
  pixabay: { id: 'pixabay', name: 'Pixabay', needsKey: true, hosts: ['pixabay.com', 'cdn.pixabay.com'], terms: 'Free to use under the Pixabay Content License.' },
  unsplash: { id: 'unsplash', name: 'Unsplash', needsKey: true, hosts: ['images.unsplash.com'], terms: 'Free to use. Credit the photographer and Unsplash.' },
};

export interface StockImage {
  provider: StockProviderId;
  id: string;
  title: string;
  thumb: string;
  full: string;
  width?: number;
  height?: number;
  creator?: string;
  creatorUrl?: string;
  license: string;
  licenseUrl?: string;
  sourceUrl?: string;
  attributionRequired: boolean;
  downloadLocation?: string; // Unsplash: must be pinged when the photo is used
}

export function buildStockRequest(p: StockProviderId, q: string, key: string | undefined): { url: string; headers: Record<string, string> } {
  const query = encodeURIComponent(q.trim().slice(0, 100)).replace(/%20/g, '+');
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'ContentAutopilot/1.0 (image search)' };
  switch (p) {
    case 'openverse': return { url: `https://api.openverse.org/v1/images/?q=${query}&page_size=24&mature=false`, headers };
    case 'wikimedia': return {
      url: `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=24&gsrsearch=filetype%3Abitmap+${query}&prop=imageinfo&iiprop=url%7Csize%7Cextmetadata&iiurlwidth=400`,
      headers,
    };
    case 'pexels': return { url: `https://api.pexels.com/v1/search?query=${query}&per_page=24`, headers: { ...headers, authorization: key ?? '' } };
    case 'pixabay': return { url: `https://pixabay.com/api/?key=${encodeURIComponent(key ?? '')}&q=${query}&image_type=photo&safesearch=true&per_page=24`, headers };
    case 'unsplash': return { url: `https://api.unsplash.com/search/photos?query=${query}&per_page=24&content_filter=high`, headers: { ...headers, authorization: `Client-ID ${key ?? ''}`, 'accept-version': 'v1' } };
  }
}

const u = (v: unknown) => safeHttpUrl(typeof v === 'string' ? v : undefined);
const t = (v: unknown, max = 200) => (typeof v === 'string' ? clip(toPlainText(v), max) : '');
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

function ccName(code: string, version?: string) {
  const c = code.toLowerCase();
  if (c === 'cc0') return 'CC0';
  if (c === 'pdm') return 'Public domain';
  return `CC ${c.toUpperCase()}${version ? ` ${version}` : ''}`;
}

export function parseStock(p: StockProviderId, j: any): StockImage[] {
  if (!j || typeof j !== 'object') return [];
  let out: (StockImage | null)[] = [];
  switch (p) {
    case 'openverse':
      out = arr(j.results).map((r) => {
        const full = u(r.url); const thumb = u(r.thumbnail) ?? full;
        if (!full || !thumb) return null;
        const license = ccName(String(r.license ?? ''), r.license_version);
        return { provider: p, id: String(r.id), title: t(r.title) || 'Untitled', thumb, full, width: r.width, height: r.height, creator: t(r.creator, 120) || undefined, creatorUrl: u(r.creator_url), license, licenseUrl: u(r.license_url), sourceUrl: u(r.foreign_landing_url), attributionRequired: !['cc0', 'pdm'].includes(String(r.license).toLowerCase()) };
      });
      break;
    case 'wikimedia':
      out = Object.values(j.query?.pages ?? {}).map((pg: any) => {
        const ii = pg?.imageinfo?.[0];
        const full = u(ii?.url); const thumb = u(ii?.thumburl) ?? full;
        if (!full || !thumb) return null;
        const meta = ii.extmetadata ?? {};
        const license = t(meta.LicenseShortName?.value, 60) || 'See file page';
        return { provider: p, id: String(pg.pageid ?? pg.title), title: t(String(pg.title ?? '').replace(/^File:/, '').replace(/\.[a-z]{3,4}$/i, '')), thumb, full, width: ii.width, height: ii.height, creator: t(meta.Artist?.value, 120) || undefined, license, licenseUrl: u(meta.LicenseUrl?.value), sourceUrl: u(ii.descriptionurl), attributionRequired: !/public domain|cc0/i.test(license) };
      });
      break;
    case 'pexels':
      out = arr(j.photos).map((r) => {
        const full = u(r.src?.large2x ?? r.src?.large); const thumb = u(r.src?.medium) ?? full;
        if (!full || !thumb) return null;
        return { provider: p, id: String(r.id), title: t(r.alt) || 'Pexels photo', thumb, full, width: r.width, height: r.height, creator: t(r.photographer, 120) || undefined, creatorUrl: u(r.photographer_url), license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', sourceUrl: u(r.url), attributionRequired: false };
      });
      break;
    case 'pixabay':
      out = arr(j.hits).map((r) => {
        const full = u(r.largeImageURL ?? r.webformatURL); const thumb = u(r.webformatURL ?? r.previewURL) ?? full;
        if (!full || !thumb) return null;
        return { provider: p, id: String(r.id), title: t(r.tags) || 'Pixabay image', thumb, full, width: r.imageWidth, height: r.imageHeight, creator: t(r.user, 120) || undefined, license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', sourceUrl: u(r.pageURL), attributionRequired: false };
      });
      break;
    case 'unsplash':
      out = arr(j.results).map((r) => {
        const full = u(r.urls?.regular); const thumb = u(r.urls?.small) ?? full;
        if (!full || !thumb) return null;
        return { provider: p, id: String(r.id), title: t(r.alt_description ?? r.description) || 'Unsplash photo', thumb, full, width: r.width, height: r.height, creator: t(r.user?.name, 120) || undefined, creatorUrl: u(r.user?.links?.html), license: 'Unsplash License', licenseUrl: 'https://unsplash.com/license', sourceUrl: u(r.links?.html), attributionRequired: true, downloadLocation: u(r.links?.download_location) };
      });
      break;
  }
  return out.filter((x): x is StockImage => !!x).slice(0, 24);
}

/** The URL we will fetch at publish time must be public and (for keyed providers) on the provider's own image host. */
export function stockHostAllowed(p: StockProviderId, url: string): boolean {
  try {
    assertPublicUrl(url);
  } catch {
    return false;
  }
  const hosts = STOCK_PROVIDERS[p].hosts;
  if (hosts.includes('*')) return true;
  const h = new URL(url).hostname;
  return hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

export function attributionLine(i: Pick<StockImage, 'creator' | 'license' | 'provider'>): string {
  const by = i.creator ? `Photo: ${i.creator}` : 'Image';
  return `${by} / ${STOCK_PROVIDERS[i.provider].name} (${i.license})`;
}
