-- Yunus BaaS Primitives (v1.1)
-- Backwards-compatible with 0001_init.sql (single-tenant and multi-tenant)

-- 1. Granular & publishable API keys
ALTER TABLE _cms_api_keys ADD COLUMN key_type TEXT NOT NULL DEFAULT 'secret'
  CHECK (key_type IN ('secret', 'publishable'));
ALTER TABLE _cms_api_keys ADD COLUMN tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE;
ALTER TABLE _cms_api_keys ADD COLUMN allowed_origins TEXT; -- JSON array of allowed Origin strings (nullable)
CREATE INDEX IF NOT EXISTS idx_cms_api_keys_tenant ON _cms_api_keys(tenant_id);

-- 2. Tenant-scoped Flows & Webhooks
ALTER TABLE _cms_flows ADD COLUMN tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE;
ALTER TABLE _cms_webhooks ADD COLUMN tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_cms_flows_tenant ON _cms_flows(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cms_webhooks_tenant ON _cms_webhooks(tenant_id);

-- 3. Encrypted Flow / Integration Secrets (write-only via API)
CREATE TABLE IF NOT EXISTS _cms_env_secrets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  created_by TEXT REFERENCES _cms_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(tenant_id, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_env_secrets_global_name
  ON _cms_env_secrets(name) WHERE tenant_id IS NULL;

-- 4. Collection-level public write hardening & read caching
ALTER TABLE _cms_collections ADD COLUMN public_write_rate_limit INTEGER; -- max public writes per 10m per IP (nullable = default)
ALTER TABLE _cms_collections ADD COLUMN require_turnstile INTEGER NOT NULL DEFAULT 0;
ALTER TABLE _cms_collections ADD COLUMN public_cache_ttl INTEGER NOT NULL DEFAULT 0; -- seconds, 0 = no-store

-- 5. Field-level validation metadata
ALTER TABLE _cms_fields ADD COLUMN validation TEXT; -- JSON object
