import { Hono } from 'hono';
import { assertPublicUrl, listModels, PROVIDERS, ProviderError, type ProviderId } from '@autopilot/core';
import type { AppEnv } from '../env';
import { audit } from '../data/audit';
import { keysRepo, toPublic } from '../data/keys';
import { allow } from '../data/rate-limit';

export const keys = new Hono<AppEnv>();

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : undefined);
const bad = (msg: string) => ({ error: msg });

function validateNew(body: any): { ok: true; value: { provider: ProviderId; label: string; apiKey: string; baseUrl?: string; accountId?: string } } | { ok: false; error: string } {
  const provider = str(body?.provider) as ProviderId | undefined;
  if (!provider || !(provider in PROVIDERS)) return { ok: false, error: 'Unknown provider.' };
  const info = PROVIDERS[provider];
  const apiKey = str(body?.apiKey);
  if (!apiKey) return { ok: false, error: 'API key is required.' };
  if (apiKey.length > 512) return { ok: false, error: 'API key is too long.' };
  const label = str(body?.label) || info.name;
  if (label.length > 80) return { ok: false, error: 'Label is too long.' };
  const value: { provider: ProviderId; label: string; apiKey: string; baseUrl?: string; accountId?: string } = { provider, label, apiKey };
  if (info.needsBaseUrl) {
    const baseUrl = str(body?.baseUrl);
    if (!baseUrl) return { ok: false, error: 'Base URL is required.' };
    try {
      assertPublicUrl(baseUrl);
    } catch {
      return { ok: false, error: 'Base URL must be a public https address.' };
    }
    value.baseUrl = baseUrl;
  }
  if (info.needsAccountId) {
    const accountId = str(body?.accountId);
    if (!accountId || !/^[a-zA-Z0-9]{8,64}$/.test(accountId)) return { ok: false, error: 'Account ID is required.' };
    value.accountId = accountId;
  }
  return { ok: true, value };
}

keys.get('/providers', (c) => c.json({ providers: Object.values(PROVIDERS) }));

keys.get('/keys', async (c) => {
  const { results } = await keysRepo.list(c.env, c.var.workspaceId);
  return c.json({ keys: results.map(toPublic) });
});

keys.post('/keys', async (c) => {
  const v = validateNew(await c.req.json().catch(() => null));
  if (!v.ok) return c.json(bad(v.error), 400);
  const id = await keysRepo.create(c.env, c.var.workspaceId, v.value);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'key.create', id).run();
  return c.json(toPublic((await keysRepo.get(c.env, c.var.workspaceId, id))!), 201);
});

keys.patch('/keys/:id', async (c) => {
  const id = c.req.param('id');
  if (!(await keysRepo.get(c.env, c.var.workspaceId, id))) return c.json(bad('Not found'), 404);
  const body: any = await c.req.json().catch(() => null);
  const label = body?.label === undefined ? undefined : str(body.label);
  const apiKey = body?.apiKey === undefined ? undefined : str(body.apiKey);
  if (label !== undefined && (!label || label.length > 80)) return c.json(bad('Label must be 1–80 characters.'), 400);
  if (apiKey !== undefined && (!apiKey || apiKey.length > 512)) return c.json(bad('API key is required.'), 400);
  await keysRepo.update(c.env, c.var.workspaceId, id, { ...(label !== undefined && { label }), ...(apiKey !== undefined && { apiKey }) });
  if (apiKey !== undefined) await audit(c.env, c.var.workspaceId, c.var.userId, 'key.rotate', id).run();
  return c.json(toPublic((await keysRepo.get(c.env, c.var.workspaceId, id))!));
});

keys.delete('/keys/:id', async (c) => {
  const id = c.req.param('id');
  if (!(await keysRepo.get(c.env, c.var.workspaceId, id))) return c.json(bad('Not found'), 404);
  await c.env.DB.batch([
    keysRepo.remove(c.env, c.var.workspaceId, id),
    audit(c.env, c.var.workspaceId, c.var.userId, 'key.delete', id),
  ]);
  return c.body(null, 204);
});

async function withConfig(c: any, id: string) {
  return keysRepo.config(c.env, c.var.workspaceId, id);
}

keys.post('/keys/:id/test', async (c) => {
  const id = c.req.param('id');
  const cfg = await withConfig(c, id);
  if (!cfg) return c.json(bad('Not found'), 404);
  if (!(await allow(c.env, `keytest:${c.var.workspaceId}`, 10, 60_000))) return c.json(bad('Too many tests. Try again in a minute.'), 429);
  try {
    const models = await listModels(cfg);
    await keysRepo.markTested(c.env, c.var.workspaceId, id, true);
    return c.json({ ok: true, models: models.length });
  } catch (e) {
    await keysRepo.markTested(c.env, c.var.workspaceId, id, false);
    const status = e instanceof ProviderError ? e.status : 0;
    const message = e instanceof ProviderError ? e.message : 'Could not reach provider.';
    return c.json({ ok: false, status, error: message });
  }
});

keys.get('/keys/:id/models', async (c) => {
  const cfg = await withConfig(c, c.req.param('id'));
  if (!cfg) return c.json(bad('Not found'), 404);
  try {
    return c.json({ models: await listModels(cfg) });
  } catch (e) {
    return c.json(bad(e instanceof ProviderError ? e.message : 'Could not reach provider.'), 502);
  }
});
