import type { MiddlewareHandler } from 'hono';
import { createAuth, createWorkspace } from './auth';
import type { AppEnv } from './env';

export const requireWorkspace: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await createAuth(c.env).api.getSession({
    headers: c.req.raw.headers,
    // This call can't send a renewed cookie. If it renewed the session, /api/auth/get-session would skip its own turn and
    // the browser's cookie would run out after 30 days even for someone who uses the app daily.
    query: { disableRefresh: true },
  });
  if (!session) return c.json({ error: 'Sign in required' }, 401);
  const ws = await c.env.DB.prepare(
    'SELECT workspace_id FROM workspace_member WHERE user_id = ? ORDER BY rowid LIMIT 1',
  ).bind(session.user.id).first<{ workspace_id: string }>();
  // Self-heal: if the sign-up hook failed, the user still gets a workspace.
  const workspaceId = ws?.workspace_id ?? (await createWorkspace(c.env, session.user.id));
  c.set('userId', session.user.id);
  c.set('sessionId', session.session.id);
  c.set('workspaceId', workspaceId);
  await next();
};
