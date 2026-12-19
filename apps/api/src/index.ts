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
import { media } from './routes/media';
import { publish, runScheduled } from './routes/publish';

const app = new Hono<AppEnv>();

const tooLarge = (c: Context) => c.json({ error: 'Request too large' }, 413);
const browserLimit = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
const ingestLimit = bodyLimit({ maxSize: 512 * 1024, onError: tooLarge });
const uploadLimit = bodyLimit({ maxSize: 1_500_000, onError: tooLarge });

app.use('/api/*', securityHeaders);
// The fetcher is not a browser: it is authenticated by HMAC, so it skips the origin check.
app.use('/api/*', (c, next) =>
  c.req.path.startsWith('/api/ingest')
    ? ingestLimit(c, next)
    : originCheck(c, async () => {
      // bodyLimit answers 413 by returning a Response: keep it, or Hono reports an unfinished context (500).
      const res = await (c.req.path === '/api/media/upload' ? uploadLimit : browserLimit)(c, next);
      if (res instanceof Response) c.res = res;
    }));

app.route('/api/ingest', ingest);

app.on(['GET', 'POST'], '/api/auth/*', (c) => createAuth(c.env).handler(c.req.raw));

const api = new Hono<AppEnv>();
api.use('*', requireWorkspace);

api.get('/me', async (c) => {
  const user = await c.env.DB.prepare('SELECT id, name, email FROM "user" WHERE id = ?').bind(c.var.userId).first();
  const workspace = await c.env.DB.prepare('SELECT id, name FROM workspace WHERE id = ?').bind(c.var.workspaceId).first();
  return c.json({ user, workspace });
});

api.route('/', keys);
api.route('/', models);
api.route('/', sources);
api.route('/', studio);
api.route('/', media);
api.route('/', publish);

app.route('/api', api);

app.notFound((c) => c.json({ error: 'Not found' }, 404));
app.onError((err, c) => {
  // Never echo internal errors: they can contain request data.
  console.error('unhandled', err instanceof Error ? err.name : 'error');
  return c.json({ error: 'Something went wrong' }, 500);
});

// Cron (wrangler.jsonc triggers): sends due posts. Logs counts only, never post text or errors with data.
const scheduled: ExportedHandlerScheduledHandler<AppEnv['Bindings']> = (_event, env, ctx) => {
  ctx.waitUntil(runScheduled(env).then((t) => { if (t.sent || t.retry || t.failed) console.log('cron', JSON.stringify(t)); }));
};

export default Object.assign(app, { scheduled });
