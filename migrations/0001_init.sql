-- Yunus CMS System Schema (v1.0 Baseline)
-- All system tables use the `_cms_` prefix so user tables remain completely untouched.

CREATE TABLE IF NOT EXISTS _cms_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  project_name TEXT NOT NULL DEFAULT 'Flatbase',
  default_theme TEXT NOT NULL DEFAULT 'paper',
  schema_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO _cms_settings (id, project_name, default_theme, schema_version)
VALUES (1, 'Flatbase', 'paper', 1);

CREATE TABLE IF NOT EXISTS _cms_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS _cms_tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  quotas TEXT NOT NULL DEFAULT '{}',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS _cms_roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  icon TEXT,
  description TEXT,
  admin_access INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO _cms_roles (id, name, icon, description, admin_access)
VALUES
  ('admin', 'Administrator', 'shield', 'Full administrative access to all collections and settings.', 1),
  ('public', 'Public', 'globe', 'Unauthenticated public access role.', 0);

CREATE TABLE IF NOT EXISTS _cms_policies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  admin_access INTEGER NOT NULL DEFAULT 0,
  app_access INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO _cms_policies (id, name, admin_access, app_access, description)
VALUES
  ('admin_policy', 'Admin Policy', 1, 1, 'Full system access policy'),
  ('public_policy', 'Public Policy', 0, 0, 'Default public access policy');

CREATE TABLE IF NOT EXISTS _cms_role_policies (
  id TEXT PRIMARY KEY,
  role_id TEXT NOT NULL REFERENCES _cms_roles(id) ON DELETE CASCADE,
  policy_id TEXT NOT NULL REFERENCES _cms_policies(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO _cms_role_policies (id, role_id, policy_id, sort)
VALUES
  ('rp_admin', 'admin', 'admin_policy', 0),
  ('rp_public', 'public', 'public_policy', 0);

CREATE TABLE IF NOT EXISTS _cms_permissions (
  id TEXT PRIMARY KEY,
  policy_id TEXT NOT NULL REFERENCES _cms_policies(id) ON DELETE CASCADE,
  collection TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'read', 'update', 'delete')),
  permissions TEXT,
  validation TEXT,
  presets TEXT,
  fields TEXT
);

CREATE TABLE IF NOT EXISTS _cms_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  role_id TEXT NOT NULL REFERENCES _cms_roles(id),
  tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'invited')),
  token_hash TEXT UNIQUE,
  last_access TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES _cms_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES _cms_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT '["*"]',
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS _cms_user_invites (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role_id TEXT NOT NULL REFERENCES _cms_roles(id),
  tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE SET NULL,
  invited_by TEXT REFERENCES _cms_users(id) ON DELETE SET NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS _cms_collections (
  collection TEXT PRIMARY KEY,
  icon TEXT,
  note TEXT,
  display_template TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  singleton INTEGER NOT NULL DEFAULT 0,
  sort INTEGER,
  group_name TEXT
);

CREATE TABLE IF NOT EXISTS _cms_fields (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  field TEXT NOT NULL,
  interface TEXT,
  options TEXT,
  display TEXT,
  display_options TEXT,
  readonly INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  sort INTEGER,
  width TEXT DEFAULT 'full',
  note TEXT,
  required INTEGER NOT NULL DEFAULT 0,
  UNIQUE(collection, field)
);

CREATE TABLE IF NOT EXISTS _cms_relations (
  id TEXT PRIMARY KEY,
  many_collection TEXT NOT NULL,
  many_field TEXT NOT NULL,
  one_collection TEXT,
  one_field TEXT,
  one_collection_field TEXT,
  junction_field TEXT,
  sort_field TEXT,
  one_deselect_action TEXT DEFAULT 'nullify',
  UNIQUE(many_collection, many_field)
);

CREATE TABLE IF NOT EXISTS _cms_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent TEXT REFERENCES _cms_folders(id) ON DELETE SET NULL,
  tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_files (
  id TEXT PRIMARY KEY,
  storage_key TEXT NOT NULL UNIQUE,
  filename_download TEXT NOT NULL,
  title TEXT,
  type TEXT NOT NULL,
  filesize INTEGER NOT NULL DEFAULT 0,
  folder TEXT REFERENCES _cms_folders(id) ON DELETE SET NULL,
  description TEXT,
  tags TEXT,
  tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE SET NULL,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  uploaded_by TEXT REFERENCES _cms_users(id) ON DELETE SET NULL,
  uploaded_on TEXT NOT NULL DEFAULT (datetime('now')),
  modified_on TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_activity (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  collection TEXT NOT NULL,
  item TEXT,
  actor_id TEXT REFERENCES _cms_users(id) ON DELETE SET NULL,
  actor_email TEXT,
  comment TEXT,
  payload TEXT,
  timestamp TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_webhooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'POST' CHECK (method IN ('POST', 'PUT', 'PATCH')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  collections TEXT NOT NULL,
  actions TEXT NOT NULL,
  headers TEXT,
  secret TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES _cms_webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  collection TEXT NOT NULL,
  item TEXT,
  request_url TEXT NOT NULL,
  response_status INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  response_body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_revisions (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  item TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'restore')),
  data TEXT NOT NULL,
  delta TEXT,
  actor_id TEXT REFERENCES _cms_users(id) ON DELETE SET NULL,
  actor_email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _cms_bookmarks (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT REFERENCES _cms_users(id) ON DELETE CASCADE,
  is_shared INTEGER NOT NULL DEFAULT 0,
  query TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS _cms_flows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('event', 'schedule', 'manual')),
  trigger_config TEXT NOT NULL DEFAULT '{}',
  operations TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS _cms_flow_runs (
  id TEXT PRIMARY KEY,
  flow_id TEXT NOT NULL REFERENCES _cms_flows(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('success', 'error', 'skipped')),
  trigger_payload TEXT,
  steps_output TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_cms_users_tenant ON _cms_users(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cms_sessions_user ON _cms_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_cms_sessions_expires ON _cms_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_cms_api_keys_user ON _cms_api_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_cms_api_keys_hash ON _cms_api_keys(key_hash);
CREATE INDEX IF NOT EXISTS idx_cms_user_invites_email ON _cms_user_invites(email);
CREATE INDEX IF NOT EXISTS idx_cms_permissions_lookup ON _cms_permissions(policy_id, collection, action);
CREATE INDEX IF NOT EXISTS idx_cms_fields_collection ON _cms_fields(collection);
CREATE INDEX IF NOT EXISTS idx_cms_folders_tenant ON _cms_folders(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cms_files_folder ON _cms_files(folder);
CREATE INDEX IF NOT EXISTS idx_cms_files_tenant ON _cms_files(tenant_id, visibility);
CREATE INDEX IF NOT EXISTS idx_cms_files_uploaded ON _cms_files(uploaded_on DESC);
CREATE INDEX IF NOT EXISTS idx_cms_activity_time ON _cms_activity(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_cms_activity_collection ON _cms_activity(collection, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_cms_webhooks_status ON _cms_webhooks(status);
CREATE INDEX IF NOT EXISTS idx_cms_webhook_deliveries_hook ON _cms_webhook_deliveries(webhook_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_revisions_lookup ON _cms_revisions(collection, item, version DESC);
CREATE INDEX IF NOT EXISTS idx_cms_bookmarks_collection ON _cms_bookmarks(collection, user_id);
CREATE INDEX IF NOT EXISTS idx_cms_flow_runs_flow ON _cms_flow_runs(flow_id, created_at DESC);
