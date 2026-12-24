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

/**
 * `allow` for a daily cap someone can see and raise: a refused call isn't counted, so the counter shows real use and a
 * raised cap has room at once.
 */
export async function takeSlot(env: Env, bucket: string, limit: number, windowMs: number): Promise<boolean> {
  if (await allow(env, bucket, limit, windowMs)) return true;
  await refund(env, bucket, windowMs);
  return false;
}

/** Hands back one call taken by `allow` in the same window, e.g. when the work it guarded failed before costing anything. */
export async function refund(env: Env, bucket: string, windowMs: number): Promise<void> {
  const t = Date.now();
  await env.DB.prepare('UPDATE rate_limit SET count = MAX(count - 1, 0) WHERE bucket = ? AND window_start = ?')
    .bind(bucket, t - (t % windowMs)).run().catch(() => undefined);
}
