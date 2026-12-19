-- Telegram companion bot: one linked private chat per workspace, linked with a one-time code.
CREATE TABLE tg_link (
  workspace_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  username TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX tg_link_chat_idx ON tg_link(chat_id);

-- Only the SHA-256 of a code is stored. Single use, 10 minutes.
CREATE TABLE tg_code (
  code_hash TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX tg_code_ws_idx ON tg_code(workspace_id);

-- Automation rules: matching items → draft → ask on Telegram/in app, or post on autopilot.
CREATE TABLE rule (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  source_ids_json TEXT NOT NULL DEFAULT '[]',
  include_json TEXT NOT NULL DEFAULT '[]',
  exclude_json TEXT NOT NULL DEFAULT '[]',
  prompt_id TEXT NOT NULL,
  channel_ids_json TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('approve', 'auto')),
  daily_cap INTEGER NOT NULL DEFAULT 3,
  quiet_start INTEGER,
  quiet_end INTEGER,
  tz TEXT NOT NULL DEFAULT 'UTC',
  max_slop INTEGER NOT NULL DEFAULT 30,
  fail_count INTEGER NOT NULL DEFAULT 0,
  paused_reason TEXT,
  last_scan_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX rule_ws_idx ON rule(workspace_id, created_at);
CREATE INDEX rule_scan_idx ON rule(enabled, last_scan_at);

-- One row per item a rule matched. item_id and draft_id have no foreign keys: items are pruned, drafts can be deleted.
CREATE TABLE automation_run (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES rule(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  item_title TEXT NOT NULL,
  draft_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'drafting', 'awaiting', 'queued', 'skipped', 'capped', 'failed')),
  reason TEXT,
  slop INTEGER,
  regen INTEGER NOT NULL DEFAULT 0,
  tg_message_id INTEGER,
  drafted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (rule_id, item_id)
);
CREATE INDEX run_status_idx ON automation_run(status, created_at);
CREATE INDEX run_ws_idx ON automation_run(workspace_id, created_at DESC);
CREATE INDEX run_rule_drafted_idx ON automation_run(rule_id, drafted_at);
