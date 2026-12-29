PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sync_clock (id INTEGER PRIMARY KEY CHECK(id=1), cursor INTEGER NOT NULL);
INSERT OR IGNORE INTO sync_clock VALUES (1, 0);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','working','waiting','done')),
  parent_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  read_through INTEGER NOT NULL DEFAULT 0,
  dot_latest INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS tasks_order ON tasks(updated_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('user','progress','result','question','completion','summary','status')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS entries_task_seq ON entries(task_id,seq);

CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, epoch TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, bucket INTEGER NOT NULL, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TRIGGER IF NOT EXISTS task_added AFTER INSERT ON tasks BEGIN
  UPDATE sync_clock SET cursor=cursor+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS task_changed AFTER UPDATE ON tasks BEGIN
  UPDATE sync_clock SET cursor=cursor+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS task_removed AFTER DELETE ON tasks BEGIN
  UPDATE sync_clock SET cursor=cursor+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS task_status AFTER UPDATE OF status ON tasks WHEN OLD.status<>NEW.status BEGIN
  INSERT INTO entries(id,task_id,kind,body) VALUES(lower(hex(randomblob(16))),NEW.id,'status',NEW.status);
END;
CREATE TRIGGER IF NOT EXISTS entry_added AFTER INSERT ON entries WHEN NEW.kind<>'status' BEGIN
  UPDATE tasks SET
    updated_at=NEW.created_at,
    dot_latest=CASE WHEN NEW.kind IN ('progress','result','question','completion') THEN NEW.seq ELSE dot_latest END,
    status=CASE
      WHEN NEW.kind='question' THEN 'waiting'
      WHEN NEW.kind='completion' THEN 'done'
      WHEN NEW.kind='user' AND status IN ('waiting','done') THEN 'pending'
      ELSE status END,
    claim=CASE WHEN NEW.kind IN ('question','completion') THEN NULL ELSE claim END
  WHERE id=NEW.task_id;
END;
INSERT OR IGNORE INTO tasks(id,title) VALUES ('main','メイン');

CREATE TABLE IF NOT EXISTS device_links (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, epoch TEXT NOT NULL);
