-- Same as 0020 (which covers the official X API only) for accounts read through any provider: two add requests at once
-- can't both create the same source.
CREATE UNIQUE INDEX source_owned_x_account ON source(owner_workspace_id, url) WHERE owner_workspace_id IS NOT NULL AND catalog_id = 'x-account';
