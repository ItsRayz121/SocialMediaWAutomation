import type { Env } from '../env';

// Fixed-window counter in D1. Returns true when the call is allowed.
export async function allow(env: Env, bucket: string, limit: number, windowMs: number): Promise<boolean> {
  const t = Date.now();
  const windowStart = t - (t % windowMs);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limit (bucket, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(bucket) DO UPDATE SET
       count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
       window_start = ?2
     RETURNING count`,
  ).bind(bucket, windowStart).first<{ count: number }>();
  return (row?.count ?? 1) <= limit;
}
