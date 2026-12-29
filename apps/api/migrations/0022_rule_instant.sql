-- 1: the rule writes each matching story as soon as it arrives, instead of spreading its posts over the day.
ALTER TABLE rule ADD COLUMN instant INTEGER NOT NULL DEFAULT 0;
