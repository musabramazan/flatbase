-- 0003_auth_rotation_grace.sql
-- Adds refresh token rotation grace window columns to _cms_sessions so parallel SSR/BFF
-- requests across multi-isolate Workers do not race into 401 logouts.

ALTER TABLE _cms_sessions ADD COLUMN rotated_at TEXT;
ALTER TABLE _cms_sessions ADD COLUMN replaced_by_session_id TEXT;
CREATE INDEX IF NOT EXISTS idx_cms_sessions_replaced_by ON _cms_sessions(replaced_by_session_id);
