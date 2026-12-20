import { Hono, type Context } from 'hono';
import { verifyIngest } from '@autopilot/core';
import type { AppEnv } from '../env';
import { pruneOldItems, recordResult } from '../data/sources';
import { pruneAutoMedia, pruneOldMedia } from './media';
import { now } from '../ids';

// Machine-to-machine endpoint for the GitHub Actions fetcher. HMAC-signed, no cookies.
export const ingest = new Hono<AppEnv>();

async function verified(c: Context<AppEnv>, body: string) {
  const secret = c.env.INGEST_SECRET;
  if (!secret) return false;
  return verifyIngest(secret, c.req.header('x-ingest-timestamp'), c.req.method, new URL(c.req.url).pathname, body, c.req.header('x-ingest-signature'));
}

ingest.get('/due', async (c) => {
  if (!(await verified(c, ''))) return c.json({ error: 'Unauthorized' }, 401);
  const t = now();
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.url, s.kind, s.api, s.etag, s.last_modified AS lastModified FROM source s
     WHERE s.owner_workspace_id IS NULL
       AND EXISTS (SELECT 1 FROM workspace_source ws WHERE ws.source_id = s.id AND ws.enabled = 1)
       AND (s.last_fetched_at IS NULL OR s.last_fetched_at < ?)
       AND (s.fail_count < 5 OR s.last_fetched_at < ?)
     ORDER BY s.last_fetched_at IS NOT NULL, s.last_fetched_at LIMIT 400`,
  ).bind(t - 50 * 60_000, t - 6 * 3600_000).all();
  return c.json({ sources: results });
});

ingest.post('/', async (c) => {
  const raw = await c.req.text();
  if (!(await verified(c, raw))) return c.json({ error: 'Unauthorized' }, 401);
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: 'Bad JSON' }, 400);
  }
  const results = Array.isArray(body?.results) ? body.results.slice(0, 50) : [];
  let accepted = 0;
  let added = 0;
  for (const r of results) {
    if (typeof r?.sourceId !== 'string') continue;
    // Only shared public sources can be fed by the fetcher, never a workspace's private one.
    const src = await c.env.DB.prepare('SELECT id FROM source WHERE id = ? AND owner_workspace_id IS NULL').bind(r.sourceId).first();
    if (!src) continue;
    accepted++;
    added += await recordResult(c.env, r.sourceId, {
      ok: !!r.ok,
      error: typeof r.error === 'string' ? r.error : undefined,
      etag: typeof r.etag === 'string' ? r.etag.slice(0, 200) : undefined,
      lastModified: typeof r.lastModified === 'string' ? r.lastModified.slice(0, 100) : undefined,
      items: Array.isArray(r.items) ? r.items : [],
    });
  }
  await pruneOldItems(c.env);
  await pruneOldMedia(c.env);
  await pruneAutoMedia(c.env);
  return c.json({ accepted, added });
});
