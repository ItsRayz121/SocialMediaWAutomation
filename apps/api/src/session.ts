import type { MiddlewareHandler } from 'hono';
import { createAuth } from './auth';
import type { AppEnv } from './env';

export const requireWorkspace: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: 'Sign in required' }, 401);
  const ws = await c.env.DB.prepare(
    'SELECT workspace_id FROM workspace_member WHERE user_id = ? ORDER BY rowid LIMIT 1',
  ).bind(session.user.id).first<{ workspace_id: string }>();
  if (!ws) return c.json({ error: 'No workspace' }, 403);
  c.set('userId', session.user.id);
  c.set('workspaceId', ws.workspace_id);
  await next();
};
