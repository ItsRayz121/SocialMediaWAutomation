-- Studio: prompt forks, house style, drafts with per-platform variants.
CREATE TABLE prompt (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  base_id TEXT,
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  platforms_json TEXT NOT NULL DEFAULT '["any"]',
  system TEXT NOT NULL DEFAULT '',
  template TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX prompt_ws_idx ON prompt(workspace_id, updated_at DESC);

CREATE TABLE style (
  workspace_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  house_style TEXT NOT NULL DEFAULT '',
  banned_json TEXT NOT NULL DEFAULT '[]',
  tone TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

-- item_id has no foreign key: items are pruned after 30 days, drafts keep their copied source fields.
CREATE TABLE draft (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  item_id TEXT,
  title TEXT NOT NULL,
  source_title TEXT,
  source_url TEXT,
  source_summary TEXT,
  prompt_id TEXT,
  platforms_json TEXT NOT NULL DEFAULT '["x"]',
  variants_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'posted', 'failed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX draft_ws_idx ON draft(workspace_id, updated_at DESC);
CREATE INDEX draft_item_idx ON draft(workspace_id, item_id);
