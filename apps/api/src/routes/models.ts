import { Hono } from 'hono';
import { ProviderError, runWithFallback, type ChainLink } from '@autopilot/core';
import type { AppEnv } from '../env';
import { keysRepo } from '../data/keys';
import { allow } from '../data/rate-limit';
import { now } from '../ids';

export const models = new Hono<AppEnv>();

const STEPS = ['draft', 'unslop', 'image'] as const;
type Step = (typeof STEPS)[number];
const isStep = (s: string): s is Step => (STEPS as readonly string[]).includes(s);
const MAX_CHAIN = 4;

interface Link { keyId: string; model: string }

async function readChain(c: any, step: Step): Promise<Link[]> {
  const row = await c.env.DB.prepare('SELECT chain_json FROM model_setting WHERE workspace_id = ? AND step = ?')
    .bind(c.var.workspaceId, step).first();
  return row ? JSON.parse(row.chain_json) : [];
}

models.get('/model-settings/:step', async (c) => {
  const step = c.req.param('step');
  if (!isStep(step)) return c.json({ error: 'Unknown step.' }, 400);
  return c.json({ step, chain: await readChain(c, step) });
});

models.put('/model-settings/:step', async (c) => {
  const step = c.req.param('step');
  if (!isStep(step)) return c.json({ error: 'Unknown step.' }, 400);
  const body: any = await c.req.json().catch(() => null);
  const chain = body?.chain;
  if (!Array.isArray(chain) || chain.length > MAX_CHAIN) return c.json({ error: `Up to ${MAX_CHAIN} models.` }, 400);
  const clean: Link[] = [];
  for (const l of chain) {
    const keyId = typeof l?.keyId === 'string' ? l.keyId : '';
    const model = typeof l?.model === 'string' ? l.model.trim() : '';
    if (!model || model.length > 200) return c.json({ error: 'Model name is required.' }, 400);
    if (!(await keysRepo.get(c.env, c.var.workspaceId, keyId))) return c.json({ error: 'Unknown key.' }, 400);
    clean.push({ keyId, model });
  }
  await c.env.DB.prepare(
    `INSERT INTO model_setting (workspace_id, step, chain_json, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(workspace_id, step) DO UPDATE SET chain_json = excluded.chain_json, updated_at = excluded.updated_at`,
  ).bind(c.var.workspaceId, step, JSON.stringify(clean), now()).run();
  return c.json({ step, chain: clean });
});

models.post('/generate-test', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const step = typeof body?.step === 'string' ? body.step : '';
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  if (!isStep(step) || step === 'image') return c.json({ error: 'Pick a text step.' }, 400);
  if (!prompt || prompt.length > 4000) return c.json({ error: 'Prompt is required (max 4000).' }, 400);
  if (!(await allow(c.env, `gen:${c.var.workspaceId}`, 20, 60_000))) return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
  const links: ChainLink[] = [];
  for (const l of await readChain(c, step)) {
    const cfg = await keysRepo.config(c.env, c.var.workspaceId, l.keyId);
    if (cfg) links.push({ cfg, model: l.model });
  }
  try {
    const out = await runWithFallback(links, { prompt, maxTokens: 400 });
    return c.json({ text: out.text, used: out.used, failures: out.failures.map(({ provider, model, status, error }) => ({ provider, model, status, error })) });
  } catch (e) {
    return c.json({ error: e instanceof ProviderError ? e.message : 'Generation failed.' }, 502);
  }
});
