-- Small server-wide settings, e.g. which webhook the companion bot is registered with (stored as a hash).
CREATE TABLE app_setting (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
