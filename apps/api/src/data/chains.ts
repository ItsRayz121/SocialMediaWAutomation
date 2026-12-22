import type { Aspect, ChainLink } from '@autopilot/core';
import type { Env } from '../env';
import { keysRepo } from './keys';
import { PLATFORM_IMAGE, PLATFORM_KEY, PLATFORM_TEXT, platformImage, platformOn, platformReady, platformText, type PlatformMemo } from './platform-ai';

export type Step = 'draft' | 'unslop' | 'image';

/** A chain link that may also draw: the built-in model brings its own image call. */
export type AppChainLink = ChainLink & { image?: (prompt: string, aspect: Aspect) => Promise<{ bytes: Uint8Array; mime: string }> };

export async function readChain(env: Env, workspaceId: string, step: Step): Promise<{ keyId: string; model: string }[]> {
  const row = await env.DB.prepare('SELECT chain_json FROM model_setting WHERE workspace_id = ? AND step = ?')
    .bind(workspaceId, step).first<{ chain_json: string }>();
  return row ? JSON.parse(row.chain_json) : [];
}

function platformLink(env: Env, ws: string, step: Step, model: string): AppChainLink {
  const memo: PlatformMemo = {};
  return {
    cfg: { provider: 'cloudflare', apiKey: '' }, // label only: `run` / `image` replace the provider call
    model,
    keyId: PLATFORM_KEY,
    label: PLATFORM_KEY,
    run: (req) => platformText(env, ws, req, memo),
    ...(step === 'image' && { image: (prompt: string) => platformImage(env, ws, model, prompt) }),
  };
}

/**
 * Decrypts the keys for a step's chain, server-side only. With nothing saved, Unslop borrows Write's chain, and
 * where the built-in model is available it is the last resort, so a new workspace can draft with no key at all.
 */
export async function loadChain(env: Env, workspaceId: string, step: Step): Promise<AppChainLink[]> {
  return (await loadChains(env, workspaceId, [step]))[step]!;
}

/**
 * loadChain for several steps at once: one query for the saved chains and one per key, each key decrypted once even
 * when two steps use it. Every D1 query costs CPU in the Worker (~0.5–1 ms), and the free plan allows 10 ms a run.
 */
export async function loadChains(env: Env, workspaceId: string, steps: Step[]): Promise<Partial<Record<Step, AppChainLink[]>>> {
  const want = [...new Set<Step>([...steps, ...(steps.includes('unslop') ? ['draft' as const] : [])])];
  const { results } = await env.DB.prepare(`SELECT step, chain_json FROM model_setting WHERE workspace_id = ? AND step IN (${want.map(() => '?').join(',')})`)
    .bind(workspaceId, ...want).all<{ step: Step; chain_json: string }>();
  const saved = new Map(results.map((r) => [r.step, JSON.parse(r.chain_json) as { keyId: string; model: string }[]]));
  const configs = new Map<string, Awaited<ReturnType<typeof keysRepo.config>>>();
  let on: boolean | undefined;
  const out: Partial<Record<Step, AppChainLink[]>> = {};
  for (const step of steps) {
    let chain = saved.get(step) ?? [];
    if (!chain.length && step === 'unslop') chain = saved.get('draft') ?? [];
    const links: AppChainLink[] = [];
    for (const l of chain) {
      if (l.keyId === PLATFORM_KEY) {
        if (platformReady(env)) links.push(platformLink(env, workspaceId, step, l.model));
        continue;
      }
      if (!configs.has(l.keyId)) configs.set(l.keyId, await keysRepo.config(env, workspaceId, l.keyId));
      const cfg = configs.get(l.keyId);
      if (cfg) links.push({ cfg, model: l.model, keyId: l.keyId });
    }
    if (!links.length && (on ??= await platformOn(env))) links.push(platformLink(env, workspaceId, step, (step === 'image' ? PLATFORM_IMAGE : PLATFORM_TEXT)[0]!.id));
    out[step] = links;
  }
  return out;
}
