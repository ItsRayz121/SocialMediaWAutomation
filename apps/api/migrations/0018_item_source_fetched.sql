-- Automation scans read only a source's new items (source_id, then fetched_at) instead of every stored item.
CREATE INDEX item_source_fetched_idx ON item(source_id, fetched_at);
