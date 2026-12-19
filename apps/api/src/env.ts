export interface Env {
  DB: D1Database;
  VAULT_KEY: string; // base64, 32 bytes. Worker secret only.
  VAULT_KEY_VERSION?: string; // defaults to "1"
  VAULT_KEYS_OLD?: string; // JSON {"1":"base64..."} during rotation
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  TRUSTED_ORIGINS: string; // comma separated
  ENVIRONMENT: string;
}

export interface Vars {
  userId: string;
  workspaceId: string;
}

export type AppEnv = { Bindings: Env; Variables: Vars };

export const trustedOrigins = (env: Env) =>
  env.TRUSTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
