import { PublishError, send } from './http';
import type { PublishImage } from './connectors';

export const X_TWEETS = 'https://api.x.com/2/tweets';
export const X_MEDIA = 'https://api.x.com/2/media/upload';

/**
 * Uploads up to 4 images with X's v2 one-shot upload (multipart: media + media_category), then returns the ids for
 * `media.media_ids`. `auth` signs each request (OAuth 2.0 bearer, or OAuth 1.0a where multipart bodies aren't signed).
 * Endpoint and fields from docs.x.com, checked 2026-12-20. OAuth 2.0 needs the `media` scope.
 */
export async function xUploadImages(images: PublishImage[], auth: (method: string, url: string) => Promise<string>, secrets: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const img of images.filter((i) => i.bytes).slice(0, 4)) {
    const fd = new FormData();
    fd.set('media', new Blob([img.bytes as unknown as ArrayBuffer], { type: img.mime || 'application/octet-stream' }), 'image');
    fd.set('media_category', 'tweet_image');
    let r: any;
    try {
      r = await send(X_MEDIA, { method: 'POST', headers: { authorization: await auth('POST', X_MEDIA) }, body: fd }, secrets);
    } catch (e) {
      if (e instanceof PublishError && (e.status === 401 || e.status === 403)) {
        throw new PublishError(e.status, 'X refused the image upload. Reconnect X in Channels so Quilark can add images, or post without one.', false);
      }
      throw e;
    }
    const id = r?.data?.id ?? r?.media_id_string;
    if (!id) throw new PublishError(502, 'X did not return a media id.', true);
    ids.push(String(id));
  }
  return ids;
}

export const xTweetBody = (text: string, mediaIds: string[]) => JSON.stringify({ text, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) });
