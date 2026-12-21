export interface Env {
  DB: D1Database;
  ASSETS: Fetcher; // web/dist (wrangler.jsonc assets.binding)
  VAULT_KEY: string; // base64, 32 bytes. Worker secret only.
  VAULT_KEY_VERSION?: string; // defaults to "1"
  VAULT_KEYS_OLD?: string; // JSON {"1":"base64..."} during rotation
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  TRUSTED_ORIGINS: string; // comma separated
  ENVIRONMENT: string;
  PEXELS_KEY?: string; // app-level stock keys, Worker secrets only
  PIXABAY_KEY?: string;
  UNSPLASH_KEY?: string;
  INGEST_SECRET?: string; // HMAC secret shared with the GitHub Actions fetcher. Worker secret only.
  TG_BOT_TOKEN?: string; // the app's own companion bot. Worker secret only.
  TG_WEBHOOK_SECRET?: string; // sent by Telegram in x-telegram-bot-api-secret-token. Worker secret only.
  TG_BOT_USERNAME?: string; // public bot name for t.me links (var)
  /** Cloudflare Browser Run (production only): photographs headline cards. Free plan: 10 minutes a day. */
  BROWSER?: { quickAction(action: 'screenshot', opts: Record<string, unknown>): Promise<Response> };
  AI?: { run(model: string, input: unknown): Promise<any> }; // Workers AI binding (production only): the built-in free model
  RESEND_API_KEY?: string; // account email (verification, reset). Worker secret. Off when unset (data/email.ts).
  EMAIL_FROM?: string; // var, e.g. "Quilark <hello@quilark.xyz>"
  CF_API_TOKEN?: string; // Account Analytics: Read only. Worker secret. Lets the admin see usage (data/health.ts).
  CF_ACCOUNT_ID?: string; // var
  ADMIN_EMAIL?: string; // the one admin account's email. Worker secret (see data/admin.ts).
  APP_URL?: string; // public app address for links in messages; defaults to BETTER_AUTH_URL
}

export interface Vars {
  userId: string;
  sessionId: string;
  workspaceId: string;
}

export type AppEnv = { Bindings: Env; Variables: Vars };

export const trustedOrigins = (env: Env) =>
  env.TRUSTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
