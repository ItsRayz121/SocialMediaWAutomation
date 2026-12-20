import { Hono } from 'hono';
import {
  attributionLine, buildImagePrompt, buildStockRequest, generateImage, parseStock, ProviderError, sniffImage, stockHostAllowed,
  STOCK_PROVIDERS, type Aspect, type ImagePrompt, type StockImage, type StockProviderId,
} from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import library from '../../../../catalog/prompts/image.json';
import { loadChain, readChain } from '../data/chains';
import { recordUsage } from '../data/usage';
import { PLATFORM_KEY, platformOn } from '../data/platform-ai';
import { safeFetch } from '../data/fetch';
import { allow } from '../data/rate-limit';
import { newId, now } from '../ids';

export const media = new Hono<AppEnv>();

export const IMAGE_PROMPTS = library as ImagePrompt[];
const PROMPT_BY_ID = new Map(IMAGE_PROMPTS.map((p) => [p.id, p]));

export const MAX_FILE = 1_500_000; // stays under D1's 2 MB row limit
const MAX_FILES = 40;
const MAX_WS_BYTES = 30_000_000;
const MAX_TOTAL_BYTES = 300_000_000; // the free D1 database is 500 MB; leave room for everything else
const KINDS = new Set(['upload', 'card']);
const ASPECTS = new Set<Aspect>(['square', 'landscape', 'portrait']);

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** App-level stock keys are Worker secrets: they never leave the server. */
function stockKey(env: Env, p: StockProviderId): string | undefined {
  if (p === 'pexels') return env.PEXELS_KEY || undefined;
  if (p === 'pixabay') return env.PIXABAY_KEY || undefined;
  if (p === 'unsplash') return env.UNSPLASH_KEY || undefined;
  return undefined;
}
const isStock = (p: unknown): p is StockProviderId => typeof p === 'string' && Object.hasOwn(STOCK_PROVIDERS, p);
const available = (env: Env, p: StockProviderId) => !STOCK_PROVIDERS[p].needsKey || !!stockKey(env, p);

export interface MediaRow {
  id: string; kind: string; mime: string; size: number; url: string | null; thumb: string | null; alt: string;
  provider: string | null; attribution: string; license_url: string | null; source_url: string | null; created_at: number;
}
const COLS = 'id, kind, mime, size, url, thumb, alt, provider, attribution, license_url, source_url, created_at';
const mediaOut = (r: MediaRow) => ({
  id: r.id, kind: r.kind, mime: r.mime, size: r.size, alt: r.alt, provider: r.provider, attribution: r.attribution,
  licenseUrl: r.license_url, sourceUrl: r.source_url, createdAt: r.created_at,
  url: r.kind === 'stock' ? r.url : `/api/media/${r.id}/file`,
  thumb: r.kind === 'stock' ? r.thumb ?? r.url : `/api/media/${r.id}/file`,
});

media.get('/images/providers', async (c) => {
  const chain = await readChain(c.env, c.var.workspaceId, 'image');
  return c.json({
    stock: Object.values(STOCK_PROVIDERS).filter((p) => available(c.env, p.id)).map(({ id, name, terms }) => ({ id, name, terms })),
    ai: chain.length > 0 || (await platformOn(c.env)),
    prompts: IMAGE_PROMPTS,
  });
});

media.get('/images/stock', async (c) => {
  const provider = c.req.query('provider');
  const q = str(c.req.query('q'), 100);
  if (!isStock(provider) || !available(c.env, provider)) return c.json({ error: 'Pick a library.' }, 400);
  if (q.length < 2) return c.json({ error: 'Type what to look for.' }, 400);
  if (!(await allow(c.env, `stock:${c.var.workspaceId}`, 30, 60_000))) return c.json({ error: 'Too many searches. Try again in a minute.' }, 429);
  const req = buildStockRequest(provider, q, stockKey(c.env, provider));
  try {
    const res = await safeFetch(req.url, { headers: req.headers, maxBytes: 1_500_000, timeoutMs: 10_000, allowHttp: false });
    if (res.status !== 200) return c.json({ error: `${STOCK_PROVIDERS[provider].name} is not answering. Try another library.` }, 502);
    return c.json({ images: parseStock(provider, JSON.parse(res.body)) });
  } catch {
    return c.json({ error: `${STOCK_PROVIDERS[provider].name} is not answering. Try another library.` }, 502);
  }
});

const MAX_AUTO_FILES = 15;
const AUTO_KEEP_MS = 3 * 86_400_000;

async function checkQuota(env: Env, ws: string, adding: number, auto = false): Promise<string | null> {
  if (auto) {
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM media WHERE workspace_id = ? AND auto = 1').bind(ws).first<{ n: number }>();
    if ((n?.n ?? 0) >= MAX_AUTO_FILES) return `Automations have ${MAX_AUTO_FILES} images waiting. Older ones go after 3 days.`;
  }
  // Studio's library: automation images don't count toward its file limit.
  const mine = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM media WHERE workspace_id = ? AND auto = 0').bind(ws).first<{ n: number; b: number }>();
  if (!auto && (mine?.n ?? 0) >= MAX_FILES) return `Limit is ${MAX_FILES} images. Delete old ones.`;
  if ((mine?.b ?? 0) + adding > MAX_WS_BYTES) return 'Image storage is full. Delete old ones.';
  if (adding > 0) {
    const all = await env.DB.prepare('SELECT COALESCE(SUM(size), 0) AS b FROM media').first<{ b: number }>();
    if ((all?.b ?? 0) + adding > MAX_TOTAL_BYTES) return 'Storage is full right now. Try a stock image instead.';
  }
  return null;
}

async function storeBlob(env: Env, ws: string, kind: string, bytes: Uint8Array, mime: string, alt: string, auto = false) {
  const id = newId('md');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO media (id, workspace_id, kind, mime, size, alt, auto, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, ws, kind, mime, bytes.byteLength, alt, auto ? 1 : 0, now()),
    env.DB.prepare('INSERT INTO media_blob (media_id, data) VALUES (?, ?)').bind(id, bytes),
  ]);
  return (await env.DB.prepare(`SELECT ${COLS} FROM media WHERE id = ?`).bind(id).first<MediaRow>())!;
}

media.get('/media', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${COLS} FROM media WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ${MAX_FILES + MAX_AUTO_FILES}`).bind(c.var.workspaceId).all<MediaRow>();
  return c.json({ media: results.map(mediaOut) });
});

media.post('/media/stock', async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  const img = body?.image as Partial<StockImage> | undefined;
  if (!img || !isStock(img.provider) || !available(c.env, img.provider)) return c.json({ error: 'Pick an image.' }, 400);
  const p = img.provider;
  const full = typeof img.full === 'string' ? img.full : '';
  const thumb = typeof img.thumb === 'string' ? img.thumb : full;
  if (!stockHostAllowed(p, full) || !stockHostAllowed(p, thumb)) return c.json({ error: 'That image address is not allowed.' }, 400);
  const quota = await checkQuota(c.env, c.var.workspaceId, 0);
  if (quota) return c.json({ error: quota }, 400);
  const safeLink = (u: unknown) => (typeof u === 'string' && /^https:\/\//.test(u) && u.length < 600 ? u : null);
  const license = str(img.license, 60) || 'See source';
  const attribution = attributionLine({ creator: str(img.creator, 120) || undefined, license, provider: p });
  const id = newId('md');
  await c.env.DB.prepare(
    "INSERT INTO media (id, workspace_id, kind, url, thumb, alt, provider, attribution, license_url, source_url, created_at) VALUES (?, ?, 'stock', ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, c.var.workspaceId, full, thumb, str(img.title, 200), p, attribution, safeLink(img.licenseUrl), safeLink(img.sourceUrl), now()).run();
  // Unsplash asks apps to report each use. Only their own API host is ever called.
  const key = stockKey(c.env, p);
  if (p === 'unsplash' && key && typeof img.downloadLocation === 'string' && img.downloadLocation.startsWith('https://api.unsplash.com/')) {
    c.executionCtx.waitUntil?.(fetch(img.downloadLocation, { headers: { authorization: `Client-ID ${key}` } }).then(() => undefined, () => undefined));
  }
  return c.json(mediaOut((await c.env.DB.prepare(`SELECT ${COLS} FROM media WHERE id = ?`).bind(id).first<MediaRow>())!), 201);
});

media.post('/media/upload', async (c) => {
  const kind = c.req.query('kind') ?? 'upload';
  if (!KINDS.has(kind)) return c.json({ error: 'Unknown image type.' }, 400);
  if (!(await allow(c.env, `upload:${c.var.workspaceId}`, 30, 600_000))) return c.json({ error: 'Too many uploads. Try again soon.' }, 429);
  if (Number(c.req.header('content-length') ?? 0) > MAX_FILE) return c.json({ error: 'Image is too large (max 1.5 MB).' }, 413);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await c.req.arrayBuffer());
  } catch {
    return c.json({ error: 'Image is too large (max 1.5 MB).' }, 413); // body limit hit while streaming
  }
  if (bytes.byteLength > MAX_FILE) return c.json({ error: 'Image is too large (max 1.5 MB).' }, 413);
  const mime = sniffImage(bytes);
  if (!mime) return c.json({ error: 'Use a PNG, JPEG, WebP or GIF image.' }, 400);
  const quota = await checkQuota(c.env, c.var.workspaceId, bytes.byteLength);
  if (quota) return c.json({ error: quota }, 400);
  const row = await storeBlob(c.env, c.var.workspaceId, kind, bytes, mime, str(c.req.query('alt'), 200));
  return c.json(mediaOut(row), 201);
});

media.post('/media/generate', async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  const prompt = PROMPT_BY_ID.get(str(body?.promptId, 60));
  const subject = str(body?.subject, 400);
  const aspect: Aspect = ASPECTS.has(body?.aspect) ? body.aspect : prompt?.aspect ?? 'square';
  if (!prompt) return c.json({ error: 'Pick a style.' }, 400);
  if (subject.length < 2) return c.json({ error: 'Say what the image should show.' }, 400);
  const r = await makeAiImage(c.env, c.var.workspaceId, prompt, subject, aspect);
  return 'error' in r ? c.json({ error: r.error }, r.status) : c.json(mediaOut(r.row), 201);
});

/** The style automations use when a rule asks for an image. */
export const AUTO_IMAGE_STYLE = 'editorial-photo';

/**
 * Draws one image with the workspace's Images chain and stores it. Used by Studio and by automation rules.
 * Errors come back as a value (status + message), never thrown.
 */
export async function makeAiImage(env: Env, ws: string, prompt: ImagePrompt | string, subject: string, aspect?: Aspect, opts: { auto?: boolean } = {}):
  Promise<{ row: MediaRow } | { error: string; status: 400 | 429 | 502 }> {
  const style = typeof prompt === 'string' ? PROMPT_BY_ID.get(prompt) : prompt;
  if (!style) return { error: 'Pick a style.', status: 400 };
  // Automations draw only with the user's own image keys, never with Quilark free.
  const chain = (await loadChain(env, ws, 'image')).filter((l) => !opts.auto || l.keyId !== PLATFORM_KEY);
  if (!chain.length) return { error: opts.auto ? 'Set an image model with your own key in Models.' : 'Set an image model in Models first.', status: 400 };
  const quota = await checkQuota(env, ws, MAX_FILE, opts.auto);
  if (quota) return { error: quota, status: 400 };
  if (!(await allow(env, `img:${ws}`, 10, 600_000))) return { error: 'Too many images. Try again in a few minutes.', status: 429 };
  const text = buildImagePrompt(style, subject);
  const shape: Aspect = aspect ?? style.aspect ?? 'square';
  const failures: string[] = [];
  for (const link of chain) {
    try {
      const out = link.image ? await link.image(text, shape) : await generateImage(link.cfg, { model: link.model, prompt: text, aspect: shape });
      await recordUsage(env, ws, link.keyId);
      if (out.bytes.byteLength > MAX_FILE) { failures.push(`${link.label ?? link.cfg.provider}: image too large`); continue; }
      return { row: await storeBlob(env, ws, 'ai', out.bytes, out.mime, subject.slice(0, 200), opts.auto) };
    } catch (e) {
      // ProviderError messages are already redacted against the key.
      failures.push(`${link.label ?? link.cfg.provider}/${link.model}: ${e instanceof ProviderError ? e.message : 'failed'}`);
    }
  }
  return { error: `All image models failed. ${failures.join('; ')}`.slice(0, 600), status: 502 };
}

media.get('/media/:id/file', async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT m.mime, b.data FROM media m JOIN media_blob b ON b.media_id = m.id WHERE m.id = ? AND m.workspace_id = ?",
  ).bind(c.req.param('id'), c.var.workspaceId).first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!row) return c.json({ error: 'Not found' }, 404);
  const data = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data);
  // Re-sniff on the way out: the stored type must match the bytes.
  const mime = sniffImage(data);
  if (!mime) return c.json({ error: 'Not found' }, 404);
  return c.body(data, 200, {
    'content-type': mime,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=86400',
    'content-disposition': 'inline',
  });
});

media.delete('/media/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM media WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return res.meta.changes ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
});

/** Files older than 30 days go, unless a scheduled post still needs them. */
/** Automation images go after 3 days unless a queued post or a draft waiting for approval still uses them. */
export async function pruneAutoMedia(env: Env) {
  await env.DB.prepare(
    `DELETE FROM media WHERE auto = 1 AND created_at < ? AND id NOT IN (
       SELECT m.id FROM media m JOIN post p ON p.workspace_id = m.workspace_id AND p.status IN ('queued', 'sending') AND instr(p.media_json, m.id) > 0
       WHERE m.auto = 1
       UNION
       SELECT m.id FROM media m JOIN automation_run r ON r.workspace_id = m.workspace_id AND r.status IN ('pending', 'drafting', 'awaiting')
         JOIN draft d ON d.id = r.draft_id AND instr(d.media_json, m.id) > 0
       WHERE m.auto = 1
     )`,
  ).bind(now() - AUTO_KEEP_MS).run();
}

export async function pruneOldMedia(env: Env) {
  const cutoff = now() - 30 * 86_400_000;
  await env.DB.prepare(
    `DELETE FROM media WHERE created_at < ? AND id NOT IN (
       SELECT m.id FROM media m JOIN draft d ON d.workspace_id = m.workspace_id AND d.status = 'scheduled' AND instr(d.media_json, m.id) > 0
     )`,
  ).bind(cutoff).run();
}
