-- Images that automation rules make. They have their own small allowance and go after 3 days unless a queued post
-- or a draft waiting for approval still uses them, so they never fill the 40-image Studio library.
ALTER TABLE media ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
