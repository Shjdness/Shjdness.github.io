ALTER TABLE life_events ADD COLUMN image_ids TEXT NOT NULL DEFAULT '[]';
INSERT INTO info(key,value) VALUES('migration_version','44') ON CONFLICT(key) DO UPDATE SET value='44';
