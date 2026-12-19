import type { ChainLink } from '@autopilot/core';
import type { Env } from '../env';
import { keysRepo } from './keys';

export type Step = 'draft' | 'unslop' | 'image';

export async function readChain(env: Env, workspaceId: string, step: Step): Promise<{ keyId: string; model: string }[]> {
  const row = await env.DB.prepare('SELECT chain_json FROM model_setting WHERE workspace_id = ? AND step = ?')
    .bind(workspaceId, step).first<{ chain_json: string }>();
  return row ? JSON.parse(row.chain_json) : [];
}

/** Decrypts the keys for a step's chain, server-side only. */
export async function loadChain(env: Env, workspaceId: string, step: Step): Promise<ChainLink[]> {
  const links: ChainLink[] = [];
  for (const l of await readChain(env, workspaceId, step)) {
    const cfg = await keysRepo.config(env, workspaceId, l.keyId);
    if (cfg) links.push({ cfg, model: l.model });
  }
  return links;
}
