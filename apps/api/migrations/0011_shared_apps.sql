-- Quilark's own developer apps per network, set by the admin, so users can "Sign in" without an app of their own.
-- The client secret is sealed with the vault key. Caps are posts per UTC day (0 = no posts).
CREATE TABLE platform_app (
  platform TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  secret_masked TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  ws_daily_cap INTEGER NOT NULL DEFAULT 10,
  daily_cap INTEGER NOT NULL DEFAULT 200,
  updated_at INTEGER NOT NULL
);

-- Which app a sign-in started with ('own' or 'shared'), so the callback and later refreshes use the same one.
ALTER TABLE oauth_state ADD COLUMN app_source TEXT NOT NULL DEFAULT 'own';
ALTER TABLE oauth_grant ADD COLUMN app_source TEXT NOT NULL DEFAULT 'own';
