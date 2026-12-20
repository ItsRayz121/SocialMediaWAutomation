-- A plan per workspace. The admin sets it by hand for now; a payment provider can set the same column later.
ALTER TABLE workspace ADD COLUMN plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro'));
