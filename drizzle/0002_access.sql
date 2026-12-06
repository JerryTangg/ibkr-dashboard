CREATE TABLE IF NOT EXISTS access_bootstrap (id INTEGER PRIMARY KEY CHECK(id=1), claim TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS access_config (id INTEGER PRIMARY KEY CHECK(id=1), owner_id TEXT NOT NULL, password_hash TEXT NOT NULL, answer_hash TEXT NOT NULL, question TEXT NOT NULL, version TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS access_sessions (token_hash TEXT PRIMARY KEY NOT NULL, actor TEXT NOT NULL, version TEXT NOT NULL, created_at INTEGER NOT NULL, last_active_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS access_sessions_actor ON access_sessions(actor);
CREATE TABLE IF NOT EXISTS access_attempts (key TEXT PRIMARY KEY NOT NULL, bucket INTEGER NOT NULL, attempts INTEGER NOT NULL);
