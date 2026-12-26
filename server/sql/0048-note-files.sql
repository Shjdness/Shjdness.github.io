-- A file is immutable. Removing a reference leaves old revisions and offline copies valid.
CREATE TABLE IF NOT EXISTS note_files (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 5242880),
    digest TEXT NOT NULL CHECK (length(digest)=64),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS note_files_owner_order ON note_files(owner_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS note_files_in_notes ON feeds(uid,updated_at DESC,id DESC)
    WHERE kind IN ('memo','diary') AND instr(content,'/note-files/')>0;

INSERT INTO info(key,value) VALUES('migration_version','48') ON CONFLICT(key) DO UPDATE SET value='48';
