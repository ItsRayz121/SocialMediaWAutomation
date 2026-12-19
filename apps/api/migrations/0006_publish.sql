-- Channels (where posts go) and the post queue.
CREATE TABLE channel (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_ciphertext TEXT NOT NULL,
  secret_masked TEXT NOT NULL DEFAULT '',
  last_ok_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX channel_ws_idx ON channel(workspace_id, created_at);

-- Text and media are copied when queued, so later edits to the draft don't change a scheduled post.
CREATE TABLE post (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL REFERENCES draft(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channel(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  text TEXT NOT NULL,
  media_json TEXT NOT NULL DEFAULT '[]',
  scheduled_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'canceled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  result_url TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX post_due_idx ON post(status, next_at);
CREATE INDEX post_ws_idx ON post(workspace_id, scheduled_at DESC);
CREATE INDEX post_draft_idx ON post(draft_id);
