ALTER TABLE life_events ADD COLUMN repeat_rule TEXT NOT NULL DEFAULT 'none';
ALTER TABLE life_events ADD COLUMN repeat_until INTEGER;
ALTER TABLE life_events ADD COLUMN reminder INTEGER;
CREATE INDEX IF NOT EXISTS life_repeat_owner ON life_events(owner_id, repeat_until) WHERE deleted=0 AND repeat_rule!='none';
ALTER TABLE note_media ADD COLUMN archived_at INTEGER;
INSERT INTO info(key,value) VALUES('migration_version','46') ON CONFLICT(key) DO UPDATE SET value='46';
