import { PublishError, send } from './http';
import { X_TWEETS, xTweetBody, xUploadImages } from './x';
import { FB_GRAPH, IG_GRAPH, listAccounts, redditAgent, TH_GRAPH, type OAuthPlatform, type TokenSet } from './oauth';
import type { PublishImage, PublishPost, PublishResult } from './connectors';

/**
 * Posting for the sign-in channels (and WhatsApp). Built from the platforms' docs (Dec 2026) and tested against
 * stubs only: the first real post on each platform is the real test.
 */

/** Waits between status checks while a platform prepares an image. Tests set it to 0. */
export const pollTiming = { ms: 2000, tries: 3 };
const sleep = (ms: number) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const JSON_H = { 'content-type': 'application/json' };
const form = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => e[1] !== undefined)).toString();
const firstLine = (text: string, max: number) => {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const firstUrl = (text: string) => text.match(/https:\/\/[^\s<>"]+/)?.[0]?.replace(/[.,;:!?)\]'"]+$/, '');

/**
 * LinkedIn reads commentary as "little text", where these characters are markup; unescaped they can cut the post
 * short. Hashtags are left alone so they stay tags.
 */
export const linkedInText = (t: string) => t.replace(/[\\|{}@[\]()<>*_~]/g, (c) => `\\${c}`);

const needImage = (images: PublishImage[], name: string, jpegOnly = false) => {
  const img = images.find((i) => i.url && (!jpegOnly || !i.mime || i.mime === 'image/jpeg'));
  if (!img) throw new PublishError(400, jpegOnly ? `${name} needs a JPEG image.` : `${name} needs an image.`, false);
  return img;
};

/** Meta containers: wait until the image is processed, then publish. */
async function waitReady(url: string, field: string, token: string) {
  for (let i = 0; i < pollTiming.tries; i++) {
    const r = await send(`${url}?${form({ fields: field, access_token: token })}`, {}, [token]);
    const s = String(r?.[field] ?? '');
    if (s === 'FINISHED' || s === 'PUBLISHED') return;
    if (s === 'ERROR' || s === 'EXPIRED') throw new PublishError(400, 'The platform could not use that image.', false);
    await sleep(pollTiming.ms);
  }
}

export type GatedKind = OAuthPlatform | 'whatsapp';

export async function publishGated(kind: GatedKind, config: Record<string, string>, secret: string, post: PublishPost): Promise<PublishResult> {
  const images = post.images.slice(0, 4);
  if (kind === 'whatsapp') {
    const sec = [secret];
    // Template parameters can't hold new lines, tabs or runs of 4+ spaces.
    const text = post.text.replace(/[\t\r\n]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1024);
    const r = await send(`${FB_GRAPH}/${config.phoneNumberId}/messages`, {
      method: 'POST', headers: { ...JSON_H, authorization: `Bearer ${secret}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp', recipient_type: 'individual', to: config.to, type: 'template',
        template: { name: config.template, language: { code: config.language || 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text', text }] }] },
      }),
    }, sec);
    return { id: r?.messages?.[0]?.id ? String(r.messages[0].id) : undefined };
  }

  const t = JSON.parse(secret) as TokenSet;
  const token = t.access;
  const sec = [token, t.refresh ?? ''].filter(Boolean);
  const bearer = { authorization: `Bearer ${token}` };
  const acct = config.accountId!;
  switch (kind) {
    case 'xoauth': {
      const mediaIds = await xUploadImages(images, async () => `Bearer ${token}`, sec);
      const r = await send(X_TWEETS, { method: 'POST', headers: { ...bearer, ...JSON_H }, body: xTweetBody(post.text, mediaIds) }, sec);
      const id = r?.data?.id ? String(r.data.id) : undefined;
      return { id, url: id ? `https://x.com/i/web/status/${id}` : undefined };
    }
    case 'linkedin': {
      const author = `urn:li:person:${acct}`;
      const headers = { ...bearer, ...JSON_H, 'Linkedin-Version': '202611', 'X-Restli-Protocol-Version': '2.0.0' };
      let content: unknown;
      const img = images.find((i) => i.bytes);
      if (img) {
        const init = await send('https://api.linkedin.com/rest/images?action=initializeUpload', {
          method: 'POST', headers, body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
        }, sec);
        const uploadUrl = String(init?.value?.uploadUrl ?? '');
        // The upload carries the token: only ever send it to LinkedIn.
        if (!/^https:\/\/[a-z0-9.-]+\.linkedin\.com\//i.test(uploadUrl)) throw new PublishError(502, 'LinkedIn gave an unexpected upload address.', false);
        await send(uploadUrl, { method: 'PUT', headers: { ...bearer, 'content-type': img.mime || 'application/octet-stream' }, body: img.bytes as BodyInit }, sec);
        content = { media: { id: String(init.value.image), altText: img.alt.slice(0, 4086) } };
      }
      let id: string | undefined;
      await send('https://api.linkedin.com/rest/posts', {
        method: 'POST', headers,
        body: JSON.stringify({
          author, commentary: linkedInText(post.text), visibility: 'PUBLIC',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false, ...(content ? { content } : {}),
        }),
      }, sec, { onHeaders: (h) => { id = h.get('x-restli-id') ?? undefined; } });
      return { id, url: id ? `https://www.linkedin.com/feed/update/${id}/` : undefined };
    }
    case 'facebook': {
      const img = images.find((i) => i.bytes);
      let r: any;
      if (img) {
        const fd = new FormData();
        fd.set('source', new Blob([img.bytes as unknown as ArrayBuffer], { type: img.mime || 'image/jpeg' }), 'image');
        fd.set('caption', post.text);
        fd.set('access_token', token);
        r = await send(`${FB_GRAPH}/${acct}/photos`, { method: 'POST', body: fd }, sec);
      } else {
        r = await send(`${FB_GRAPH}/${acct}/feed`, { method: 'POST', headers: FORM, body: form({ message: post.text, link: firstUrl(post.text), access_token: token }) }, sec);
      }
      const id = String(r?.post_id ?? r?.id ?? '');
      return { id: id || undefined, url: id ? `https://www.facebook.com/${id}` : undefined };
    }
    case 'instagram': {
      const img = needImage(images, 'Instagram', true);
      const c = await send(`${IG_GRAPH}/${acct}/media`, {
        method: 'POST', headers: FORM, body: form({ image_url: img.url, caption: post.text, alt_text: img.alt.slice(0, 1000) || undefined, access_token: token }),
      }, sec);
      await waitReady(`${IG_GRAPH}/${c.id}`, 'status_code', token);
      const r = await send(`${IG_GRAPH}/${acct}/media_publish`, { method: 'POST', headers: FORM, body: form({ creation_id: String(c.id), access_token: token }) }, sec);
      return { id: r?.id ? String(r.id) : undefined };
    }
    case 'threads': {
      const img = images.find((i) => i.url);
      const c = await send(`${TH_GRAPH}/${acct}/threads`, {
        method: 'POST', headers: FORM,
        body: form({ media_type: img ? 'IMAGE' : 'TEXT', text: post.text, image_url: img?.url, access_token: token }),
      }, sec);
      if (img) await waitReady(`${TH_GRAPH}/${c.id}`, 'status', token);
      const r = await send(`${TH_GRAPH}/${acct}/threads_publish`, { method: 'POST', headers: FORM, body: form({ creation_id: String(c.id), access_token: token }) }, sec);
      return { id: r?.id ? String(r.id) : undefined };
    }
    case 'reddit': {
      const lines = post.text.split('\n');
      const title = firstLine(post.text, 300);
      const body = lines.slice(lines.findIndex((l) => l.trim()) + 1).join('\n').trim();
      const r = await send('https://oauth.reddit.com/api/submit', {
        method: 'POST', headers: { ...bearer, ...FORM, 'user-agent': redditAgent(config.clientId ?? 'app') },
        body: form({ sr: config.subreddit, kind: 'self', title, text: body, api_type: 'json', resubmit: 'true' }),
      }, sec);
      const errs = r?.json?.errors;
      if (Array.isArray(errs) && errs.length) throw new PublishError(400, String(errs[0]?.[1] ?? errs[0]?.[0] ?? 'Reddit refused the post.').slice(0, 300), false);
      return { id: r?.json?.data?.name, url: r?.json?.data?.url };
    }
    case 'pinterest': {
      const img = needImage(images, 'Pinterest');
      const r = await send('https://api.pinterest.com/v5/pins', {
        method: 'POST', headers: { ...bearer, ...JSON_H },
        body: JSON.stringify({
          board_id: acct, title: firstLine(post.text, 100), description: post.text.slice(0, 800),
          ...(firstUrl(post.text) ? { link: firstUrl(post.text) } : {}),
          alt_text: img.alt.slice(0, 500) || undefined, media_source: { source_type: 'image_url', url: img.url },
        }),
      }, sec);
      return { id: r?.id ? String(r.id) : undefined, url: r?.id ? `https://www.pinterest.com/pin/${r.id}/` : undefined };
    }
    case 'tiktok': {
      const pics = images.filter((i) => i.url);
      if (!pics.length) throw new PublishError(400, 'TikTok needs an image.', false);
      const h = { ...bearer, 'content-type': 'application/json; charset=UTF-8' };
      const info = await send('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', { method: 'POST', headers: h, body: '{}' }, sec);
      const opts: string[] = Array.isArray(info?.data?.privacy_level_options) ? info.data.privacy_level_options : [];
      const privacy = opts.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : opts[0] ?? 'SELF_ONLY';
      const r = await send('https://open.tiktokapis.com/v2/post/publish/content/init/', {
        method: 'POST', headers: h,
        body: JSON.stringify({
          media_type: 'PHOTO', post_mode: 'DIRECT_POST',
          post_info: {
            title: firstLine(post.text, 90), description: post.text.slice(0, 4000), privacy_level: privacy,
            disable_comment: false, auto_add_music: true, brand_content_toggle: false, brand_organic_toggle: false,
          },
          source_info: { source: 'PULL_FROM_URL', photo_images: pics.map((p) => p.url), photo_cover_index: 0 },
        }),
      }, sec);
      if (r?.error?.code && r.error.code !== 'ok') throw new PublishError(400, String(r.error.message || r.error.code).slice(0, 300), false);
      return { id: r?.data?.publish_id ? String(r.data.publish_id) : undefined };
    }
  }
}

export async function checkGated(kind: GatedKind, config: Record<string, string>, secret: string): Promise<{ ok: true; name?: string }> {
  if (kind === 'whatsapp') {
    const r = await send(`${FB_GRAPH}/${config.phoneNumberId}?fields=display_phone_number,verified_name`, { headers: { authorization: `Bearer ${secret}` } }, [secret]);
    return { ok: true, name: r?.verified_name ?? r?.display_phone_number };
  }
  const t = JSON.parse(secret) as TokenSet;
  if (kind === 'facebook') {
    const r = await send(`${FB_GRAPH}/${config.accountId}?${form({ fields: 'name', access_token: t.access })}`, {}, [t.access]);
    return { ok: true, name: r?.name };
  }
  if (kind === 'pinterest') {
    const r = await send(`https://api.pinterest.com/v5/boards/${encodeURIComponent(config.accountId!)}`, { headers: { authorization: `Bearer ${t.access}` } }, [t.access]);
    return { ok: true, name: r?.name };
  }
  const list = await listAccounts(kind, { clientId: config.clientId ?? 'app', clientSecret: '' }, t);
  return { ok: true, name: list[0]?.name };
}
