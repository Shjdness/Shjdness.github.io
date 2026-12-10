CREATE TABLE IF NOT EXISTS note_media (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    digest TEXT NOT NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    thumbnail INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS note_media_owner_order ON note_media(owner_id,created_at DESC,id DESC);

CREATE TABLE IF NOT EXISTS note_media_refs (
    media_id TEXT NOT NULL REFERENCES note_media(id),
    feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
    PRIMARY KEY(media_id,feed_id)
);
CREATE INDEX IF NOT EXISTS note_media_refs_feed ON note_media_refs(feed_id);

-- Publication adds approvals in the same transaction after writing the article.
CREATE TRIGGER IF NOT EXISTS note_media_refs_on_content_change
AFTER UPDATE OF content ON feeds
WHEN OLD.content IS NOT NEW.content
BEGIN
    DELETE FROM note_media_refs WHERE feed_id=NEW.id;
END;

INSERT INTO info(key,value) VALUES('migration_version','42') ON CONFLICT(key) DO UPDATE SET value='42';
