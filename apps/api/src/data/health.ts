import type { Env } from '../env';
import { now } from '../ids';
import { notify } from './telegram';

/**
 * Health and usage for the admin. Cloudflare's own usage notifications are a paid feature, so the Worker reads the
 * account's numbers from the GraphQL Analytics API (needs CF_API_TOKEN with "Account Analytics: Read" and
 * CF_ACCOUNT_ID) and the hourly health cron tells the admin on Telegram before a free limit is hit.
 */
export const HEALTH_CRON = '4 * * * *';

// Free-plan daily limits (Cloudflare docs, checked 2026-12-20). They change; check the pricing pages.
export const FREE_LIMITS = { requests: 100_000, rowsRead: 5_000_000, rowsWritten: 100_000, dbBytes: 500 * 1024 * 1024, neurons: 10_000 };
export type Usage = { requests: number; errors: number; rowsRead: number; rowsWritten: number; dbBytes: number; neurons: number; at: number };

const CRONS = ['publisher', 'automation', 'health'] as const;
export type CronName = (typeof CRONS)[number];

/** One small write per tick, so the admin can see a cron that stopped. */
export async function heartbeat(env: Env, name: CronName) {
  await env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(`cron:${name}`, String(now()), now()).run().catch(() => undefined);
}

export async function cronTimes(env: Env): Promise<Record<CronName, number | null>> {
  const { results } = await env.DB.prepare("SELECT key, value FROM app_setting WHERE key LIKE 'cron:%'").all<{ key: string; value: string }>();
  const by = new Map(results.map((r) => [r.key.slice(5), Number(r.value)]));
  return Object.fromEntries(CRONS.map((c) => [c, by.get(c) ?? null])) as Record<CronName, number | null>;
}

const getSetting = async (env: Env, key: string) => (await env.DB.prepare('SELECT value FROM app_setting WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
const putSetting = (env: Env, key: string, value: string) =>
  env.DB.prepare('INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, value, now()).run();

export const usageReady = (env: Env) => Boolean(env.CF_API_TOKEN && env.CF_ACCOUNT_ID);

/** Today's (UTC) account usage. Cached 10 minutes in app_setting so the admin page doesn't hammer the API. */
export async function cloudflareUsage(env: Env, fresh = false): Promise<Usage | null> {
  if (!usageReady(env)) return null;
  const cached = await getSetting(env, 'usage_cache');
  const day = new Date().toISOString().slice(0, 10);
  if (cached && !fresh) {
    const u = JSON.parse(cached) as Usage;
    if (now() - u.at < 10 * 60_000 && new Date(u.at).toISOString().slice(0, 10) === day) return u;
  }
  const query = `query($a: string!, $d: Date, $t: Time) { viewer { accounts(filter: {accountTag: $a}) {
    w: workersInvocationsAdaptive(limit: 100, filter: {date_geq: $d}) { sum { requests errors } }
    d1: d1AnalyticsAdaptiveGroups(limit: 100, filter: {date_geq: $d}) { sum { rowsRead rowsWritten } }
    s: d1StorageAdaptiveGroups(limit: 100, filter: {date_geq: $d}) { max { databaseSizeBytes } }
    ai: aiInferenceAdaptiveGroups(limit: 100, filter: {datetime_geq: $t}) { sum { totalNeurons } }
  } } }`;
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { a: env.CF_ACCOUNT_ID, d: day, t: `${day}T00:00:00Z` } }),
  });
  if (!res.ok) throw new Error(`Cloudflare analytics answered ${res.status}.`);
  const data: any = await res.json();
  const acct = data?.data?.viewer?.accounts?.[0];
  if (!acct) throw new Error(data?.errors?.[0]?.message ? `Cloudflare analytics: ${String(data.errors[0].message).slice(0, 120)}` : 'Cloudflare analytics returned nothing.');
  const sum = (rows: any[] | undefined, f: (r: any) => number) => (rows ?? []).reduce((n, r) => n + (Number(f(r)) || 0), 0);
  const u: Usage = {
    requests: sum(acct.w, (r) => r.sum?.requests),
    errors: sum(acct.w, (r) => r.sum?.errors),
    rowsRead: sum(acct.d1, (r) => r.sum?.rowsRead),
    rowsWritten: sum(acct.d1, (r) => r.sum?.rowsWritten),
    dbBytes: Math.max(0, ...(acct.s ?? []).map((r: any) => Number(r.max?.databaseSizeBytes) || 0)),
    neurons: Math.round(sum(acct.ai, (r) => r.sum?.totalNeurons)),
    at: now(),
  };
  await putSetting(env, 'usage_cache', JSON.stringify(u));
  return u;
}

/** The admin's workspace, for Telegram alerts (the admin links Telegram in Settings like anyone else). */
async function adminWorkspace(env: Env): Promise<string | null> {
  const email = (env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  if (!email) return null;
  const r = await env.DB.prepare('SELECT w.id FROM workspace w JOIN "user" u ON u.id = w.owner_id WHERE lower(u.email) = ? ORDER BY w.created_at LIMIT 1')
    .bind(email).first<{ id: string }>();
  return r?.id ?? null;
}

export interface Alert { key: string; text: string }

/** What's wrong right now. Pure, so it's easy to test. */
export function findAlerts(u: Usage | null, crons: Record<CronName, number | null>, failedLastHour: number, t = now()): Alert[] {
  const out: Alert[] = [];
  if (u) {
    const checks: [keyof typeof FREE_LIMITS, string][] = [
      ['requests', 'Worker requests'], ['rowsRead', 'D1 rows read'], ['rowsWritten', 'D1 rows written'], ['neurons', 'Workers AI Neurons'], ['dbBytes', 'D1 database size'],
    ];
    for (const [k, label] of checks) {
      const pct = (u[k] / FREE_LIMITS[k]) * 100;
      const step = pct >= 90 ? 90 : pct >= 75 ? 75 : pct >= 50 ? 50 : 0;
      if (step) out.push({ key: `${k}:${step}`, text: `${label}: ${Math.round(pct)}% of the free ${k === 'dbBytes' ? 'size' : 'daily limit'}.` });
    }
  }
  // Publisher and automation run every 5 minutes; 20 minutes of silence means they stopped.
  for (const c of ['publisher', 'automation'] as const) {
    const last = crons[c];
    if (last && t - last > 20 * 60_000) out.push({ key: `cron:${c}`, text: `The ${c} cron hasn't run for ${Math.round((t - last) / 60_000)} minutes.` });
  }
  if (failedLastHour >= 10) out.push({ key: 'failed', text: `${failedLastHour} posts failed in the last hour.` });
  return out;
}

/**
 * Hourly (own cron, own subrequest budget): checks usage, crons and failures and tells the admin once per UTC day
 * per alert. Returns what it found, for logs.
 */
export async function runHealthCheck(env: Env): Promise<{ alerts: number; sent: number }> {
  await heartbeat(env, 'health');
  let usage: Usage | null = null;
  try { usage = await cloudflareUsage(env, true); } catch { /* shown on the admin page instead */ }
  const failed = await env.DB.prepare("SELECT COUNT(*) AS n FROM post WHERE status = 'failed' AND updated_at > ?").bind(now() - 3_600_000).first<{ n: number }>();
  const alerts = findAlerts(usage, await cronTimes(env), failed?.n ?? 0);
  if (!alerts.length) return { alerts: 0, sent: 0 };
  const day = new Date().toISOString().slice(0, 10);
  const seen = new Set<string>(JSON.parse((await getSetting(env, `alerts:${day}`)) ?? '[]'));
  const fresh = alerts.filter((a) => !seen.has(a.key));
  if (!fresh.length) return { alerts: alerts.length, sent: 0 };
  const ws = await adminWorkspace(env);
  if (ws) await notify(env, ws, `Quilark health\n${fresh.map((a) => `• ${a.text}`).join('\n')}\n\nOpen Admin for details.`);
  for (const a of fresh) seen.add(a.key);
  await putSetting(env, `alerts:${day}`, JSON.stringify([...seen]));
  await env.DB.prepare("DELETE FROM app_setting WHERE key LIKE 'alerts:%' AND key < ?").bind(`alerts:${new Date(now() - 7 * 86_400_000).toISOString().slice(0, 10)}`).run();
  return { alerts: alerts.length, sent: fresh.length };
}

export async function alertsToday(env: Env): Promise<string[]> {
  return JSON.parse((await getSetting(env, `alerts:${new Date().toISOString().slice(0, 10)}`)) ?? '[]');
}
