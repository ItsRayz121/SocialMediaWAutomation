-- Copy a style: a style card read from pasted example posts, picked per automation (and in Studio).
CREATE TABLE voice (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  card TEXT NOT NULL,
  examples_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX voice_ws_idx ON voice(workspace_id, created_at);

-- Deleting a style puts its automations back on the house style.
ALTER TABLE rule ADD COLUMN voice_id TEXT REFERENCES voice(id) ON DELETE SET NULL;
