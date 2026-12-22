import { Hono } from 'hono';
import { buildStyleRequest, ProviderError, runWithFallback, splitExamples, VOICE_LIMITS, type Voice } from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import { loadChain } from '../data/chains';
import { allow } from '../data/rate-limit';
import { recordUsage } from '../data/usage';
import { newId, now } from '../ids';

/** Copy a style: read a style from pasted posts, keep it, pick it per automation or in Studio. */
export const voices = new Hono<AppEnv>();

interface VoiceRow { id: string; workspace_id: string; name: string; card: string; examples_json: string; created_at: number; updated_at: number }
const voiceOut = (r: VoiceRow) => ({ id: r.id, name: r.name, card: r.card, examples: JSON.parse(r.examples_json) as string[], createdAt: r.created_at });
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A workspace's style by id, for drafting. null for none, or one that isn't this workspace's. */
export async function getVoice(env: Env, ws: string, id: string | null | undefined): Promise<Voice | null> {
  if (!id) return null;
  const r = await env.DB.prepare('SELECT name, card, examples_json FROM voice WHERE id = ? AND workspace_id = ?').bind(id, ws)
    .first<Pick<VoiceRow, 'name' | 'card' | 'examples_json'>>();
  return r ? { name: r.name, card: r.card, examples: JSON.parse(r.examples_json) } : null;
}

voices.get('/voices', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM voice WHERE workspace_id = ? ORDER BY created_at').bind(c.var.workspaceId).all<VoiceRow>();
  return c.json({ voices: results.map(voiceOut) });
});

// Reads the style of pasted posts with the user's Write model. Nothing is saved yet.
voices.post('/voices/read', async (c) => {
  const ws = c.var.workspaceId;
  const body: any = await c.req.json().catch(() => ({}));
  const examples = splitExamples(typeof body?.text === 'string' ? body.text.slice(0, 40_000) : '');
  if (examples.length < VOICE_LIMITS.minExamples) return c.json({ error: `Paste at least ${VOICE_LIMITS.minExamples} posts, with an empty line between them.` }, 400);
  if (!(await allow(c.env, `gen:${ws}`, 20, 60_000)) || !(await allow(c.env, `voiceread:${ws}`, 10, 60 * 60_000))) {
    return c.json({ error: 'Too many tries. Try again later.' }, 429);
  }
  try {
    const out = await runWithFallback(await loadChain(c.env, ws, 'draft'), buildStyleRequest(examples));
    await recordUsage(c.env, ws, out.used.keyId, out.usage);
    const card = out.text.trim().slice(0, VOICE_LIMITS.card);
    if (!card) return c.json({ error: 'The AI returned nothing. Try again.' }, 502);
    return c.json({ examples, card });
  } catch (e) {
    return c.json({ error: e instanceof ProviderError ? e.message : 'Could not read the style.' }, e instanceof ProviderError && e.status === 400 ? 400 : 502);
  }
});

function validate(body: any): { ok: true; name: string; card: string } | { ok: false; error: string } {
  const name = str(body?.name, VOICE_LIMITS.name);
  const card = str(body?.card, VOICE_LIMITS.card);
  if (!name) return { ok: false, error: 'Give the style a name.' };
  if (card.length < 20) return { ok: false, error: 'The style card is empty.' };
  return { ok: true, name, card };
}

voices.post('/voices', async (c) => {
  const ws = c.var.workspaceId;
  const body: any = await c.req.json().catch(() => ({}));
  const v = validate(body);
  if (!v.ok) return c.json({ error: v.error }, 400);
  // Saved examples come from the same splitter, so a request can't store anything longer or stranger.
  const examples = splitExamples(Array.isArray(body?.examples) ? body.examples.filter((x: unknown) => typeof x === 'string').join('\n\n') : '');
  if (examples.length < VOICE_LIMITS.minExamples) return c.json({ error: `Paste at least ${VOICE_LIMITS.minExamples} posts.` }, 400);
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM voice WHERE workspace_id = ?').bind(ws).first<{ n: number }>();
  if ((n?.n ?? 0) >= VOICE_LIMITS.perWorkspace) return c.json({ error: `Limit is ${VOICE_LIMITS.perWorkspace} styles.` }, 400);
  const id = newId('vo');
  const t = now();
  await c.env.DB.prepare('INSERT INTO voice (id, workspace_id, name, card, examples_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ws, v.name, v.card, JSON.stringify(examples), t, t).run();
  return c.json(voiceOut((await c.env.DB.prepare('SELECT * FROM voice WHERE id = ?').bind(id).first<VoiceRow>())!), 201);
});

voices.put('/voices/:id', async (c) => {
  const v = validate(await c.req.json().catch(() => ({})));
  if (!v.ok) return c.json({ error: v.error }, 400);
  const r = await c.env.DB.prepare('UPDATE voice SET name = ?, card = ?, updated_at = ? WHERE id = ? AND workspace_id = ? RETURNING *')
    .bind(v.name, v.card, now(), c.req.param('id'), c.var.workspaceId).first<VoiceRow>();
  return r ? c.json(voiceOut(r)) : c.json({ error: 'Not found' }, 404);
});

voices.delete('/voices/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM voice WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return res.meta.changes ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
});
