import { maskSecret, type ProviderConfig, type ProviderId } from '@autopilot/core';
import type { Env } from '../env';
import { newId, now } from '../ids';
import { seal, unseal } from './vault';

export interface KeyRow {
  id: string;
  provider: ProviderId;
  label: string;
  masked: string;
  base_url: string | null;
  account_id: string | null;
  created_at: number;
  last_tested_at: number | null;
  last_test_ok: number | null;
}

const PUBLIC_COLS = 'id, provider, label, masked, base_url, account_id, created_at, last_tested_at, last_test_ok';

export const toPublic = (r: KeyRow) => ({
  id: r.id,
  provider: r.provider,
  label: r.label,
  masked: r.masked,
  baseUrl: r.base_url,
  accountId: r.account_id,
  createdAt: r.created_at,
  lastTestedAt: r.last_tested_at,
  lastTestOk: r.last_test_ok === null ? null : r.last_test_ok === 1,
});

// Every function takes workspaceId: no query on ai_key runs without it.
export const keysRepo = {
  list: (env: Env, ws: string) =>
    env.DB.prepare(`SELECT ${PUBLIC_COLS} FROM ai_key WHERE workspace_id = ? ORDER BY created_at`).bind(ws).all<KeyRow>(),

  get: (env: Env, ws: string, id: string) =>
    env.DB.prepare(`SELECT ${PUBLIC_COLS} FROM ai_key WHERE workspace_id = ? AND id = ?`).bind(ws, id).first<KeyRow>(),

  async create(env: Env, ws: string, input: { provider: ProviderId; label: string; apiKey: string; baseUrl?: string; accountId?: string }) {
    const id = newId('key');
    await env.DB.prepare(
      `INSERT INTO ai_key (id, workspace_id, provider, label, ciphertext, key_version, masked, base_url, account_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, ws, input.provider, input.label, await seal(env, input.apiKey), Number(env.VAULT_KEY_VERSION ?? '1'),
      maskSecret(input.apiKey), input.baseUrl ?? null, input.accountId ?? null, now()).run();
    return id;
  },

  async update(env: Env, ws: string, id: string, patch: { label?: string; apiKey?: string }) {
    if (patch.label !== undefined) {
      await env.DB.prepare('UPDATE ai_key SET label = ? WHERE workspace_id = ? AND id = ?').bind(patch.label, ws, id).run();
    }
    if (patch.apiKey !== undefined) {
      await env.DB.prepare(
        'UPDATE ai_key SET ciphertext = ?, key_version = ?, masked = ?, last_tested_at = NULL, last_test_ok = NULL WHERE workspace_id = ? AND id = ?',
      ).bind(await seal(env, patch.apiKey), Number(env.VAULT_KEY_VERSION ?? '1'), maskSecret(patch.apiKey), ws, id).run();
    }
  },

  remove: (env: Env, ws: string, id: string) =>
    env.DB.prepare('DELETE FROM ai_key WHERE workspace_id = ? AND id = ?').bind(ws, id),

  markTested: (env: Env, ws: string, id: string, ok: boolean) =>
    env.DB.prepare('UPDATE ai_key SET last_tested_at = ?, last_test_ok = ? WHERE workspace_id = ? AND id = ?').bind(now(), ok ? 1 : 0, ws, id).run(),

  // Server-side only. The result must never be put in a response.
  async config(env: Env, ws: string, id: string): Promise<ProviderConfig | null> {
    const r = await env.DB.prepare('SELECT provider, ciphertext, base_url, account_id FROM ai_key WHERE workspace_id = ? AND id = ?')
      .bind(ws, id).first<{ provider: ProviderId; ciphertext: string; base_url: string | null; account_id: string | null }>();
    if (!r) return null;
    return {
      provider: r.provider,
      apiKey: await unseal(env, r.ciphertext),
      ...(r.base_url ? { baseUrl: r.base_url } : {}),
      ...(r.account_id ? { accountId: r.account_id } : {}),
    };
  },
};
