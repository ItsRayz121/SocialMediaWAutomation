import { Hono } from 'hono';
import { generateText, IMAGE_PROVIDERS, keyFreeTier, listModels, modelsForStep, ProviderError, runWithFallback } from '@autopilot/core';
import { loadChain, readChain } from '../data/chains';
import type { AppEnv } from '../env';
import { keysRepo } from '../data/keys';
import { allow } from '../data/rate-limit';
import { isPlatformModel, PLATFORM_KEY, platformLimits, platformModels, platformOn, platformText, platformUsedToday } from '../data/platform-ai';
import { recordUsage } from '../data/usage';
import { now } from '../ids';

export const models = new Hono<AppEnv>();

const STEPS = ['draft', 'unslop', 'image'] as const;
type Step = (typeof STEPS)[number];
const isStep = (s: string): s is Step => (STEPS as readonly string[]).includes(s);
const stepKind = (s: Step) => (s === 'image' ? 'image' : 'text') as 'text' | 'image';
const MAX_CHAIN = 4;
const errMsg = (e: unknown) => (e instanceof ProviderError ? e.message : e instanceof Error ? e.message : 'Could not reach provider.');

interface Link { keyId: string; model: string }

/** The built-in free model: whether it runs here, its models, and today's use against the caps. */
models.get('/platform-ai', async (c) => {
  const available = await platformOn(c.env);
  return c.json({
    available,
    text: platformModels('text'),
    image: platformModels('image'),
    limits: await platformLimits(c.env, c.var.workspaceId),
    used: available ? await platformUsedToday(c.env, c.var.workspaceId) : { text: 0, image: 0 },
  });
});

/** Models a key offers for one step (Write/Unslop = text, Images = image). */
models.get('/keys/:id/models', async (c) => {
  const step = c.req.query('step') ?? 'draft';
  if (!isStep(step)) return c.json({ error: 'Unknown step.' }, 400);
  const id = c.req.param('id');
  if (id === PLATFORM_KEY) return c.json({ models: platformModels(stepKind(step)), freeTier: true });
  const cfg = await keysRepo.config(c.env, c.var.workspaceId, id);
  if (!cfg) return c.json({ error: 'Not found' }, 404);
  try {
    const [all, freeTier] = await Promise.all([listModels(cfg), keyFreeTier(cfg)]);
    return c.json({ models: modelsForStep(all, stepKind(step)), ...(freeTier !== undefined && { freeTier }) });
  } catch (e) {
    return c.json({ error: errMsg(e) }, 502);
  }
});

models.get('/model-settings/:step', async (c) => {
  const step = c.req.param('step');
  if (!isStep(step)) return c.json({ error: 'Unknown step.' }, 400);
  return c.json({ step, chain: await readChain(c.env, c.var.workspaceId, step) });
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
    if (keyId === PLATFORM_KEY) {
      if (!isPlatformModel(stepKind(step), model)) return c.json({ error: 'Pick one of the free models.' }, 400);
      clean.push({ keyId, model });
      continue;
    }
    const key = await keysRepo.get(c.env, c.var.workspaceId, keyId);
    if (!key) return c.json({ error: 'Unknown key.' }, 400);
    if (step === 'image' && !IMAGE_PROVIDERS.includes(key.provider)) return c.json({ error: 'That key can’t make images.' }, 400);
    clean.push({ keyId, model });
  }
  await c.env.DB.prepare(
    `INSERT INTO model_setting (workspace_id, step, chain_json, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(workspace_id, step) DO UPDATE SET chain_json = excluded.chain_json, updated_at = excluded.updated_at`,
  ).bind(c.var.workspaceId, step, JSON.stringify(clean), now()).run();
  return c.json({ step, chain: clean });
});

/**
 * Checks one key + model. Text models get a tiny real request (a few tokens). Image models are only looked up in the
 * key's model list, because a test picture can cost money on paid keys.
 */
models.post('/models/test', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const step = typeof body?.step === 'string' ? body.step : '';
  const keyId = typeof body?.keyId === 'string' ? body.keyId : '';
  const model = typeof body?.model === 'string' ? body.model.trim() : '';
  if (!isStep(step) || !model || model.length > 200) return c.json({ error: 'Pick a model.' }, 400);
  if (!(await allow(c.env, `mtest:${c.var.workspaceId}`, 12, 60_000))) return c.json({ error: 'Too many tests. Try again in a minute.' }, 429);
  const kind = stepKind(step);
  const started = Date.now();
  const ok = (note: string) => c.json({ ok: true, ms: Date.now() - started, note });
  const fail = (error: string) => c.json({ ok: false, error: error.slice(0, 300) });

  if (keyId === PLATFORM_KEY) {
    if (!(await platformOn(c.env))) return fail('The free model isn’t available right now.');
    if (!isPlatformModel(kind, model)) return fail('Pick one of the free models.');
    if (kind === 'image') return ok('Ready. Counts toward the daily free images when you use it.');
    try {
      // Gemma 4 reasons before it answers (~300+ tokens even for one word), so a tiny limit returns nothing.
      const r = await platformText(c.env, c.var.workspaceId, { model, prompt: 'Reply with the single word OK.', maxTokens: 600 });
      await recordUsage(c.env, c.var.workspaceId, PLATFORM_KEY, r.usage);
      return ok('Works.');
    } catch (e) {
      return fail(errMsg(e));
    }
  }

  const cfg = await keysRepo.config(c.env, c.var.workspaceId, keyId);
  if (!cfg) return c.json({ error: 'Unknown key.' }, 400);
  if (kind === 'image') {
    if (!IMAGE_PROVIDERS.includes(cfg.provider)) return fail('This key can’t make images.');
    try {
      const listed = modelsForStep(await listModels(cfg), 'image').some((m) => m.id === model);
      return listed ? ok('Found in this key’s image models.') : fail('This key doesn’t list that image model. Check the name.');
    } catch (e) {
      return fail(errMsg(e));
    }
  }
  try {
    // Reasoning models spend tokens thinking before they answer, so leave room.
    const r = await generateText(cfg, { model, prompt: 'Reply with the single word OK.', maxTokens: 64 });
    await recordUsage(c.env, c.var.workspaceId, keyId, r.usage);
    return ok(r.text.trim() ? 'Works.' : 'Answered, but empty. It may still work for longer posts.');
  } catch (e) {
    return fail(errMsg(e));
  }
});

models.post('/generate-test', async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const step = typeof body?.step === 'string' ? body.step : '';
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  if (!isStep(step) || step === 'image') return c.json({ error: 'Pick a text step.' }, 400);
  if (!prompt || prompt.length > 4000) return c.json({ error: 'Prompt is required (max 4000).' }, 400);
  if (!(await allow(c.env, `gen:${c.var.workspaceId}`, 20, 60_000))) return c.json({ error: 'Too many requests. Try again in a minute.' }, 429);
  const links = await loadChain(c.env, c.var.workspaceId, step);
  try {
    const out = await runWithFallback(links, { prompt, maxTokens: 400 });
    await recordUsage(c.env, c.var.workspaceId, out.used.keyId, out.usage);
    return c.json({ text: out.text, used: out.used, failures: out.failures.map(({ provider, model, status, error }) => ({ provider, model, status, error })) });
  } catch (e) {
    return c.json({ error: e instanceof ProviderError ? e.message : 'Generation failed.' }, 502);
  }
});
