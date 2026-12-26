-- No raw tokens, device names, addresses or user agents are retained.
CREATE TABLE IF NOT EXISTS login_sessions (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, session_id)
);
CREATE INDEX IF NOT EXISTS login_sessions_expiry ON login_sessions(expires_at);
-- Older seven-day tokens have no jti. A wildcard covers all such tokens of one account.
CREATE TABLE IF NOT EXISTS legacy_session_revocations (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS legacy_session_expiry ON legacy_session_revocations(expires_at);
