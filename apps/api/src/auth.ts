import { betterAuth } from 'better-auth';
import { trustedOrigins, type Env } from './env';
import { newId, now } from './ids';

export async function createWorkspace(env: Env, userId: string): Promise<string> {
  const wsId = newId('ws');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO workspace (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').bind(wsId, 'My workspace', userId, now()),
    env.DB.prepare("INSERT INTO workspace_member (workspace_id, user_id, role) VALUES (?, ?, 'owner')").bind(wsId, userId),
  ]);
  return wsId;
}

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
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure },
    },
    telemetry: { enabled: false },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 3600, max: 10 },
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await createWorkspace(env, user.id);
          },
        },
      },
    },
  });
}
