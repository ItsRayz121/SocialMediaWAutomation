-- Calls and tokens per AI key per month (UTC), shown on the AI keys page. key_id 'quilark' is the built-in free model.
CREATE TABLE ai_usage (
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  key_id TEXT NOT NULL,
  month TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, key_id, month)
);
