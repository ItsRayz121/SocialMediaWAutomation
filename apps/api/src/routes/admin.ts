import { Hono, type MiddlewareHandler } from 'hono';
import { isOAuthPlatform, isXProvider, maskSecret, OAUTH_PROVIDERS, validateOAuthApp, X_PROVIDERS, xProvider, type XProviderId } from '@autopilot/core';
import type { AppEnv } from '../env';
import { getPriorityShare, getSwitch, isAdmin, setPriorityShare, setSwitch, SWITCHES, type Switch } from '../data/admin';
import { audit } from '../data/audit';
import { redirectUri, sharedAppRow } from '../data/oauth';
import { PLATFORM_LIMITS } from '../data/platform-ai';
import { isPlan, PLANS } from '../data/plan';
import { seal } from '../data/vault';
import { deleteSharedXRead, setSharedXRead, sharedReadsToday, sharedXReadRow, readerBalance, readerGaps, wakeSharedXSources } from '../data/xread';
import { chooseMonitor, monitorable, monitorStatus, removeMonitor, syncMonitor } from '../data/xmonitor';
import { clearXPush, removeXPush, setXPush, syncXPush, xAlertsToday, xPushRow, xPushStatus } from '../data/xpush';
import { now } from '../ids';
import { alertsToday, cloudflareUsage, cronTimes, FREE_LIMITS, usageReady } from '../data/health';

/** Everyone but the admin gets a plain 404, so the panel's existence isn't advertised. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!(await isAdmin(c.env, c.var.userId))) return c.json({ error: 'Not found' }, 404);
  await next();
};

export const admin = new Hono<AppEnv>();
admin.use('*', requireAdmin);

const DAY = 86_400_000;
const dayStart = () => Date.now() - (Date.now() % DAY);

/** Counts for the overview. One batch, so it is one round trip. */
admin.get('/overview', async (c) => {
  const db = c.env.DB;
  const t = now();
  const today = dayStart();
  const [users, newUsers, channels, sent, failed, queued, rules, freeText, freeImg, shared, switches] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>(),
    // Better Auth stores createdAt as an ISO string or epoch ms depending on the driver; compare both.
    db.prepare(`SELECT COUNT(*) AS n FROM "user" WHERE (typeof(createdAt) = 'integer' AND createdAt > ?1) OR (typeof(createdAt) = 'text' AND createdAt > ?2)`)
      .bind(t - 7 * DAY, new Date(t - 7 * DAY).toISOString()).first<{ n: number }>(),
    db.prepare('SELECT kind, COUNT(*) AS n FROM channel GROUP BY kind ORDER BY n DESC').all<{ kind: string; n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM post WHERE status = 'sent' AND updated_at > ?").bind(t - DAY).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM post WHERE status = 'failed' AND updated_at > ?").bind(t - DAY).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM post WHERE status IN ('queued', 'sending')").first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) AS n FROM rule WHERE enabled = 1').first<{ n: number }>(),
    db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM rate_limit WHERE bucket LIKE 'pf:text:%' AND window_start = ?").bind(today).first<{ n: number }>(),
    db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM rate_limit WHERE bucket LIKE 'pf:img:%' AND window_start = ?").bind(today).first<{ n: number }>(),
    // Shared-app buckets are "shared:<platform>" (everyone) and "shared:<platform>:<ws>" (per workspace).
    db.prepare("SELECT bucket, count FROM rate_limit WHERE bucket LIKE 'shared:%' AND bucket NOT LIKE 'shared:%:%' AND window_start = ?").bind(today).all<{ bucket: string; count: number }>(),
    Promise.all(SWITCHES.map(async (k) => [k, await getSwitch(c.env, k)] as const)),
  ]);
  return c.json({
    users: users?.n ?? 0,
    newUsers7d: newUsers?.n ?? 0,
    channels: channels.results,
    posts24h: { sent: sent?.n ?? 0, failed: failed?.n ?? 0 },
    queued: queued?.n ?? 0,
    activeRules: rules?.n ?? 0,
    // Estimated Neurons from the per-call figures in data/platform-ai.ts (~41 a draft, ~58 an image) vs 10,000 a day.
    freeAi: { text: freeText?.n ?? 0, image: freeImg?.n ?? 0, neurons: Math.round((freeText?.n ?? 0) * 41 + (freeImg?.n ?? 0) * 58), neuronLimit: 10_000, perWorkspace: PLATFORM_LIMITS, plans: PLANS },
    sharedPostsToday: Object.fromEntries(shared.results.map((r) => [r.bucket.slice('shared:'.length), r.count])),
    switches: Object.fromEntries(switches),
  });
});

/** Quilark's developer app per network, with the redirect URL to paste into each console. */
admin.get('/apps', async (c) => {
  const today = dayStart();
  const { results: used } = await c.env.DB.prepare("SELECT bucket, count FROM rate_limit WHERE bucket LIKE 'shared:%' AND bucket NOT LIKE 'shared:%:%' AND window_start = ?")
    .bind(today).all<{ bucket: string; count: number }>();
  const usedBy = new Map(used.map((r) => [r.bucket.slice('shared:'.length), r.count]));
  const { results: chans } = await c.env.DB.prepare("SELECT kind, COUNT(*) AS n FROM channel WHERE json_extract(config_json, '$.appSource') = 'shared' GROUP BY kind")
    .all<{ kind: string; n: number }>();
  const chanBy = new Map(chans.map((r) => [r.kind, r.n]));
  const apps = await Promise.all(Object.values(OAUTH_PROVIDERS).map(async (p) => {
    const s = await sharedAppRow(c.env, p.id);
    return {
      id: p.id, name: p.name, console: p.console, setup: p.setup, redirectUri: redirectUri(c.env, p.id),
      app: s ? { clientId: s.clientId, masked: s.masked, enabled: s.enabled, wsDailyCap: s.wsDailyCap, dailyCap: s.dailyCap } : null,
      usedToday: usedBy.get(p.id) ?? 0,
      channels: chanBy.get(p.id) ?? 0,
    };
  }));
  return c.json({ apps });
});

const cap = (v: unknown, fallback: number, max: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= max ? n : Number.isNaN(n) ? fallback : null;
};

/** Saves or updates an app. The secret is optional on update (keeps the saved one). */
admin.put('/apps/:platform', async (c) => {
  const p = c.req.param('platform');
  if (!isOAuthPlatform(p)) return c.json({ error: 'Unknown platform.' }, 404);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const existing = await sharedAppRow(c.env, p);
  const wsDailyCap = cap(body.wsDailyCap, existing?.wsDailyCap ?? 10, 1000);
  const dailyCap = cap(body.dailyCap, existing?.dailyCap ?? 200, 100_000);
  if (wsDailyCap === null || dailyCap === null) return c.json({ error: 'Limits are whole numbers from 0.' }, 400);
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : existing?.enabled ?? true;
  const secretGiven = typeof body.clientSecret === 'string' && body.clientSecret.trim() !== '';
  let clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : existing?.clientId ?? '';
  let ciphertext = existing?.secretCiphertext ?? '';
  let masked = existing?.masked ?? '';
  if (!existing || secretGiven || clientId !== existing.clientId) {
    const v = validateOAuthApp({ clientId, clientSecret: secretGiven ? body.clientSecret : '' });
    if (!v.ok) return c.json({ error: v.error }, 400);
    clientId = v.app.clientId;
    ciphertext = await seal(c.env, v.app.clientSecret);
    masked = maskSecret(v.app.clientSecret);
  }
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO platform_app (platform, client_id, secret_ciphertext, secret_masked, enabled, ws_daily_cap, daily_cap, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(platform) DO UPDATE SET client_id = excluded.client_id, secret_ciphertext = excluded.secret_ciphertext, secret_masked = excluded.secret_masked,
         enabled = excluded.enabled, ws_daily_cap = excluded.ws_daily_cap, daily_cap = excluded.daily_cap, updated_at = excluded.updated_at`,
    ).bind(p, clientId, ciphertext, masked, enabled ? 1 : 0, wsDailyCap, dailyCap, now()),
    audit(c.env, c.var.workspaceId, c.var.userId, 'admin.app.save', p),
  ]);
  return c.json({ ok: true });
});

/** Removes an app. Channels made with it stop posting and ask their owners to connect again. */
admin.delete('/apps/:platform', async (c) => {
  const p = c.req.param('platform');
  if (!isOAuthPlatform(p)) return c.json({ error: 'Unknown platform.' }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM platform_app WHERE platform = ?').bind(p),
    audit(c.env, c.var.workspaceId, c.var.userId, 'admin.app.delete', p),
  ]);
  return c.json({ ok: true });
});

/**
 * One X read token per provider, used by everyone's X accounts unless they paste their own. Stored sealed in
 * platform_app. Reads through it bill Quilark's account there, so two daily caps (per user, everyone) hold the cost.
 */
const XREAD_CAPS: Record<XProviderId, { ws: number; all: number }> = {
  x: { ws: 100, all: 1000 },
  // Small enough that each free trial lasts days, not hours.
  // TwitterAPIs: 5 accounts every 30 to 60 minutes, about $0.13 a day.
  twitterapis: { ws: 160, all: 160 }, socialdata: { ws: 40, all: 40 }, tweetapi: { ws: 20, all: 20 }, getxapi: { ws: 20, all: 20 }, twexapi: { ws: 10, all: 10 },
};

admin.get('/xread', async (c) => {
  const gaps = await readerGaps(c.env);
  const providers = await Promise.all(X_PROVIDERS.map(async (p) => {
    const s = await sharedXReadRow(c.env, p.id);
    return {
      id: p.id, name: p.name, keyLabel: p.keyLabel, keyUrl: p.keyUrl, note: p.note, callUsd: p.callUsd ?? null, defaults: XREAD_CAPS[p.id],
      token: s ? { masked: s.masked, enabled: s.enabled, wsDailyCap: s.wsDailyCap, dailyCap: s.dailyCap } : null,
      usedToday: await sharedReadsToday(c.env, p.id),
      balanceUsd: s ? await readerBalance(c.env, p.id, s) : null,
      checkHours: s && p.callUsd ? gaps.find((g) => g.id === p.id)!.shared / 3_600_000 : null,
    };
  }));
  const p = await xPushRow(c.env);
  const push = p ? { masked: p.masked, enabled: p.enabled, dailyCap: p.dailyCap, usedToday: await xAlertsToday(c.env), ...(await xPushStatus(c.env)) } : null;
  return c.json({ providers, push, monitor: await monitorStatus(c.env) });
});

admin.put('/xread/:provider', async (c) => {
  const provider = c.req.param('provider');
  if (!isXProvider(provider)) return c.json({ error: 'Unknown provider.' }, 404);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const existing = await sharedXReadRow(c.env, provider);
  const wsDailyCap = cap(body.wsDailyCap, existing?.wsDailyCap ?? XREAD_CAPS[provider].ws, 100_000);
  const dailyCap = cap(body.dailyCap, existing?.dailyCap ?? XREAD_CAPS[provider].all, 1_000_000);
  if (wsDailyCap === null || dailyCap === null) return c.json({ error: 'Limits are whole numbers from 0.' }, 400);
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : existing?.enabled ?? true;
  const given = typeof body.token === 'string' ? body.token.trim() : '';
  if (!existing && !given) return c.json({ error: `Paste the ${xProvider(provider).keyLabel}.` }, 400);
  if (given.length > 4000) return c.json({ error: 'Token is too long.' }, 400);
  const ciphertext = given ? await seal(c.env, given) : existing!.ciphertext;
  const masked = given ? maskSecret(given) : existing!.masked;
  // The new token may be from another X app, which can't remove the old app's alerts: that is done with the old token.
  const push = provider === 'x' ? await xPushRow(c.env) : null;
  const cleared = push && given ? await clearXPush(c.env) : {};
  if (cleared.error) {
    await setXPush(c.env, push!);
    return c.json({ error: `Not saved: instant alerts couldn\u2019t be moved. ${cleared.error}` }, 502);
  }
  await setSharedXRead(c.env, provider, { ciphertext, masked, enabled, wsDailyCap, dailyCap });
  if (push && given) await setXPush(c.env, { ...push, hookId: '' });
  const synced = push && (given || enabled !== existing?.enabled) ? await syncXPush(c.env) : null;
  const freeError = provider === 'twitterapis' && (given || enabled !== existing?.enabled) ? await syncMonitor(c.env) : null;
  // The same app's new token finds its webhook again, so nothing is left behind.
  const left = cleared.warning && (await xPushRow(c.env))?.hookId !== push!.hookId ? cleared.warning : null;
  const warning = [left, synced?.error && `Instant alerts: ${synced.error}`, freeError && `Free alert: ${freeError}`].filter(Boolean).join(' ') || undefined;
  if (enabled && (given || !existing?.enabled)) await wakeSharedXSources(c.env, provider);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'admin.xread.save', `${provider} ${enabled ? 'on' : 'off'}`).run();
  return c.json({ ok: true, warning });
});

admin.delete('/xread/:provider', async (c) => {
  const provider = c.req.param('provider');
  if (!isXProvider(provider)) return c.json({ error: 'Unknown provider.' }, 404);
  // Alerts bill until their subscriptions are gone, and removing those needs this token.
  const gone = provider === 'x' ? await removeXPush(c.env) : {};
  if (gone.error) return c.json({ error: `Instant alerts are still on at X. ${gone.error}` }, 502);
  if (provider === 'twitterapis') await removeMonitor(c.env);
  await deleteSharedXRead(c.env, provider);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'admin.xread.delete', provider).run();
  return c.json({ ok: true, warning: gone.warning });
});

/**
 * Instant alerts for the official X API. Saved before X is called, because X checks the webhook (which needs the
 * secret) while it is being registered.
 */
const XPUSH_CAP = 50; // about $0.25 a day at most

admin.put('/xpush', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const existing = await xPushRow(c.env);
  if (!(await sharedXReadRow(c.env, 'x'))) return c.json({ error: 'Save the X API Bearer token first.' }, 400);
  const dailyCap = cap(body.dailyCap, existing?.dailyCap ?? XPUSH_CAP, 100_000);
  if (dailyCap === null) return c.json({ error: 'Limits are whole numbers from 0.' }, 400);
  const secret = typeof body.secret === 'string' ? body.secret.trim() : '';
  if (!existing && !secret) return c.json({ error: 'Paste the app\u2019s secret.' }, 400);
  if (secret.length > 500) return c.json({ error: 'Secret is too long.' }, 400);
  await setXPush(c.env, {
    ciphertext: secret ? await seal(c.env, secret) : existing!.ciphertext, masked: secret ? maskSecret(secret) : existing!.masked,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : existing?.enabled ?? true, hookId: existing?.hookId ?? '', dailyCap,
  });
  await audit(c.env, c.var.workspaceId, c.var.userId, 'admin.xpush.save').run();
  const s = await syncXPush(c.env, !!secret);
  return s?.error ? c.json({ error: `Saved, but not working yet. ${s.error}` }, 502) : c.json({ ok: true, watching: s?.watching ?? 0 });
});

admin.delete('/xpush', async (c) => {
  const gone = await removeXPush(c.env);
  if (gone.error) return c.json({ error: gone.error }, 502);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'admin.xpush.delete').run();
  return c.json({ ok: true, warning: gone.warning });
});

/** The free TwitterAPIs alert: `accountId` of the one account to watch, or null for none. */
admin.put('/xmonitor', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const id = body.accountId ?? null;
  if (id !== null && !(await monitorable(c.env)).some((a) => a.id === id)) return c.json({ error: 'Pick an account added with TwitterAPIs.' }, 400);
  if (id && !(await sharedXReadRow(c.env, 'twitterapis'))?.enabled) return c.json({ error: 'Turn TwitterAPIs on first.' }, 400);
  const error = await chooseMonitor(c.env, id);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'admin.xmonitor.save', id ? 'on' : 'off').run();
  return error ? c.json({ error: `Saved, but not working yet. ${error}` }, 502) : c.json({ ok: true });
});

/** Crons, Cloudflare usage against the free limits, and today's alerts. */
admin.get('/health', async (c) => {
  let usage = null;
  let usageError: string | null = null;
  try { usage = await cloudflareUsage(c.env, c.req.query('fresh') === '1'); } catch (e) { usageError = e instanceof Error ? e.message : 'Could not read usage.'; }
  return c.json({ crons: await cronTimes(c.env), usage, usageReady: usageReady(c.env), usageError, limits: FREE_LIMITS, alerts: await alertsToday(c.env), telegram: !!c.env.TG_BOT_TOKEN });
});

admin.put('/switches', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  for (const k of SWITCHES) if (typeof body[k] === 'boolean') await setSwitch(c.env, k as Switch, body[k]);
  return c.json({ switches: Object.fromEntries(await Promise.all(SWITCHES.map(async (k) => [k, await getSwitch(c.env, k)] as const))) });
});

/** Newest accounts first, with what they've set up. Search matches email. */
admin.get('/users', async (c) => {
  const q = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 100);
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.createdAt AS created,
       (SELECT COUNT(*) FROM channel ch JOIN workspace w ON w.id = ch.workspace_id WHERE w.owner_id = u.id) AS channels,
       (SELECT COUNT(*) FROM post p JOIN workspace w ON w.id = p.workspace_id WHERE w.owner_id = u.id AND p.status = 'sent' AND p.updated_at > ?2) AS sent7d,
       (SELECT MAX(s.updatedAt) FROM session s WHERE s.userId = u.id) AS seen,
       (SELECT CASE WHEN SUM(w.plan = 'pro') > 0 THEN 'pro' ELSE 'free' END FROM workspace w WHERE w.owner_id = u.id) AS plan,
       (SELECT COALESCE(MAX(w.priority), 0) FROM workspace w WHERE w.owner_id = u.id) AS priority
     FROM "user" u WHERE (?1 = '' OR lower(u.email) LIKE '%' || ?1 || '%') ORDER BY u.createdAt DESC LIMIT 100`,
  ).bind(q, now() - 7 * DAY).all<{ id: string; name: string; email: string; created: string | number; channels: number; sent7d: number; seen: string | number | null; plan: string; priority: number }>();
  return c.json({ users: results.map((u) => ({ ...u, priority: u.priority > 0, admin: u.id === c.var.userId })), priorityShare: await getPriorityShare(c.env) });
});

/** Sets the plan on every workspace the user owns. Billing can call the same update later. */
admin.put('/users/:id/plan', async (c) => {
  const id = c.req.param('id');
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  if (!isPlan(body.plan)) return c.json({ error: 'Pick a plan.' }, 400);
  const user = await c.env.DB.prepare('SELECT id FROM "user" WHERE id = ?').bind(id).first();
  if (!user) return c.json({ error: 'Not found' }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE workspace SET plan = ? WHERE owner_id = ?').bind(body.plan, id),
    audit(c.env, c.var.workspaceId, c.var.userId, 'admin.user.plan', `${id}:${body.plan}`),
  ]);
  return c.json({ ok: true, plan: body.plan });
});

/** Priority on every workspace the user owns: their stories are written and their posts sent first when the crons are busy. */
admin.put('/users/:id/priority', async (c) => {
  const id = c.req.param('id');
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  if (typeof body.priority !== 'boolean') return c.json({ error: 'Say on or off.' }, 400);
  const user = await c.env.DB.prepare('SELECT id FROM "user" WHERE id = ?').bind(id).first();
  if (!user) return c.json({ error: 'Not found' }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE workspace SET priority = ? WHERE owner_id = ?').bind(body.priority ? 1 : 0, id),
    audit(c.env, c.var.workspaceId, c.var.userId, 'admin.user.priority', `${id}:${body.priority ? 'on' : 'off'}`),
  ]);
  return c.json({ ok: true, priority: body.priority });
});

/** Percent of writing and sending slots where priority users go first (0–100). */
admin.put('/priority-share', async (c) => {
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const share = body.share;
  if (!Number.isInteger(share) || share < 0 || share > 100) return c.json({ error: 'Pick 0 to 100.' }, 400);
  await setPriorityShare(c.env, share);
  await audit(c.env, c.var.workspaceId, c.var.userId, 'admin.priority.share', String(share)).run();
  return c.json({ ok: true, share });
});

/** Deletes another account and its workspaces (same as the user's own Delete account). Type the email to confirm. */
admin.delete('/users/:id', async (c) => {
  const id = c.req.param('id');
  if (id === c.var.userId) return c.json({ error: 'Delete your own account from Settings.' }, 400);
  const body: any = (await c.req.json().catch(() => null)) ?? {};
  const user = await c.env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(id).first<{ email: string }>();
  if (!user) return c.json({ error: 'Not found' }, 404);
  if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== user.email.toLowerCase()) return c.json({ error: 'Type their email to confirm.' }, 400);
  const { results } = await c.env.DB.prepare('SELECT id FROM workspace WHERE owner_id = ?').bind(id).all<{ id: string }>();
  await c.env.DB.batch([
    ...results.map((w) => c.env.DB.prepare('DELETE FROM audit_log WHERE workspace_id = ?').bind(w.id)),
    c.env.DB.prepare('DELETE FROM workspace WHERE owner_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(id),
    audit(c.env, c.var.workspaceId, c.var.userId, 'admin.user.delete', id),
  ]);
  return c.json({ ok: true });
});
