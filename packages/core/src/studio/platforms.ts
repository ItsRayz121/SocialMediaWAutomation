export type PlatformId =
  | 'x' | 'threads' | 'bluesky' | 'mastodon' | 'linkedin' | 'facebook' | 'instagram' | 'telegram'
  | 'discord' | 'slack' | 'reddit' | 'youtube' | 'tiktok' | 'pinterest' | 'whatsapp' | 'webhook';

export interface Platform {
  id: PlatformId;
  name: string;
  limit: number; // characters as the platform counts them
  count: 'x' | 'graphemes' | 'chars';
  hashtags: number; // more than this reads as stuffing
  image: [number, number]; // recommended image size
}

const p = (id: PlatformId, name: string, limit: number, count: Platform['count'], hashtags: number, image: [number, number]): Platform =>
  ({ id, name, limit, count, hashtags, image });

// Limits checked Dec 2026; platforms change them. Verify before relying on edge cases.
export const PLATFORMS: Record<PlatformId, Platform> = {
  x: p('x', 'X', 280, 'x', 2, [1600, 900]),
  threads: p('threads', 'Threads', 500, 'chars', 1, [1080, 1350]),
  bluesky: p('bluesky', 'Bluesky', 300, 'graphemes', 2, [1200, 675]),
  mastodon: p('mastodon', 'Mastodon', 500, 'chars', 4, [1200, 675]),
  linkedin: p('linkedin', 'LinkedIn', 3000, 'chars', 3, [1200, 627]),
  facebook: p('facebook', 'Facebook', 5000, 'chars', 3, [1200, 630]),
  instagram: p('instagram', 'Instagram', 2200, 'chars', 10, [1080, 1350]),
  telegram: p('telegram', 'Telegram', 4096, 'chars', 3, [1280, 720]),
  discord: p('discord', 'Discord', 2000, 'chars', 0, [1280, 720]),
  slack: p('slack', 'Slack', 4000, 'chars', 0, [1280, 720]),
  reddit: p('reddit', 'Reddit', 40000, 'chars', 0, [1200, 675]),
  youtube: p('youtube', 'YouTube description', 5000, 'chars', 3, [1280, 720]),
  tiktok: p('tiktok', 'TikTok caption', 2200, 'chars', 5, [1080, 1920]),
  pinterest: p('pinterest', 'Pinterest', 500, 'chars', 5, [1000, 1500]),
  whatsapp: p('whatsapp', 'WhatsApp', 4096, 'chars', 0, [1200, 630]),
  webhook: p('webhook', 'Webhook', 20000, 'chars', 10, [1200, 630]),
};

export const isPlatform = (s: unknown): s is PlatformId => typeof s === 'string' && s in PLATFORMS;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const PICTO = /\p{Extended_Pictographic}/u;
const URL_RE = /https?:\/\/[^\s]+/g;

function xWeight(cp: number): number {
  return cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037) ? 1 : 2;
}

/** Length as the platform counts it. X: URLs = 23, emoji and wide characters = 2. */
export function countFor(platform: PlatformId, text: string): number {
  const mode = PLATFORMS[platform].count;
  if (mode === 'chars') return [...text].length;
  if (mode === 'graphemes') return [...segmenter.segment(text)].length;
  let n = 0;
  const urls = text.match(URL_RE) ?? [];
  n += urls.length * 23;
  for (const { segment } of segmenter.segment(text.replace(URL_RE, ''))) {
    n += PICTO.test(segment) ? 2 : xWeight(segment.codePointAt(0)!);
  }
  return n;
}
