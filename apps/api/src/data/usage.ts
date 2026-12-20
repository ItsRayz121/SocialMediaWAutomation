import type { Env } from '../env';

const month = () => new Date().toISOString().slice(0, 7);

/** Adds one call (and its tokens, when the provider reports them) to this month's row. Never throws. */
export async function recordUsage(env: Env, ws: string, keyId: string | undefined, usage?: { input: number; output: number }, calls = 1) {
  if (!keyId) return;
  try {
    await env.DB.prepare(
      `INSERT INTO ai_usage (workspace_id, key_id, month, calls, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, key_id, month) DO UPDATE SET calls = calls + excluded.calls,
         input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`,
    ).bind(ws, keyId, month(), Math.max(1, calls), Math.max(0, Math.round(usage?.input ?? 0)), Math.max(0, Math.round(usage?.output ?? 0))).run();
  } catch { /* counting must never break a draft */ }
}

export async function usageThisMonth(env: Env, ws: string): Promise<Record<string, { calls: number; input: number; output: number }>> {
  const { results } = await env.DB.prepare('SELECT key_id, calls, input_tokens, output_tokens FROM ai_usage WHERE workspace_id = ? AND month = ?')
    .bind(ws, month()).all<{ key_id: string; calls: number; input_tokens: number; output_tokens: number }>();
  return Object.fromEntries(results.map((r) => [r.key_id, { calls: r.calls, input: r.input_tokens, output: r.output_tokens }]));
}
