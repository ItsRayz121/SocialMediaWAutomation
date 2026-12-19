import { betterAuth } from 'better-auth';
import { trustedOrigins, type Env } from './env';
import { newId, now } from './ids';

export function createAuth(env: Env) {
  const secure = env.BETTER_AUTH_URL.startsWith('https://');
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    trustedOrigins: trustedOrigins(env),
    emailAndPassword: { enabled: true, minPasswordLength: 10, maxPasswordLength: 128 },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    advanced: {
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure },
    },
    telemetry: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const wsId = newId('ws');
            await env.DB.batch([
              env.DB.prepare('INSERT INTO workspace (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').bind(wsId, 'My workspace', user.id, now()),
              env.DB.prepare("INSERT INTO workspace_member (workspace_id, user_id, role) VALUES (?, ?, 'owner')").bind(wsId, user.id),
            ]);
          },
        },
      },
    },
  });
}
