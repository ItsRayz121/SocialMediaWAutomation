-- Set while the user has blocked (stopped) the bot in Telegram. The link stays, so unblocking or tapping Start
-- brings it back without a new code.
ALTER TABLE tg_link ADD COLUMN blocked_at INTEGER;
-- Where a rule's image comes from when images are on: 'ai' (own image model) or 'site' (the story's own page).
ALTER TABLE rule ADD COLUMN image_from TEXT NOT NULL DEFAULT 'ai';
