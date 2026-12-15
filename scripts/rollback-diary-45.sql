-- Manual only. Preserve later edits and never change other record types.
UPDATE feeds SET title=h.old_title FROM diary_title_history_45 h
WHERE feeds.id=h.feed_id AND feeds.uid=h.owner_id AND feeds.kind='diary'
AND feeds.created_at=h.created_at AND feeds.title IS h.new_title;
