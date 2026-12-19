-- Media library. Stock picks are stored by reference (url); uploads, cards and AI images
-- keep their bytes in media_blob (D1 rows max out at 2 MB, files are capped at 1.5 MB).
CREATE TABLE media (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('stock', 'upload', 'card', 'ai')),
  mime TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  url TEXT,
  thumb TEXT,
  alt TEXT NOT NULL DEFAULT '',
  provider TEXT,
  attribution TEXT NOT NULL DEFAULT '',
  license_url TEXT,
  source_url TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX media_ws_idx ON media(workspace_id, created_at DESC);

CREATE TABLE media_blob (
  media_id TEXT PRIMARY KEY NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  data BLOB NOT NULL
);

ALTER TABLE draft ADD COLUMN media_json TEXT NOT NULL DEFAULT '[]';
