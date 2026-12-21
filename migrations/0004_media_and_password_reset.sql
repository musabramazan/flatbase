-- 0004_media_and_password_reset.sql
-- 1. Optional media metadata columns on _cms_files (video/audio duration, dimensions, fps, poster frame).
-- 2. Single-use hashed password reset tokens table (_cms_password_resets).

ALTER TABLE _cms_files ADD COLUMN duration_sec REAL;
ALTER TABLE _cms_files ADD COLUMN width INTEGER;
ALTER TABLE _cms_files ADD COLUMN height INTEGER;
ALTER TABLE _cms_files ADD COLUMN fps REAL;
ALTER TABLE _cms_files ADD COLUMN poster_file_id TEXT REFERENCES _cms_files(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS _cms_password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES _cms_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_cms_password_resets_user ON _cms_password_resets(user_id);
