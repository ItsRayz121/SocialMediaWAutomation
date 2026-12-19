import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createAuth } from './auth';
import type { AppEnv } from './env';
import { originCheck, securityHeaders } from './security';
import { requireWorkspace } from './session';
import { keys } from './routes/keys';
import { models } from './routes/models';

const app = new Hono<AppEnv>();

app.use('/api/*', securityHeaders, originCheck, bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) }));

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

app.route('/api', api);

app.notFound((c) => c.json({ error: 'Not found' }, 404));
app.onError((err, c) => {
  // Never echo internal errors: they can contain request data.
  console.error('unhandled', err instanceof Error ? err.name : 'error');
  return c.json({ error: 'Something went wrong' }, 500);
});

export default app;
