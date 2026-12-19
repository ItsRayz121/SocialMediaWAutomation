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

const app = new Hono<AppEnv>();

const tooLarge = (c: Context) => c.json({ error: 'Request too large' }, 413);
const browserLimit = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
const ingestLimit = bodyLimit({ maxSize: 512 * 1024, onError: tooLarge });

app.use('/api/*', securityHeaders);
// The fetcher is not a browser: it is authenticated by HMAC, so it skips the origin check.
app.use('/api/*', (c, next) =>
  c.req.path.startsWith('/api/ingest') ? ingestLimit(c, next) : originCheck(c, async () => { await browserLimit(c, next); }));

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

app.route('/api', api);

app.notFound((c) => c.json({ error: 'Not found' }, 404));
app.onError((err, c) => {
  // Never echo internal errors: they can contain request data.
  console.error('unhandled', err instanceof Error ? err.name : 'error');
  return c.json({ error: 'Something went wrong' }, 500);
});

export default app;
