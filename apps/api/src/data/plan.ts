import type { Env } from '../env';

export type Plan = 'free' | 'pro';
export const PLAN_IDS: Plan[] = ['free', 'pro'];

/**
 * What each plan allows per workspace per UTC day. freeText/freeImage are Quilark's free model (Workers AI, 10,000
 * Neurons a day shared by everyone: ~41 a draft, ~58 an image). sharedPostsFactor multiplies the per-workspace cap
 * the admin sets on each shared sign-in app; the app's all-users cap still applies.
 */
export const PLANS: Record<Plan, { name: string; freeText: number; freeImage: number; sharedPostsFactor: number }> = {
  free: { name: 'Free', freeText: 25, freeImage: 4, sharedPostsFactor: 1 },
  pro: { name: 'Pro', freeText: 75, freeImage: 12, sharedPostsFactor: 5 },
};

export const isPlan = (v: unknown): v is Plan => typeof v === 'string' && (PLAN_IDS as string[]).includes(v);

export async function planOf(env: Env, ws: string): Promise<Plan> {
  const r = await env.DB.prepare('SELECT plan FROM workspace WHERE id = ?').bind(ws).first<{ plan: string }>();
  return isPlan(r?.plan) ? r.plan : 'free';
}

export const limitsOf = async (env: Env, ws: string) => PLANS[await planOf(env, ws)];
