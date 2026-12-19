import { decryptSecret, encryptSecret } from '@autopilot/core';
import type { Env } from '../env';

const version = (env: Env) => Number(env.VAULT_KEY_VERSION ?? '1');

export const seal = (env: Env, plain: string) => encryptSecret(plain, env.VAULT_KEY, version(env));

export function unseal(env: Env, blob: string): Promise<string> {
  const old = env.VAULT_KEYS_OLD ? (JSON.parse(env.VAULT_KEYS_OLD) as Record<number, string>) : {};
  return decryptSecret(blob, { ...old, [version(env)]: env.VAULT_KEY });
}
