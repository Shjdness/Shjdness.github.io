CREATE TABLE IF NOT EXISTS life_events (
 owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 id TEXT NOT NULL,
 revision TEXT NOT NULL,
 content TEXT NOT NULL,
 category TEXT NOT NULL,
 start_at INTEGER NOT NULL,
 end_at INTEGER NOT NULL,
 all_day INTEGER NOT NULL,
 location TEXT NOT NULL,
 notes TEXT NOT NULL,
 todo_id INTEGER REFERENCES life_todos(id) ON DELETE SET NULL,
 deleted INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(owner_id,id)
);
CREATE INDEX IF NOT EXISTS life_events_window ON life_events(owner_id,deleted,start_at,id);
CREATE INDEX IF NOT EXISTS life_events_link ON life_events(todo_id);
