-- When the rule last told Telegram its daily limit was reached, so it says so at most once a day.
ALTER TABLE rule ADD COLUMN cap_noted_at INTEGER;
