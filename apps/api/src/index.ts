import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createAuth } from './auth';
import type { AppEnv } from './env';
import { originCheck, securityHeaders } from './security';
import { requireWorkspace } from './session';
import { keys } from './routes/keys';
import { models } from './routes/models';
import { sources } from './routes/sources';
import { ingest } from './routes/ingest';
import { studio } from './routes/studio';
import { voices } from './routes/voices';
import { media } from './routes/media';
import { publish, runScheduled } from './routes/publish';
import { automations } from './routes/automations';
import { telegram, telegramWebhook } from './routes/telegram';
import { oauth, oauthCallback } from './routes/oauth';
import { account } from './routes/account';
import { admin } from './routes/admin';
import { activity } from './routes/activity';
import { deletionStatus, meta } from './routes/meta';
import { xMonitorHook, xWebhook } from './routes/xhook';
import { getSwitch, isAdmin } from './data/admin';
import { emailOn } from './data/email';
import { isPlaceholder } from './data/telegram-account';
import { botReady } from './data/telegram';
import { AUTOMATION_CRON, runAutomation } from './data/automation';
import { mediaKey } from './data/oauth';
import { FEED_CRON, fillFeedGap } from './data/sources';
import { syncMonitor } from './data/xmonitor';
import { syncXPush } from './data/xpush';
import { heartbeat, HEALTH_CRON, runHealthCheck } from './data/health';
import { verifyMediaPath } from '@autopilot/core';
import { servePage } from './landing';

const app = new Hono<AppEnv>();

const tooLarge = (c: Context) => c.json({ error: 'Request too large' }, 413);
const browserLimit = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
const ingestLimit = bodyLimit({ maxSize: 512 * 1024, onError: tooLarge });
const uploadLimit = bodyLimit({ maxSize: 1_500_000, onError: tooLarge });

app.use('/api/*', securityHeaders);
// The fetcher (HMAC), X and TwitterAPIs (HMAC) and Telegram (secret token header) are not browsers, so they skip the origin check.
app.use('/api/*', (c, next) =>
  c.req.path.startsWith('/api/ingest') || c.req.path === '/api/x/webhook' || c.req.path === '/api/x/monitor'
    ? ingestLimit(c, next)
    : c.req.path === '/api/telegram/webhook' || c.req.path.startsWith('/api/meta/') // Telegram and Meta servers, signed
    ? browserLimit(c, next)
    : originCheck(c, async () => {
      // bodyLimit answers 413 by returning a Response: keep it, or Hono reports an unfinished context (500).
      const res = await (c.req.path === '/api/media/upload' ? uploadLimit : browserLimit)(c, next);
      if (res instanceof Response) c.res = res;
    }));

app.route('/api/ingest', ingest);
app.route('/api/telegram/webhook', telegramWebhook);
app.route('/api/x/webhook', xWebhook);
app.route('/api/x/monitor', xMonitorHook);
app.route('/api/oauth/callback', oauthCallback);
app.route('/api/meta', meta);
app.get('/api/public/deletion/:code', async (c) => {
  const s = await deletionStatus(c.env, c.req.param('code'));
  return s ? c.json({ status: 'done', at: s.at, removed: s.removed }) : c.json({ error: 'Unknown code.' }, 404);
});

// Signed one-hour links to uploaded images, for platforms that fetch images themselves. Nothing else is public.
app.get('/m/:id/:exp/:sig', async (c) => {
  const { id, exp, sig } = c.req.param();
  const nope = () => c.body(null, 404, { 'cache-control': 'no-store' });
  if (!/^md_[a-f0-9]{32}$/.test(id) || !(await verifyMediaPath(mediaKey(c.env), id, exp, sig))) return nope();
  const row = await c.env.DB.prepare('SELECT m.mime, b.data FROM media m JOIN media_blob b ON b.media_id = m.id WHERE m.id = ?')
    .bind(id).first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!row || !/^image\/(jpeg|png|webp|gif)$/.test(row.mime)) return nope();
  return c.body(new Uint8Array(row.data as ArrayBuffer), 200, {
    'content-type': row.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'cross-origin',
  });
});

// "/" and "/index.html" run the Worker first (wrangler.jsonc): landing page or app (src/landing.ts).
app.on(['GET', 'HEAD'], ['/', '/index.html'], (c) => servePage(c.req.raw, c.env));

// What the sign-in screens need to know before anyone is signed in.
app.get('/api/public/config', async (c) => c.json(
  { email: emailOn(c.env), signupsOpen: !(await getSwitch(c.env, 'signups_closed')), bot: botReady(c.env) ? c.env.TG_BOT_USERNAME ?? null : null },
  200, { 'cache-control': 'public, max-age=60' },
));

app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
  // The admin can close sign-ups (Admin › Switches). Existing accounts still sign in.
  if (c.req.method === 'POST' && c.req.path === '/api/auth/sign-up/email' && (await getSwitch(c.env, 'signups_closed'))) {
    return c.json({ message: 'Sign-ups are closed for now. Try again later.' }, 403);
  }
  return createAuth(c.env).handler(c.req.raw);
});

const api = new Hono<AppEnv>();
api.use('*', requireWorkspace);

api.get('/me', async (c) => {
  const u = await c.env.DB.prepare(`SELECT id, name, email, emailVerified, COALESCE((SELECT accountId FROM "account" WHERE userId = ?1 AND providerId = 'telegram' LIMIT 1),
       (SELECT chat_id FROM tg_link WHERE workspace_id = ?2)) AS tg FROM "user" WHERE id = ?1`).bind(c.var.userId, c.var.workspaceId)
    .first<{ id: string; name: string; email: string; emailVerified: number; tg: string | null }>();
  const user = u && { id: u.id, name: u.name, email: isPlaceholder(u.email) ? null : u.email, emailVerified: !!u.emailVerified, telegramId: u.tg };
  const workspace = await c.env.DB.prepare('SELECT id, name, plan FROM workspace WHERE id = ?').bind(c.var.workspaceId).first();
  return c.json({ user, workspace, emailOn: emailOn(c.env), ...((await isAdmin(c.env, c.var.userId)) && { isAdmin: true }) });
});

api.route('/', keys);
api.route('/', models);
api.route('/', sources);
api.route('/', studio);
api.route('/', voices);
api.route('/', media);
api.route('/', publish);
api.route('/', automations);
api.route('/', telegram);
api.route('/', oauth);
api.route('/', account);
api.route('/admin', admin);
api.route('/', activity);

app.route('/api', api);

app.notFound((c) => c.json({ error: 'Not found' }, 404));
app.onError((err, c) => {
  // Never echo internal errors: they can contain request data.
  console.error('unhandled', err instanceof Error ? err.name : 'error');
  return c.json({ error: 'Something went wrong' }, 500);
});

// Crons (wrangler.jsonc): the publisher and automations each every minute, as separate triggers so each gets its own
// CPU and subrequest budget.
// Logs counts only, never post text or errors with data. Health runs hourly with its own budget. Each run first leaves
// a heartbeat, so Admin and the health cron can tell when one stops.
const scheduled: ExportedHandlerScheduledHandler<AppEnv['Bindings']> = (event, env, ctx) => {
  if (event.cron === HEALTH_CRON) {
    ctx.waitUntil(syncXPush(env)); // instant X alerts: nothing to do until the admin sets them up
    ctx.waitUntil(syncMonitor(env)); // the free alert: the same
    ctx.waitUntil(runHealthCheck(env).then((t) => { if (t.alerts) console.log('health', JSON.stringify(t)); }));
    return;
  }
  if (event.cron === FEED_CRON) {
    ctx.waitUntil(fillFeedGap(env).then((added) => { if (added) console.log('feed', added); }));
    return;
  }
  if (event.cron === AUTOMATION_CRON) {
    ctx.waitUntil(heartbeat(env, 'automation').then(() => runAutomation(env)).then((t) => { if (t.scanned || t.outcome) console.log('automation', JSON.stringify(t)); }));
    return;
  }
  ctx.waitUntil(heartbeat(env, 'publisher').then(() => runScheduled(env)).then((t) => { if (t.sent || t.retry || t.failed) console.log('cron', JSON.stringify(t)); }));
};

export default Object.assign(app, { scheduled });
