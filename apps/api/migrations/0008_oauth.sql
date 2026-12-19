-- Phase 7: sign-in channels with the user's own developer apps.

-- One developer app per platform per workspace. The client secret is sealed with the vault key.
CREATE TABLE oauth_app (
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  client_id TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  secret_masked TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, platform)
);

-- The state sent to the platform; only its hash is stored. Single use, 10 minutes.
CREATE TABLE oauth_state (
  state_hash TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Tokens between the redirect and the user picking a page or board. Sealed; 15 minutes; deleted when used.
CREATE TABLE oauth_grant (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  accounts_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_grant_ws_idx ON oauth_grant(workspace_id);

-- When a sign-in channel stops working unless refreshed or connected again, and when we last warned about it.
ALTER TABLE channel ADD COLUMN token_expires_at INTEGER;
ALTER TABLE channel ADD COLUMN token_warned_at INTEGER;
CREATE INDEX channel_expiry_idx ON channel(token_expires_at) WHERE token_expires_at IS NOT NULL;
