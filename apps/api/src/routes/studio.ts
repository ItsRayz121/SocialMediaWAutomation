import { Hono } from 'hono';
import {
  buildDraftRequest, buildRewriteRequest, copiedPhrases, isPlatform, linkOnOwnLine, lintText, parseKeywords, ProviderError, runWithFallback, voiceUsesEmoji,
  type PlatformId, type PromptTemplate,
} from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import library from '../../../../catalog/prompts/text.json';
import { loadChain } from '../data/chains';
import { recordUsage } from '../data/usage';
import { allow } from '../data/rate-limit';
import { getVoice } from './voices';
import { newId, now } from '../ids';

export const studio = new Hono<AppEnv>();

const LIBRARY: PromptTemplate[] = (library as PromptTemplate[]).map((p) => ({ ...p, builtIn: true, baseId: null }));
const LIB_BY_ID = new Map(LIBRARY.map((p) => [p.id, p]));
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// ---------- Prompts ----------

interface PromptRow { id: string; base_id: string | null; name: string; goal: string; platforms_json: string; system: string; template: string; updated_at: number }
const promptOut = (r: PromptRow): PromptTemplate & { updatedAt: number } => ({
  id: r.id, baseId: r.base_id, name: r.name, goal: r.goal, platforms: JSON.parse(r.platforms_json), system: r.system, template: r.template, builtIn: false, updatedAt: r.updated_at,
});

function validatePrompt(body: any, partial: boolean): { ok: true; v: Partial<PromptRow> } | { ok: false; error: string } {
  const v: Partial<PromptRow> = {};
  if (!partial || 'name' in body) {
    v.name = str(body?.name, 80);
    if (!v.name) return { ok: false, error: 'Name is required.' };
  }
  if (!partial || 'template' in body) {
    if (typeof body?.template !== 'string' || !body.template.trim() || body.template.length > 8000) return { ok: false, error: 'Template is required (max 8000).' };
    v.template = body.template.trim();
  }
  if (!partial || 'system' in body) {
    if (typeof (body?.system ?? '') !== 'string' || (body?.system ?? '').length > 4000) return { ok: false, error: 'Role is too long.' };
    v.system = String(body?.system ?? '').trim();
  }
  if (!partial || 'goal' in body) v.goal = str(body?.goal, 200);
  if (!partial || 'platforms' in body) {
    const pl = Array.isArray(body?.platforms) ? body.platforms : ['any'];
    if (!pl.length || pl.length > 16 || !pl.every((x: unknown) => x === 'any' || isPlatform(x))) return { ok: false, error: 'Unknown platform.' };
    v.platforms_json = JSON.stringify(pl);
  }
  return { ok: true, v };
}

async function ownPrompt(env: Env, ws: string, id: string) {
  return env.DB.prepare('SELECT * FROM prompt WHERE id = ? AND workspace_id = ?').bind(id, ws).first<PromptRow>();
}

export async function resolvePrompt(env: Env, ws: string, id: string): Promise<PromptTemplate | null> {
  const lib = LIB_BY_ID.get(id);
  if (lib) return lib;
  const row = await ownPrompt(env, ws, id);
  return row ? promptOut(row) : null;
}

studio.get('/prompts', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM prompt WHERE workspace_id = ? ORDER BY updated_at DESC').bind(c.var.workspaceId).all<PromptRow>();
  return c.json({ library: LIBRARY, mine: results.map(promptOut) });
});

studio.post('/prompts', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const r = validatePrompt(body, false);
  if (!r.ok) return c.json({ error: r.error }, 400);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM prompt WHERE workspace_id = ?').bind(c.var.workspaceId).first<{ n: number }>();
  if ((count?.n ?? 0) >= 100) return c.json({ error: 'Limit is 100 prompts.' }, 400);
  const id = newId('pr');
  const t = now();
  const baseId = typeof body?.baseId === 'string' && LIB_BY_ID.has(body.baseId) ? body.baseId : null;
  await c.env.DB.prepare(
    'INSERT INTO prompt (id, workspace_id, base_id, name, goal, platforms_json, system, template, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, c.var.workspaceId, baseId, r.v.name!, r.v.goal!, r.v.platforms_json!, r.v.system!, r.v.template!, t, t).run();
  return c.json(promptOut((await ownPrompt(c.env, c.var.workspaceId, id))!), 201);
});

studio.patch('/prompts/:id', async (c) => {
  const row = await ownPrompt(c.env, c.var.workspaceId, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const r = validatePrompt((await c.req.json().catch(() => ({}))) ?? {}, true);
  if (!r.ok) return c.json({ error: r.error }, 400);
  const m = { ...row, ...r.v };
  await c.env.DB.prepare('UPDATE prompt SET name = ?, goal = ?, platforms_json = ?, system = ?, template = ?, updated_at = ? WHERE id = ?')
    .bind(m.name, m.goal, m.platforms_json, m.system, m.template, now(), row.id).run();
  return c.json(promptOut((await ownPrompt(c.env, c.var.workspaceId, row.id))!));
});

studio.delete('/prompts/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM prompt WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return res.meta.changes ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
});

// ---------- Style ----------

interface Style { houseStyle: string; banned: string[]; tone: string; audience: string }

export async function getStyle(env: Env, ws: string): Promise<Style> {
  const r = await env.DB.prepare('SELECT * FROM style WHERE workspace_id = ?').bind(ws).first<any>();
  return r ? { houseStyle: r.house_style, banned: JSON.parse(r.banned_json), tone: r.tone, audience: r.audience } : { houseStyle: '', banned: [], tone: '', audience: '' };
}

studio.get('/style', async (c) => c.json(await getStyle(c.env, c.var.workspaceId)));

studio.put('/style', async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  const s: Style = {
    houseStyle: str(body?.houseStyle, 2000),
    banned: parseKeywords(body?.banned).concat().slice(0, 100),
    tone: str(body?.tone, 80),
    audience: str(body?.audience, 120),
  };
  await c.env.DB.prepare(
    `INSERT INTO style (workspace_id, house_style, banned_json, tone, audience, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id) DO UPDATE SET house_style = excluded.house_style, banned_json = excluded.banned_json, tone = excluded.tone, audience = excluded.audience, updated_at = excluded.updated_at`,
  ).bind(c.var.workspaceId, s.houseStyle, JSON.stringify(s.banned), s.tone, s.audience, now()).run();
  return c.json(s);
});

// ---------- Drafts ----------

interface DraftRow {
  id: string; item_id: string | null; title: string; source_title: string | null; source_url: string | null; source_summary: string | null;
  prompt_id: string | null; platforms_json: string; variants_json: string; notes: string; revision: number; status: string; created_at: number; updated_at: number; media_json: string;
}
const draftOut = (r: DraftRow) => ({
  id: r.id, itemId: r.item_id, title: r.title, sourceTitle: r.source_title, sourceUrl: r.source_url, sourceSummary: r.source_summary,
  promptId: r.prompt_id, platforms: JSON.parse(r.platforms_json) as PlatformId[], variants: JSON.parse(r.variants_json) as Record<string, string>,
  media: JSON.parse(r.media_json ?? '[]') as string[], notes: r.notes, revision: r.revision, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at,
});

async function getDraft(env: Env, ws: string, id: string) {
  return env.DB.prepare('SELECT * FROM draft WHERE id = ? AND workspace_id = ?').bind(id, ws).first<DraftRow>();
}

studio.get('/drafts', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM draft WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 50').bind(c.var.workspaceId).all<DraftRow>();
  return c.json({
    drafts: results.map((r) => {
      const d = draftOut(r);
      const first = d.platforms.map((p) => d.variants[p]).find((t) => t?.trim()) ?? '';
      return { id: d.id, title: d.title, platforms: d.platforms, status: d.status, updatedAt: d.updatedAt, preview: first.slice(0, 140) };
    }),
  });
});

studio.post('/drafts', async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  const t = now();
  const ws = c.var.workspaceId;
  let item: { id: string; title: string; url: string; summary: string } | null = null;
  if (typeof body?.itemId === 'string') {
    item = await c.env.DB.prepare(
      'SELECT i.id, i.title, i.url, i.summary FROM item i JOIN workspace_source s ON s.source_id = i.source_id AND s.workspace_id = ? WHERE i.id = ?',
    ).bind(ws, body.itemId).first();
    if (!item) return c.json({ error: 'Not found' }, 404);
    const existing = await c.env.DB.prepare('SELECT * FROM draft WHERE workspace_id = ? AND item_id = ? ORDER BY created_at DESC LIMIT 1').bind(ws, item.id).first<DraftRow>();
    if (existing) return c.json(draftOut(existing), 200);
  }
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM draft WHERE workspace_id = ?').bind(ws).first<{ n: number }>();
  if ((count?.n ?? 0) >= 1000) return c.json({ error: 'Limit is 1000 drafts. Delete old ones.' }, 400);
  const id = newId('dr');
  const stmts = [c.env.DB.prepare(
    'INSERT INTO draft (id, workspace_id, item_id, title, source_title, source_url, source_summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, ws, item?.id ?? null, item?.title.slice(0, 200) ?? 'Untitled', item?.title ?? null, item?.url ?? null, item?.summary ?? null, t, t)];
  if (item) {
    stmts.push(c.env.DB.prepare(
      `INSERT INTO item_state (workspace_id, item_id, state, updated_at) VALUES (?, ?, 'drafted', ?)
       ON CONFLICT(workspace_id, item_id) DO UPDATE SET state = 'drafted', updated_at = excluded.updated_at`,
    ).bind(ws, item.id, t));
  }
  await c.env.DB.batch(stmts);
  return c.json(draftOut((await getDraft(c.env, ws, id))!), 201);
});

studio.get('/drafts/:id', async (c) => {
  const d = await getDraft(c.env, c.var.workspaceId, c.req.param('id'));
  return d ? c.json(draftOut(d)) : c.json({ error: 'Not found' }, 404);
});

studio.patch('/drafts/:id', async (c) => {
  const d = await getDraft(c.env, c.var.workspaceId, c.req.param('id'));
  if (!d) return c.json({ error: 'Not found' }, 404);
  const body: any = await c.req.json().catch(() => ({}));
  if (body?.revision !== d.revision) return c.json({ error: 'Changed elsewhere. Reloaded the latest version.', draft: draftOut(d) }, 409);
  let platforms = d.platforms_json;
  if ('platforms' in body) {
    if (!Array.isArray(body.platforms) || body.platforms.length > 16 || !body.platforms.every(isPlatform)) return c.json({ error: 'Unknown platform.' }, 400);
    platforms = JSON.stringify([...new Set(body.platforms)]);
  }
  let variants = d.variants_json;
  if ('variants' in body) {
    const v = body.variants;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return c.json({ error: 'Bad variants.' }, 400);
    const clean: Record<string, string> = {};
    for (const [k, t] of Object.entries(v)) {
      if (!isPlatform(k) || typeof t !== 'string') return c.json({ error: 'Bad variants.' }, 400);
      if (t.length > 20000) return c.json({ error: 'Text is too long (max 20000).' }, 400);
      clean[k] = t;
    }
    variants = JSON.stringify(clean);
  }
  let media = d.media_json;
  if ('media' in body) {
    const ids = Array.isArray(body.media) ? [...new Set(body.media)] : null;
    if (!ids || ids.length > 4 || !ids.every((x) => typeof x === 'string' && x.length <= 40)) return c.json({ error: 'Up to 4 images.' }, 400);
    if (ids.length) {
      const { results } = await c.env.DB.prepare(`SELECT id FROM media WHERE workspace_id = ? AND id IN (${ids.map(() => '?').join(',')})`)
        .bind(c.var.workspaceId, ...ids).all<{ id: string }>();
      if (results.length !== ids.length) return c.json({ error: 'Image not found.' }, 400);
    }
    media = JSON.stringify(ids);
  }
  const title = 'title' in body ? str(body.title, 200) || 'Untitled' : d.title;
  const notes = 'notes' in body ? str(body.notes, 4000) : d.notes;
  const promptId = 'promptId' in body ? str(body.promptId, 80) || null : d.prompt_id;
  const res = await c.env.DB.prepare(
    'UPDATE draft SET title = ?, platforms_json = ?, variants_json = ?, notes = ?, prompt_id = ?, media_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
  ).bind(title, platforms, variants, notes, promptId, media, now(), d.id, d.revision).run();
  const fresh = (await getDraft(c.env, c.var.workspaceId, d.id))!;
  if (!res.meta.changes) return c.json({ error: 'Changed elsewhere. Reloaded the latest version.', draft: draftOut(fresh) }, 409);
  return c.json(draftOut(fresh));
});

studio.delete('/drafts/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM draft WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return res.meta.changes ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
});

function aiError(e: unknown) {
  if (e instanceof ProviderError) return { body: { error: e.message }, status: (e.status === 400 ? 400 : 502) as 400 | 502 };
  return { body: { error: 'Generation failed.' }, status: 502 as const };
}

studio.post('/drafts/:id/generate', async (c) => {
  const d = await getDraft(c.env, c.var.workspaceId, c.req.param('id'));
  if (!d) return c.json({ error: 'Not found' }, 404);
  const body: any = await c.req.json().catch(() => ({}));
  if (!isPlatform(body?.platform)) return c.json({ error: 'Pick a platform.' }, 400);
  const prompt = await resolvePrompt(c.env, c.var.workspaceId, str(body?.promptId, 80));
  if (!prompt) return c.json({ error: 'Pick a prompt.' }, 400);
  if (!(await allow(c.env, `gen:${c.var.workspaceId}`, 20, 60_000))) return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
  const style = await getStyle(c.env, c.var.workspaceId);
  const voice = await getVoice(c.env, c.var.workspaceId, str(body?.voiceId, 80) || null);
  const req = buildDraftRequest({
    voice, prompt, platform: body.platform, tone: str(body?.tone, 80) || style.tone, audience: style.audience, houseStyle: style.houseStyle,
    item: d.source_title ? { title: d.source_title, summary: d.source_summary ?? '', url: d.source_url ?? '' } : undefined,
    extra: str(body?.extra, 2000) || d.notes,
  });
  try {
    const out = await runWithFallback(await loadChain(c.env, c.var.workspaceId, 'draft'), req);
    await recordUsage(c.env, c.var.workspaceId, out.used.keyId, out.usage);
    return c.json({ text: linkOnOwnLine(body.platform, out.text), used: out.used, failures: out.failures.map(({ provider, model, status, error }) => ({ provider, model, status, error })) });
  } catch (e) {
    const r = aiError(e);
    return c.json(r.body, r.status);
  }
});

studio.post('/drafts/:id/rewrite', async (c) => {
  const d = await getDraft(c.env, c.var.workspaceId, c.req.param('id'));
  if (!d) return c.json({ error: 'Not found' }, 404);
  const body: any = await c.req.json().catch(() => ({}));
  if (!isPlatform(body?.platform)) return c.json({ error: 'Pick a platform.' }, 400);
  const text = typeof body?.text === 'string' ? body.text : '';
  if (!text.trim() || text.length > 20000) return c.json({ error: 'Nothing to rewrite.' }, 400);
  if (!(await allow(c.env, `gen:${c.var.workspaceId}`, 20, 60_000))) return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
  const style = await getStyle(c.env, c.var.workspaceId);
  const voice = await getVoice(c.env, c.var.workspaceId, str(body?.voiceId, 80) || null);
  const opts = { platform: body.platform, banned: style.banned, allowEmoji: voiceUsesEmoji(voice) };
  const before = lintText(text, opts);
  const chain = await loadChain(c.env, c.var.workspaceId, 'unslop'); // falls back to Write's chain
  try {
    const out = await runWithFallback(chain, buildRewriteRequest({ text, lint: before, copied: copiedPhrases(text, { title: d.source_title, summary: d.source_summary }), platform: body.platform, houseStyle: style.houseStyle, voice }));
    await recordUsage(c.env, c.var.workspaceId, out.used.keyId, out.usage);
    const rewritten = linkOnOwnLine(body.platform, out.text);
    const after = lintText(rewritten, opts);
    return c.json({ text: rewritten, used: out.used, before: before.score, after: after.score });
  } catch (e) {
    const r = aiError(e);
    return c.json(r.body, r.status);
  }
});
