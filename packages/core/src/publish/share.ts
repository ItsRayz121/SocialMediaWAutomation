import type { PlatformId } from '../studio/platforms';

/** Web share pages for posting by hand when no channel is connected. */
export function shareLinks(text: string, url: string | undefined): Partial<Record<PlatformId, string>> {
  const t = encodeURIComponent(text);
  const u = url ? encodeURIComponent(url) : undefined;
  const out: Partial<Record<PlatformId, string>> = {
    x: `https://x.com/intent/post?text=${t}`,
    threads: `https://www.threads.net/intent/post?text=${t}`,
    bluesky: `https://bsky.app/intent/compose?text=${t}`,
    telegram: `https://t.me/share/url?url=${u ?? t}${u ? `&text=${t}` : ''}`,
    whatsapp: `https://wa.me/?text=${t}`,
  };
  if (u) {
    out.linkedin = `https://www.linkedin.com/sharing/share-offsite/?url=${u}`;
    out.facebook = `https://www.facebook.com/sharer/sharer.php?u=${u}`;
    out.reddit = `https://www.reddit.com/submit?url=${u}&title=${encodeURIComponent(text.split('\n')[0]!.slice(0, 280))}`;
    out.pinterest = `https://www.pinterest.com/pin/create/button/?url=${u}&description=${t}`;
  }
  return out;
}

/** Text a channel sends. Webhooks are generic: with no webhook text they take the first written version. */
export function variantFor(platform: PlatformId, variants: Partial<Record<string, string>>, order: PlatformId[]): string {
  const own = (variants[platform] ?? '').trim();
  if (own || platform !== 'webhook') return own;
  for (const p of order) if ((variants[p] ?? '').trim()) return variants[p]!.trim();
  return '';
}
