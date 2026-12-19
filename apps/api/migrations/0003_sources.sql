-- Sources and items. Public sources (owner_workspace_id IS NULL) are shared and fetched once for everyone.
-- Keyed sources are private to one workspace; their key is sealed with the vault and never leaves the Worker.
CREATE TABLE source (
  id TEXT PRIMARY KEY NOT NULL,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('rss', 'sitemap', 'api')),
  api TEXT,
  catalog_id TEXT,
  title TEXT NOT NULL,
  owner_workspace_id TEXT REFERENCES workspace(id) ON DELETE CASCADE,
  secret_ciphertext TEXT,
  secret_masked TEXT,
  etag TEXT,
  last_modified TEXT,
  last_fetched_at INTEGER,
  last_ok INTEGER,
  last_error TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX source_public_url ON source(url) WHERE owner_workspace_id IS NULL;
CREATE INDEX source_due_idx ON source(owner_workspace_id, last_fetched_at);

CREATE TABLE workspace_source (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  include_json TEXT NOT NULL DEFAULT '[]',
  exclude_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (workspace_id, source_id)
);
CREATE INDEX workspace_source_source_idx ON workspace_source(source_id, enabled);

CREATE TABLE item (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  author TEXT,
  published_at INTEGER,
  sort_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE (source_id, hash)
);
CREATE INDEX item_source_sort_idx ON item(source_id, sort_at DESC);
CREATE INDEX item_fetched_idx ON item(fetched_at);

CREATE TABLE item_state (
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('saved', 'dismissed', 'drafted')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, item_id)
);
CREATE INDEX item_state_item_idx ON item_state(item_id);
