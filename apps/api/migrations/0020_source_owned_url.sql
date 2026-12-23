-- One private X source per account per workspace: two add requests at once can't both create it.
-- Limited to X sources: keyed news APIs could already hold the same URL twice in a workspace.
CREATE UNIQUE INDEX source_owned_x_url ON source(owner_workspace_id, url) WHERE owner_workspace_id IS NOT NULL AND api = 'x';
