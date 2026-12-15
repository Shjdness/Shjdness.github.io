-- One-time, private owner-only title snapshot. No note bodies or tags copied.
CREATE TABLE IF NOT EXISTS diary_title_history_45 (
    feed_id INTEGER PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    old_title TEXT,
    new_title TEXT NOT NULL
);

INSERT INTO diary_title_history_45(feed_id,owner_id,created_at,old_title,new_title)
SELECT f.id,f.uid,f.created_at,f.title,
    'op.' || substr(strftime('%Y',f.created_at,'unixepoch','+8 hours'),3,2)
    || strftime(' vol.%m pp.%d ',f.created_at,'unixepoch','+8 hours')
    || substr('SunMonTueWedThuFriSat',1+3*CAST(strftime('%w',f.created_at,'unixepoch','+8 hours') AS INTEGER),3) || '.'
FROM feeds f JOIN users u ON u.id=f.uid
WHERE f.kind='diary' AND u.id=1 AND u.openid='121328491' AND u.permission=1
AND NOT EXISTS(SELECT 1 FROM info WHERE key='diary-title-normalization-45')
ON CONFLICT(feed_id) DO NOTHING;

UPDATE feeds SET title=h.new_title
FROM diary_title_history_45 h
WHERE feeds.id=h.feed_id AND feeds.uid=h.owner_id AND feeds.kind='diary'
AND feeds.created_at=h.created_at AND feeds.title IS h.old_title AND feeds.title IS NOT h.new_title
AND NOT EXISTS(SELECT 1 FROM info WHERE key='diary-title-normalization-45');

INSERT INTO info(key,value) VALUES('diary-title-normalization-45','done') ON CONFLICT(key) DO NOTHING;
INSERT INTO info(key,value) VALUES('migration_version','45') ON CONFLICT(key) DO UPDATE SET value='45';
