-- Flatbase v1.4.0: Email verification tokens and user verification timestamp

ALTER TABLE _cms_users ADD COLUMN email_verified_at TEXT;

CREATE TABLE IF NOT EXISTS _cms_email_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES _cms_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_cms_email_verifications_user
  ON _cms_email_verifications(user_id);
