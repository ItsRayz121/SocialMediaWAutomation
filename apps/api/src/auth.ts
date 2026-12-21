import { verifyInitData } from '@autopilot/core';
import { betterAuth, type BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { trustedOrigins, type Env } from './env';
import { newId, now } from './ids';
import { audit } from './data/audit';
import { emailOn, sendActionEmail } from './data/email';
import { enterFromTelegram, firstWorkspace, isPlaceholder } from './data/telegram-account';

export async function createWorkspace(env: Env, userId: string): Promise<string> {
  const wsId = newId('ws');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO workspace (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').bind(wsId, 'My workspace', userId, now()),
    env.DB.prepare("INSERT INTO workspace_member (workspace_id, user_id, role) VALUES (?, ?, 'owner')").bind(wsId, userId),
  ]);
  return wsId;
}

/**
 * Sign-in for the app opened inside Telegram. Telegram signs who opened it, and they get a normal session for their
 * account: the one that started in Telegram, or the one their chat is linked to. First time here: one is made for them.
 */
const telegramSignIn = (env: Env) => ({
  id: 'telegram-mini-app',
  endpoints: {
    signInTelegram: createAuthEndpoint('/sign-in/telegram', { method: 'POST' }, async (ctx) => {
      const initData = (ctx.body as { initData?: unknown } | undefined)?.initData;
      const who = env.TG_BOT_TOKEN ? await verifyInitData(initData, env.TG_BOT_TOKEN, 10 * 60_000) : null;
      if (!who) throw new APIError('UNAUTHORIZED', { message: 'Telegram didn’t confirm who you are.' });
      const entry = await enterFromTelegram(env, who);
      if (entry.state === 'closed') throw new APIError('FORBIDDEN', { message: 'Sign-ups are closed for now. Try again later.' });
      if (entry.state === 'many') throw new APIError('UNAUTHORIZED', { message: 'This Telegram is linked to more than one account. Sign in with your email.' });
      const user = await ctx.context.internalAdapter.findUserById(entry.userId);
      if (!user) throw new APIError('UNAUTHORIZED', { message: 'Could not find your account.' });
      const session = await ctx.context.internalAdapter.createSession(user.id);
      if (!session) throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Could not sign in.' });
      await setSessionCookie(ctx, { session, user });
      const ws = await firstWorkspace(env, user.id);
      if (ws) await audit(env, ws, user.id, 'telegram.signin').run();
      return ctx.json({ ok: true });
    }),
  },
}) satisfies BetterAuthPlugin;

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
        sendResetPassword: async ({ user, url }) => isPlaceholder(user.email) ? undefined : sendActionEmail(env, {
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
        sendVerificationEmail: async ({ user, url }) => isPlaceholder(user.email) ? undefined : sendActionEmail(env, {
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
    plugins: [telegramSignIn(env)],
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-in/telegram': { window: 60, max: 10 },
        '/sign-up/email': { window: 3600, max: 10 },
        '/request-password-reset': { window: 3600, max: 5 },
        '/send-verification-email': { window: 3600, max: 5 },
        '/reset-password': { window: 600, max: 10 },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Reserved for accounts that start in Telegram; those are made without this hook.
            if (isPlaceholder(user.email)) throw new APIError('BAD_REQUEST', { message: 'Enter a valid email.' });
          },
          after: async (user) => {
            await createWorkspace(env, user.id);
          },
        },
      },
    },
  });
}
