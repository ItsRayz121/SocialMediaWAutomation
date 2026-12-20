import { betterAuth } from 'better-auth';
import { trustedOrigins, type Env } from './env';
import { newId, now } from './ids';
import { emailOn, sendActionEmail } from './data/email';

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
    emailAndPassword: {
      enabled: true, minPasswordLength: 10, maxPasswordLength: 128,
      // Sign-in never waits for verification: email may be off, and an unverified account only loses admin rights.
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      ...(emailOn(env) && {
        sendResetPassword: async ({ user, url }) => sendActionEmail(env, {
          to: user.email, subject: 'Reset your Quilark password', action: 'Choose a new password', url,
          intro: 'Someone asked to reset the password for this Quilark account.',
          outro: 'The link works for one hour. If it wasn’t you, ignore this email: your password stays the same.',
        }),
      }),
    },
    ...(emailOn(env) && {
      emailVerification: {
        sendOnSignUp: true,
        autoSignInAfterVerification: true,
        expiresIn: 24 * 60 * 60,
        sendVerificationEmail: async ({ user, url }) => sendActionEmail(env, {
          to: user.email, subject: 'Confirm your email for Quilark', action: 'Confirm email', url,
          intro: 'Confirm this email address for your Quilark account.',
          outro: 'The link works for 24 hours. If you didn’t sign up, ignore this email.',
        }),
      },
    }),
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
        '/request-password-reset': { window: 3600, max: 5 },
        '/send-verification-email': { window: 3600, max: 5 },
        '/reset-password': { window: 600, max: 10 },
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
