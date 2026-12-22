-- Admin-set: priority workspaces get their stories written and their posts sent first when the free plan is busy.
ALTER TABLE workspace ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
