import { assertPublicUrl } from '../net';
import { isPlatform, type PlatformId } from '../studio/platforms';
import { oauth1Header } from './oauth1';
import { PublishError, send } from './http';
import { checkGated, publishGated } from './gated';
import { OAUTH_PROVIDERS, type OAuthPlatform } from './oauth';
import { X_TWEETS, xTweetBody, xUploadImages } from './x';

export { PublishError } from './http';

export type ChannelKind =
  | 'telegram' | 'discord' | 'slack' | 'bluesky' | 'mastodon' | 'x' | 'webhook' | 'postiz' | 'whatsapp'
  | OAuthPlatform;

export interface ChannelField { name: string; label: string; secret?: boolean; optional?: boolean; placeholder?: string; help?: string }
export interface ChannelKindInfo {
  id: ChannelKind;
  name: string;
  /** Which draft variant this channel posts. Postiz picks it per channel. */
  platform: PlatformId | null;
  /**
   * 'bytes': image bytes are uploaded; 'url': public image links only (stock); 'public': the platform pulls every
   * image from a link, so uploads get a short-lived signed link; 'none': text only.
   */
  images: 'bytes' | 'url' | 'public' | 'none';
  /** Can't post without an image. */
  needsImage?: boolean;
  /** 'oauth': connected by signing in (the user's own developer app or Quilark's shared one), not by pasting fields. */
  auth?: 'oauth';
  fields: ChannelField[];
}

export const CHANNEL_KINDS: Record<ChannelKind, ChannelKindInfo> = {
  telegram: { id: 'telegram', name: 'Telegram', platform: 'telegram', images: 'bytes', fields: [
    { name: 'chatId', label: 'Post to', placeholder: 'me, @mychannel or -100…', help: '“me” posts to your own chat with the Quilark bot. For a channel or group, add the Quilark bot to it as an admin, then use @name or the numeric ID. You must be an admin there too.' },
    { name: 'botToken', label: 'Your own bot token (Pro)', secret: true, optional: true, placeholder: '123456:ABC…', help: 'Leave empty to post with the Quilark bot (link Telegram in Settings first; your inbox is added for you). Or create a bot with @BotFather and add it to your channel as an admin.' },
  ] },
  discord: { id: 'discord', name: 'Discord', platform: 'discord', images: 'bytes', fields: [
    { name: 'webhookUrl', label: 'Webhook URL', secret: true, placeholder: 'https://discord.com/api/webhooks/…', help: 'Channel settings › Integrations › Webhooks › New webhook › Copy URL.' },
  ] },
  slack: { id: 'slack', name: 'Slack', platform: 'slack', images: 'url', fields: [
    { name: 'webhookUrl', label: 'Webhook URL', secret: true, placeholder: 'https://hooks.slack.com/services/…', help: 'Create a Slack app with Incoming Webhooks and copy the URL. Stock images show; uploads are sent as text only.' },
  ] },
  bluesky: { id: 'bluesky', name: 'Bluesky', platform: 'bluesky', images: 'bytes', fields: [
    { name: 'handle', label: 'Handle', placeholder: 'you.bsky.social' },
    { name: 'appPassword', label: 'App password', secret: true, placeholder: 'xxxx-xxxx-xxxx-xxxx', help: 'Settings › Privacy and security › App passwords. Never use your main password.' },
    { name: 'service', label: 'Server', optional: true, placeholder: 'https://bsky.social', help: 'Only if your account is on another server.' },
  ] },
  mastodon: { id: 'mastodon', name: 'Mastodon', platform: 'mastodon', images: 'bytes', fields: [
    { name: 'instance', label: 'Server', placeholder: 'https://mastodon.social' },
    { name: 'accessToken', label: 'Access token', secret: true, help: 'Preferences › Development › New application with write:statuses and write:media. Copy "Your access token".' },
  ] },
  x: { id: 'x', name: 'X (API keys)', platform: 'x', images: 'bytes', fields: [
    { name: 'consumerKey', label: 'API key', secret: true, help: 'From your own app at developer.x.com, with Read and write access. X charges per post (pay-per-use) on your developer account.' },
    { name: 'consumerSecret', label: 'API key secret', secret: true },
    { name: 'accessToken', label: 'Access token', secret: true, help: 'Generate after switching the app to Read and write.' },
    { name: 'accessSecret', label: 'Access token secret', secret: true },
  ] },
  webhook: { id: 'webhook', name: 'Webhook', platform: 'webhook', images: 'url', fields: [
    { name: 'url', label: 'URL', placeholder: 'https://…', help: 'We POST JSON with the text and public image links. Use it with Make, n8n, Zapier or your own server.' },
    { name: 'signingSecret', label: 'Signing secret', secret: true, optional: true, help: 'If set, each request has x-quilark-signature: HMAC-SHA256 of "timestamp.body".' },
  ] },
  postiz: { id: 'postiz', name: 'Postiz', platform: null, images: 'bytes', fields: [
    { name: 'apiKey', label: 'API key', secret: true, help: 'Postiz › Settings › Public API. Postiz then posts to LinkedIn, Instagram, TikTok and more.' },
    { name: 'integrationId', label: 'Channel ID', placeholder: 'from Postiz', help: 'The ID of one connected channel in Postiz.' },
    { name: 'platform', label: 'Posts as', placeholder: 'linkedin', help: 'Which draft version to send: linkedin, instagram, tiktok…' },
    { name: 'baseUrl', label: 'Postiz API', optional: true, placeholder: 'https://api.postiz.com/public/v1', help: 'Only if you host Postiz yourself.' },
  ] },
  whatsapp: { id: 'whatsapp', name: 'WhatsApp Business', platform: 'whatsapp', images: 'none', fields: [
    { name: 'accessToken', label: 'Access token', secret: true, help: 'A permanent System User token from Meta Business Settings with whatsapp_business_messaging.' },
    { name: 'phoneNumberId', label: 'Phone number ID', placeholder: '1234567890', help: 'WhatsApp Manager › API setup › Phone number ID.' },
    { name: 'to', label: 'Send to', placeholder: '15551234567', help: 'One number that agreed to get your messages, with country code, digits only.' },
    { name: 'template', label: 'Template name', placeholder: 'daily_update', help: 'An approved template with one {{1}} in the body. The post text fills it. Messages outside a chat need a template.' },
    { name: 'language', label: 'Template language', optional: true, placeholder: 'en_US' },
  ] },
  xoauth: { id: 'xoauth', name: 'X (sign in)', platform: 'x', images: 'bytes', auth: 'oauth', fields: [] },
  linkedin: { id: 'linkedin', name: OAUTH_PROVIDERS.linkedin.name, platform: 'linkedin', images: 'bytes', auth: 'oauth', fields: [] },
  facebook: { id: 'facebook', name: OAUTH_PROVIDERS.facebook.name, platform: 'facebook', images: 'bytes', auth: 'oauth', fields: [] },
  instagram: { id: 'instagram', name: OAUTH_PROVIDERS.instagram.name, platform: 'instagram', images: 'public', needsImage: true, auth: 'oauth', fields: [] },
  threads: { id: 'threads', name: OAUTH_PROVIDERS.threads.name, platform: 'threads', images: 'public', auth: 'oauth', fields: [] },
  reddit: { id: 'reddit', name: OAUTH_PROVIDERS.reddit.name, platform: 'reddit', images: 'none', auth: 'oauth', fields: [] },
  pinterest: { id: 'pinterest', name: OAUTH_PROVIDERS.pinterest.name, platform: 'pinterest', images: 'public', needsImage: true, auth: 'oauth', fields: [] },
  tiktok: { id: 'tiktok', name: OAUTH_PROVIDERS.tiktok.name, platform: 'tiktok', images: 'public', needsImage: true, auth: 'oauth', fields: [] },
};

export const isChannelKind = (k: unknown): k is ChannelKind => typeof k === 'string' && Object.hasOwn(CHANNEL_KINDS, k);

export interface PublishImage { url?: string; bytes?: Uint8Array; mime?: string; alt: string }
/** buttons: a Telegram inline keyboard for the message that carries the text. Other networks ignore it. */
export interface PublishPost { id: string; text: string; images: PublishImage[]; buttons?: unknown }
export interface PublishResult { id?: string; url?: string }

type Valid = { ok: true; config: Record<string, string>; secret: string } | { ok: false; error: string };
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
function publicHttps(raw: string): string | null {
  try {
    assertPublicUrl(raw, { allowHttp: false });
    return raw.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Checks user input for a channel and splits what may be shown (config) from what is sealed (secret). */
export function validateChannel(kind: ChannelKind, input: Record<string, unknown>): Valid {
  const bad = (error: string): Valid => ({ ok: false, error });
  switch (kind) {
    case 'telegram': {
      const chatId = s(input.chatId); const botToken = s(input.botToken);
      // No token: the app's own bot posts. The server then checks the user's linked Telegram account (see the API).
      if (!botToken) {
        if (chatId.toLowerCase() === 'me' || chatId === '') return { ok: true, config: { chatId: 'me', via: 'app' }, secret: '' };
        if (!/^(@[A-Za-z][A-Za-z0-9_]{4,31}|-?\d{1,20})$/.test(chatId)) return bad('Use me, @channelname or a numeric chat ID.');
        return { ok: true, config: { chatId, via: 'app' }, secret: '' };
      }
      if (!/^\d{5,12}:[A-Za-z0-9_-]{30,50}$/.test(botToken)) return bad('That bot token looks wrong.');
      if (!/^(@[A-Za-z][A-Za-z0-9_]{4,31}|-?\d{1,20})$/.test(chatId)) return bad('Use @channelname or a numeric chat ID.');
      return { ok: true, config: { chatId }, secret: botToken };
    }
    case 'discord': {
      const u = s(input.webhookUrl);
      if (!/^https:\/\/(?:canary\.|ptb\.)?(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d{1,25}\/[\w-]{1,100}$/.test(u)) return bad('Paste a Discord webhook URL.');
      return { ok: true, config: {}, secret: u };
    }
    case 'slack': {
      const u = s(input.webhookUrl);
      if (!/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{5,120}$/.test(u)) return bad('Paste a Slack webhook URL.');
      return { ok: true, config: {}, secret: u };
    }
    case 'webhook': {
      const url = publicHttps(s(input.url));
      const secret = s(input.signingSecret);
      if (!url) return bad('Use a public https:// address.');
      if (secret && (secret.length < 16 || secret.length > 200)) return bad('Signing secret needs 16 to 200 characters.');
      return { ok: true, config: { url }, secret };
    }
    case 'mastodon': {
      const instance = publicHttps(s(input.instance));
      const accessToken = s(input.accessToken);
      if (!instance || new URL(instance).pathname !== '/') return bad('Use your server address, like https://mastodon.social.');
      if (!/^[\w.-]{10,200}$/.test(accessToken)) return bad('That access token looks wrong.');
      return { ok: true, config: { instance: new URL(instance).origin }, secret: accessToken };
    }
    case 'bluesky': {
      const handle = s(input.handle).replace(/^@/, '').toLowerCase();
      const appPassword = s(input.appPassword);
      const service = s(input.service) ? publicHttps(s(input.service)) : 'https://bsky.social';
      if (!/^(?=.{3,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(handle) && !/^did:[a-z]+:[\w.:-]{3,100}$/.test(handle)) return bad('Use your full handle, like you.bsky.social.');
      if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i.test(appPassword)) return bad('Use an app password (xxxx-xxxx-xxxx-xxxx).');
      if (!service) return bad('Use a public https:// server.');
      return { ok: true, config: { handle, service: new URL(service).origin }, secret: appPassword };
    }
    case 'x': {
      const parts = ['consumerKey', 'consumerSecret', 'accessToken', 'accessSecret'].map((k) => [k, s(input[k])] as const);
      if (parts.some(([, v]) => !/^[\w-]{4,200}$/.test(v))) return bad('All four X keys are needed.');
      return { ok: true, config: {}, secret: JSON.stringify(Object.fromEntries(parts)) };
    }
    case 'whatsapp': {
      const accessToken = s(input.accessToken); const phoneNumberId = s(input.phoneNumberId);
      const to = s(input.to).replace(/[\s+()-]/g, ''); const template = s(input.template); const language = s(input.language) || 'en_US';
      if (!/^[\w-]{20,600}$/.test(accessToken)) return bad('That access token looks wrong.');
      if (!/^\d{5,25}$/.test(phoneNumberId)) return bad('Phone number ID is digits only.');
      if (!/^\d{7,15}$/.test(to)) return bad('Use the full number with country code.');
      if (!/^[a-z0-9_]{1,512}$/.test(template)) return bad('Template names use a-z, 0-9 and _.');
      if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) return bad('Language looks like en_US.');
      return { ok: true, config: { phoneNumberId, to, template, language }, secret: accessToken };
    }
    case 'xoauth': case 'linkedin': case 'facebook': case 'instagram': case 'threads': case 'reddit': case 'pinterest': case 'tiktok':
      return bad('Connect this one with the Connect button.');
    case 'postiz': {
      const apiKey = s(input.apiKey); const integrationId = s(input.integrationId); const platform = s(input.platform).toLowerCase();
      const baseUrl = s(input.baseUrl) ? publicHttps(s(input.baseUrl)) : 'https://api.postiz.com/public/v1';
      if (!/^\S{8,200}$/.test(apiKey)) return bad('That API key looks wrong.');
      if (!/^[\w-]{3,64}$/.test(integrationId)) return bad('Paste the channel ID from Postiz.');
      if (!isPlatform(platform) || platform === 'webhook') return bad('Pick which version to send, like linkedin.');
      if (!baseUrl) return bad('Use a public https:// Postiz address.');
      return { ok: true, config: { integrationId, platform, baseUrl }, secret: apiKey };
    }
  }
}

const blobOf = (i: PublishImage) => new Blob([i.bytes as unknown as ArrayBuffer], { type: i.mime || 'application/octet-stream' });
const extOf = (mime?: string) => (mime === 'image/jpeg' ? 'jpg' : mime?.split('/')[1] ?? 'bin');

// ---------- helpers ----------

/** Bluesky link facets with UTF-8 byte offsets. */
export function linkFacets(text: string) {
  const enc = new TextEncoder();
  const out: { index: { byteStart: number; byteEnd: number }; features: { $type: string; uri: string }[] }[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const uri = m[0].replace(/[.,;:!?)\]'"]+$/, '');
    const start = enc.encode(text.slice(0, m.index)).length;
    out.push({ index: { byteStart: start, byteEnd: start + enc.encode(uri).length }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] });
  }
  return out;
}

async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- publish ----------

export async function publishTo(kind: ChannelKind, config: Record<string, string>, secret: string, post: PublishPost): Promise<PublishResult> {
  const images = post.images.slice(0, 4);
  switch (kind) {
    case 'whatsapp': case 'xoauth': case 'linkedin': case 'facebook': case 'instagram': case 'threads': case 'reddit': case 'pinterest': case 'tiktok':
      return publishGated(kind, config, secret, post);
    case 'telegram': {
      const base = `https://api.telegram.org/bot${secret}`;
      const sec = [secret];
      const chat = config.chatId!;
      const link = (id?: number) => (id && chat.startsWith('@') ? `https://t.me/${chat.slice(1)}/${id}` : undefined);
      const usable = images.filter((i) => i.bytes || i.url);
      const captionFits = post.text.length <= 1024;
      const markup = post.buttons ? { reply_markup: post.buttons } : {};
      let firstId: number | undefined;
      if (usable.length === 1) {
        const img = usable[0]!;
        const caption = captionFits ? post.text : undefined;
        let r: any;
        if (img.bytes) {
          const fd = new FormData();
          fd.set('chat_id', chat);
          fd.set('photo', blobOf(img), `photo.${extOf(img.mime)}`);
          if (caption) fd.set('caption', caption);
          if (caption && post.buttons) fd.set('reply_markup', JSON.stringify(post.buttons));
          r = await send(`${base}/sendPhoto`, { method: 'POST', body: fd }, sec);
        } else {
          try {
            r = await send(`${base}/sendPhoto`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, photo: img.url, caption, ...(caption ? markup : {}) }) }, sec);
          } catch (e) {
            // Telegram couldn't load the picture from its site: the text still goes out.
            if (!(e instanceof PublishError) || !/HTTP URL|web ?page|photo|image|wrong (file|type)/i.test(e.message)) throw e;
            usable.length = 0;
          }
        }
        firstId = r?.result?.message_id;
      } else if (usable.length > 1) {
        const fd = new FormData();
        const media = usable.map((img, i) => {
          if (img.bytes) fd.set(`f${i}`, blobOf(img), `photo${i}.${extOf(img.mime)}`);
          return { type: 'photo', media: img.bytes ? `attach://f${i}` : img.url, ...(i === 0 && captionFits ? { caption: post.text } : {}) };
        });
        fd.set('chat_id', chat);
        fd.set('media', JSON.stringify(media));
        const r = await send(`${base}/sendMediaGroup`, { method: 'POST', body: fd }, sec);
        firstId = r?.result?.[0]?.message_id;
      }
      if (!usable.length || !captionFits) {
        const r = await send(`${base}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: post.text.slice(0, 4096), ...markup }) }, sec);
        firstId ??= r?.result?.message_id;
      }
      return { id: firstId ? String(firstId) : undefined, url: link(firstId) };
    }
    case 'discord': {
      const url = `${secret}?wait=true`;
      const files = images.filter((i) => i.bytes);
      const embeds = images.filter((i) => !i.bytes && i.url).map((i) => ({ image: { url: i.url } }));
      const payload = { content: post.text.slice(0, 2000), ...(embeds.length ? { embeds } : {}), allowed_mentions: { parse: [] } };
      let r: any;
      if (files.length) {
        const fd = new FormData();
        fd.set('payload_json', JSON.stringify(payload));
        files.forEach((f, i) => fd.set(`files[${i}]`, blobOf(f), `image${i}.${extOf(f.mime)}`));
        r = await send(url, { method: 'POST', body: fd }, [secret]);
      } else {
        r = await send(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }, [secret]);
      }
      return { id: r?.id ? String(r.id) : undefined };
    }
    case 'slack': {
      const pics = images.filter((i) => i.url && !i.bytes);
      const body = pics.length && post.text.length <= 3000
        ? { text: post.text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: post.text } }, ...pics.map((i) => ({ type: 'image', image_url: i.url, alt_text: i.alt || 'image' }))] }
        : { text: post.text };
      await send(secret, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, [secret]);
      return {};
    }
    case 'bluesky': {
      const svc = config.service || 'https://bsky.social';
      const sess = await send(`${svc}/xrpc/com.atproto.server.createSession`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: config.handle, password: secret }),
      }, [secret]);
      const jwt = String(sess?.accessJwt ?? '');
      const did = String(sess?.did ?? '');
      const sec = [secret, jwt];
      const auth = { authorization: `Bearer ${jwt}` };
      const embedded: { alt: string; image: unknown }[] = [];
      for (const img of images.filter((i) => i.bytes)) {
        if (img.bytes!.byteLength > 1_000_000) throw new PublishError(400, 'Bluesky images must be under 1 MB.', false);
        const up = await send(`${svc}/xrpc/com.atproto.repo.uploadBlob`, { method: 'POST', headers: { ...auth, 'content-type': img.mime || 'image/png' }, body: img.bytes as BodyInit }, sec);
        embedded.push({ alt: img.alt.slice(0, 1000), image: up.blob });
      }
      const facets = linkFacets(post.text);
      const record = {
        $type: 'app.bsky.feed.post', text: post.text, createdAt: new Date().toISOString(),
        ...(facets.length ? { facets } : {}),
        ...(embedded.length ? { embed: { $type: 'app.bsky.embed.images', images: embedded } } : {}),
      };
      const r = await send(`${svc}/xrpc/com.atproto.repo.createRecord`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ repo: did, collection: 'app.bsky.feed.post', record }),
      }, sec);
      const rkey = String(r?.uri ?? '').split('/').pop();
      return { id: r?.uri, url: rkey ? `https://bsky.app/profile/${did}/post/${rkey}` : undefined };
    }
    case 'mastodon': {
      const base = config.instance!;
      const auth = { authorization: `Bearer ${secret}` };
      const ids: string[] = [];
      for (const img of images.filter((i) => i.bytes)) {
        const fd = new FormData();
        fd.set('file', blobOf(img), `image.${extOf(img.mime)}`);
        if (img.alt) fd.set('description', img.alt.slice(0, 1500));
        const m = await send(`${base}/api/v2/media`, { method: 'POST', headers: auth, body: fd }, [secret]);
        ids.push(String(m.id));
      }
      const r = await send(`${base}/api/v1/statuses`, {
        method: 'POST',
        // The same key on a retry makes Mastodon return the first status instead of posting twice.
        headers: { ...auth, 'content-type': 'application/json', 'idempotency-key': post.id },
        body: JSON.stringify({ status: post.text, ...(ids.length ? { media_ids: ids } : {}) }),
      }, [secret]);
      return { id: r?.id ? String(r.id) : undefined, url: typeof r?.url === 'string' ? r.url : undefined };
    }
    case 'x': {
      const k = JSON.parse(secret) as { consumerKey: string; consumerSecret: string; accessToken: string; accessSecret: string };
      // Multipart and JSON bodies aren't part of the OAuth 1.0a signature, so only method + URL are signed.
      const sign = (method: string, url: string) => oauth1Header({ method, url, consumerKey: k.consumerKey, consumerSecret: k.consumerSecret, token: k.accessToken, tokenSecret: k.accessSecret });
      const mediaIds = await xUploadImages(images, sign, Object.values(k));
      const r = await send(X_TWEETS, { method: 'POST', headers: { authorization: await sign('POST', X_TWEETS), 'content-type': 'application/json' }, body: xTweetBody(post.text, mediaIds) }, Object.values(k));
      const id = r?.data?.id ? String(r.data.id) : undefined;
      return { id, url: id ? `https://x.com/i/web/status/${id}` : undefined };
    }
    case 'webhook': {
      assertPublicUrl(config.url!, { allowHttp: false });
      const ts = String(Date.now());
      const body = JSON.stringify({ event: 'post', id: post.id, text: post.text, images: images.filter((i) => i.url).map((i) => ({ url: i.url, alt: i.alt })), sentAt: Number(ts) });
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Quilark/1.0 (webhook)', 'x-quilark-timestamp': ts };
      if (secret) headers['x-quilark-signature'] = await hmacHex(secret, `${ts}.${body}`);
      await send(config.url!, { method: 'POST', headers, body }, [secret], { redirect: false });
      return {};
    }
    case 'postiz': {
      const base = config.baseUrl || 'https://api.postiz.com/public/v1';
      assertPublicUrl(base, { allowHttp: false });
      const uploaded: { id: string; path: string }[] = [];
      for (const img of images.filter((i) => i.bytes)) {
        const fd = new FormData();
        fd.set('file', blobOf(img), `image.${extOf(img.mime)}`);
        const u = await send(`${base}/upload`, { method: 'POST', headers: { authorization: secret }, body: fd }, [secret]);
        uploaded.push({ id: String(u.id), path: String(u.path) });
      }
      const body = {
        type: 'now', date: new Date().toISOString(), shortLink: false, tags: [],
        posts: [{ integration: { id: config.integrationId }, value: [{ content: post.text, image: uploaded }], settings: {} }],
      };
      const r = await send(`${base}/posts`, { method: 'POST', headers: { authorization: secret, 'content-type': 'application/json' }, body: JSON.stringify(body) }, [secret]);
      const first = Array.isArray(r) ? r[0] : r;
      return { id: first?.postId ? String(first.postId) : undefined };
    }
  }
}

/** Confirms the credentials work without posting anything. */
export async function checkChannel(kind: ChannelKind, config: Record<string, string>, secret: string): Promise<{ ok: true; name?: string }> {
  switch (kind) {
    case 'whatsapp': case 'xoauth': case 'linkedin': case 'facebook': case 'instagram': case 'threads': case 'reddit': case 'pinterest': case 'tiktok':
      return checkGated(kind, config, secret);
    case 'telegram': {
      const r = await send(`https://api.telegram.org/bot${secret}/getChat?chat_id=${encodeURIComponent(config.chatId!)}`, {}, [secret]);
      return { ok: true, name: r?.result?.title ?? r?.result?.username };
    }
    case 'discord': {
      const r = await send(secret, {}, [secret]);
      return { ok: true, name: r?.name };
    }
    case 'slack':
    case 'webhook':
      return { ok: true }; // checking would post a message
    case 'bluesky': {
      const r = await send(`${config.service || 'https://bsky.social'}/xrpc/com.atproto.server.createSession`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: config.handle, password: secret }),
      }, [secret]);
      return { ok: true, name: r?.handle };
    }
    case 'mastodon': {
      const r = await send(`${config.instance}/api/v1/accounts/verify_credentials`, { headers: { authorization: `Bearer ${secret}` } }, [secret]);
      return { ok: true, name: r?.acct ? `@${r.acct}` : undefined };
    }
    case 'x': {
      const k = JSON.parse(secret);
      const url = 'https://api.x.com/2/users/me';
      const authorization = await oauth1Header({ method: 'GET', url, consumerKey: k.consumerKey, consumerSecret: k.consumerSecret, token: k.accessToken, tokenSecret: k.accessSecret });
      const r = await send(url, { headers: { authorization } }, Object.values(k) as string[]);
      return { ok: true, name: r?.data?.username ? `@${r.data.username}` : undefined };
    }
    case 'postiz': {
      const r = await send(`${config.baseUrl || 'https://api.postiz.com/public/v1'}/integrations`, { headers: { authorization: secret } }, [secret]);
      const found = Array.isArray(r) ? r.find((i: any) => String(i?.id) === config.integrationId) : null;
      if (!found) throw new PublishError(404, 'Postiz has no channel with that ID.', false);
      return { ok: true, name: found.name ?? found.identifier };
    }
  }
}
