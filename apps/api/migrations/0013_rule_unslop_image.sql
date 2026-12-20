-- Automation rules can rewrite drafts with the Unslop step and make an image before asking or posting.
ALTER TABLE rule ADD COLUMN unslop INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rule ADD COLUMN image INTEGER NOT NULL DEFAULT 0;
