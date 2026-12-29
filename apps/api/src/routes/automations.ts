import { Hono } from 'hono';
import { validateRule, type RuleInput } from '@autopilot/core';
import type { AppEnv, Env } from '../env';
import {
  approveRun, closeRunMessage, dropHeld, nextTimes, regenerateRun, ruleOut, runOut, runStory, skipRun, type Decision, type RuleRow, type RunRow,
} from '../data/automation';
import { flowOf } from '../data/flow';
import { allow } from '../data/rate-limit';
import { newId, now } from '../ids';
import { resolvePrompt } from './studio';

export const automations = new Hono<AppEnv>();

const MAX_RULES = 10;

async function checkRefs(env: Env, ws: string, r: RuleInput): Promise<string | null> {
  const count = async (table: string, ids: string[]) => ids.length
    ? (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(ws, ...ids).first<{ n: number }>())?.n ?? 0
    : 0;
  if ((await count('channel', r.channelIds)) !== r.channelIds.length) return 'Channel not found.';
  if ((await count('workspace_source', r.sourceIds)) !== r.sourceIds.length) return 'Source not found.';
  if (!(await resolvePrompt(env, ws, r.promptId))) return 'Prompt not found.';
  if (r.voiceId && !(await env.DB.prepare('SELECT 1 FROM voice WHERE id = ? AND workspace_id = ?').bind(r.voiceId, ws).first())) return 'Style not found.';
  return null;
}

const getRule = (env: Env, ws: string, id: string) => env.DB.prepare('SELECT * FROM rule WHERE id = ? AND workspace_id = ?').bind(id, ws).first<RuleRow>();

automations.get('/automations', async (c) => {
  const ws = c.var.workspaceId;
  const { results: rules } = await c.env.DB.prepare('SELECT * FROM rule WHERE workspace_id = ? ORDER BY created_at').bind(ws).all<RuleRow>();
  const { results: runs } = await c.env.DB.prepare(
    `SELECT r.*, u.name AS rule_name FROM automation_run r JOIN rule u ON u.id = r.rule_id
     WHERE r.workspace_id = ? ORDER BY r.status = 'awaiting' DESC, r.created_at DESC LIMIT 60`,
  ).bind(ws).all<RunRow & { rule_name: string }>();
  const next = await nextTimes(c.env, ws, rules);
  return c.json({ rules: rules.map((r) => ({ ...ruleOut(r), nextAt: next.get(r.id) ?? null })), runs: runs.map(runOut) });
});

automations.post('/automations', async (c) => {
  const ws = c.var.workspaceId;
  const v = validateRule(await c.req.json().catch(() => ({})));
  if (!v.ok) return c.json({ error: v.error }, 400);
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM rule WHERE workspace_id = ?').bind(ws).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_RULES) return c.json({ error: `Limit is ${MAX_RULES} rules.` }, 400);
  const refErr = await checkRefs(c.env, ws, v.rule);
  if (refErr) return c.json({ error: refErr }, 400);
  const r = v.rule;
  const id = newId('ru');
  const t = now();
  // last_scan_at = now: a new rule only reacts to items that arrive from here on, never to the backlog.
  await c.env.DB.prepare(
    `INSERT INTO rule (id, workspace_id, name, enabled, source_ids_json, include_json, exclude_json, prompt_id, channel_ids_json, mode, daily_cap,
       quiet_start, quiet_end, tz, max_slop, unslop, image, image_from, voice_id, instant, last_scan_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, ws, r.name, r.enabled ? 1 : 0, JSON.stringify(r.sourceIds), JSON.stringify(r.include), JSON.stringify(r.exclude), r.promptId,
    JSON.stringify(r.channelIds), r.mode, r.dailyCap, r.quiet?.start ?? null, r.quiet?.end ?? null, r.tz, r.maxSlop, r.unslop ? 1 : 0, r.image ? 1 : 0, r.imageFrom, r.voiceId, r.instant ? 1 : 0, t, t, t).run();
  return c.json(ruleOut((await getRule(c.env, ws, id))!), 201);
});

automations.put('/automations/:id', async (c) => {
  const ws = c.var.workspaceId;
  const row = await getRule(c.env, ws, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const v = validateRule(await c.req.json().catch(() => ({})));
  if (!v.ok) return c.json({ error: v.error }, 400);
  const refErr = await checkRefs(c.env, ws, v.rule);
  if (refErr) return c.json({ error: refErr }, 400);
  const r = v.rule;
  const t = now();
  const turningOn = r.enabled && !row.enabled;
  await c.env.DB.prepare(
    `UPDATE rule SET name = ?, enabled = ?, source_ids_json = ?, include_json = ?, exclude_json = ?, prompt_id = ?, channel_ids_json = ?, mode = ?,
       daily_cap = ?, quiet_start = ?, quiet_end = ?, tz = ?, max_slop = ?, unslop = ?, image = ?, image_from = ?, voice_id = ?, instant = ?, fail_count = CASE WHEN ? THEN 0 ELSE fail_count END,
       paused_reason = CASE WHEN ? THEN NULL ELSE paused_reason END, last_scan_at = CASE WHEN ? THEN ? ELSE last_scan_at END, updated_at = ?
     WHERE id = ?`,
  ).bind(r.name, r.enabled ? 1 : 0, JSON.stringify(r.sourceIds), JSON.stringify(r.include), JSON.stringify(r.exclude), r.promptId, JSON.stringify(r.channelIds),
    r.mode, r.dailyCap, r.quiet?.start ?? null, r.quiet?.end ?? null, r.tz, r.maxSlop, r.unslop ? 1 : 0, r.image ? 1 : 0, r.imageFrom, r.voiceId, r.instant ? 1 : 0, turningOn ? 1 : 0, turningOn ? 1 : 0, turningOn ? 1 : 0, t, t, row.id).run();
  if (r.instant && !row.instant) await dropHeld(c.env, row.id).run();
  return c.json(ruleOut((await getRule(c.env, ws, row.id))!));
});

// The switch. Turning off always works (even if a channel or prompt was deleted); turning on checks the rule first.
automations.post('/automations/:id/enabled', async (c) => {
  const ws = c.var.workspaceId;
  const row = await getRule(c.env, ws, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const body: any = await c.req.json().catch(() => ({}));
  const on = body?.enabled === true;
  if (on) {
    const refErr = await checkRefs(c.env, ws, ruleOut(row) as unknown as RuleInput);
    if (refErr) return c.json({ error: `${refErr} Edit the rule first.` }, 400);
    await c.env.DB.prepare('UPDATE rule SET enabled = 1, fail_count = 0, paused_reason = NULL, last_scan_at = ?, updated_at = ? WHERE id = ?').bind(now(), now(), row.id).run();
  } else {
    await c.env.DB.prepare('UPDATE rule SET enabled = 0, updated_at = ? WHERE id = ?').bind(now(), row.id).run();
  }
  return c.json(ruleOut((await getRule(c.env, ws, row.id))!));
});

automations.delete('/automations/:id', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM rule WHERE id = ? AND workspace_id = ?').bind(c.req.param('id'), c.var.workspaceId).run();
  return res.meta.changes ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
});

// My flow, live: what each step of this rule holds right now. The page asks again every 30 s while it is visible.
automations.get('/automations/:id/flow', async (c) => {
  const rule = await getRule(c.env, c.var.workspaceId, c.req.param('id'));
  if (!rule) return c.json({ error: 'Not found' }, 404);
  return c.json(await flowOf(c.env, rule));
});

// "Write it" on a story the rule didn't pick.
automations.post('/automations/:id/stories/:item', async (c) => {
  const ws = c.var.workspaceId;
  const rule = await getRule(c.env, ws, c.req.param('id'));
  if (!rule) return c.json({ error: 'Not found' }, 404);
  const d = await runStory(c.env, ws, rule, c.req.param('item'));
  return d.ok ? c.json({ text: d.text }) : c.json({ error: d.error }, 400);
});

automations.post('/automations/runs/:id/:action', async (c) => {
  const ws = c.var.workspaceId;
  const id = c.req.param('id');
  const action = c.req.param('action');
  const before = await c.env.DB.prepare('SELECT tg_message_id, item_title FROM automation_run WHERE id = ? AND workspace_id = ?').bind(id, ws)
    .first<Pick<RunRow, 'tg_message_id' | 'item_title'>>();
  if (!before) return c.json({ error: 'Not found' }, 404);
  let d: Decision;
  if (action === 'approve') d = await approveRun(c.env, ws, id, 0);
  else if (action === 'later') d = await approveRun(c.env, ws, id, 3_600_000);
  else if (action === 'skip') d = await skipRun(c.env, ws, id);
  else if (action === 'regenerate') {
    if (!(await allow(c.env, `gen:${ws}`, 20, 60_000))) return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
    d = await regenerateRun(c.env, ws, id);
  } else return c.json({ error: 'Unknown action.' }, 400);
  if (!d.ok) return c.json({ error: d.error }, 400);
  // The old Telegram message loses its buttons; regenerate already sent a new one.
  await closeRunMessage(c.env, ws, before, action === 'regenerate' ? 'Rewritten in the app.' : `${d.text} (in the app)`);
  const run = await c.env.DB.prepare('SELECT r.*, u.name AS rule_name FROM automation_run r JOIN rule u ON u.id = r.rule_id WHERE r.id = ?').bind(id).first<RunRow & { rule_name: string }>();
  return c.json({ text: d.text, run: run ? runOut(run) : null });
});
