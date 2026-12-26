import { FLATBASE_VERSION } from "@shared/version";
import { clearSchemaCache } from "./schema";
import { clearMultitenancyCache } from "./tenants";

export interface SystemMigrationInfo {
  name: string;
  description: string;
}

interface SystemMigrationDef extends SystemMigrationInfo {
  /** Fast structural check to detect if already applied (even without d1_migrations row). */
  isApplied: (db: D1Database) => Promise<boolean>;
  /** Idempotent applier safe to re-run on partially migrated DBs. */
  apply: (db: D1Database) => Promise<void>;
}

async function tableExists(db: D1Database, tableName: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .bind(tableName)
    .first<{ ok: number }>()
    .catch(() => null);
  return Boolean(row?.ok);
}

async function getTableColumns(db: D1Database, tableName: string): Promise<Set<string>> {
  const res = await db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all<{ name: string }>()
    .catch(() => null);
  return new Set((res?.results ?? []).map((r) => r.name));
}

async function addColumnIfMissing(
  db: D1Database,
  tableName: string,
  columnName: string,
  alterSql: string
): Promise<void> {
  const cols = await getTableColumns(db, tableName);
  if (!cols.has(columnName)) {
    await db.prepare(alterSql).run();
  }
}

async function ensureD1MigrationsTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS d1_migrations (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         name TEXT UNIQUE,
         applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
       )`
    )
    .run();
}

const SYSTEM_MIGRATIONS: SystemMigrationDef[] = [
  {
    name: "0002_baas_primitives.sql",
    description:
      "Granular & publishable API keys, tenant-scoped Flows/Webhooks, encrypted secrets (_cms_env_secrets), public write rate limits/Turnstile, field validation, and public read caching.",
    isApplied: async (db) => {
      const [hasSecretsTable, keyCols, flowCols, hookCols, colCols, fieldCols] = await Promise.all([
        tableExists(db, "_cms_env_secrets"),
        getTableColumns(db, "_cms_api_keys"),
        getTableColumns(db, "_cms_flows"),
        getTableColumns(db, "_cms_webhooks"),
        getTableColumns(db, "_cms_collections"),
        getTableColumns(db, "_cms_fields"),
      ]);
      return (
        hasSecretsTable &&
        keyCols.has("key_type") &&
        keyCols.has("tenant_id") &&
        keyCols.has("allowed_origins") &&
        flowCols.has("tenant_id") &&
        hookCols.has("tenant_id") &&
        colCols.has("public_write_rate_limit") &&
        colCols.has("require_turnstile") &&
        colCols.has("public_cache_ttl") &&
        fieldCols.has("validation")
      );
    },
    apply: async (db) => {
      // 1. Granular & publishable API keys
      await addColumnIfMissing(
        db,
        "_cms_api_keys",
        "key_type",
        `ALTER TABLE _cms_api_keys ADD COLUMN key_type TEXT NOT NULL DEFAULT 'secret' CHECK (key_type IN ('secret', 'publishable'))`
      );
      await addColumnIfMissing(
        db,
        "_cms_api_keys",
        "tenant_id",
        `ALTER TABLE _cms_api_keys ADD COLUMN tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE`
      );
      await addColumnIfMissing(
        db,
        "_cms_api_keys",
        "allowed_origins",
        `ALTER TABLE _cms_api_keys ADD COLUMN allowed_origins TEXT`
      );
      await db
        .prepare(`CREATE INDEX IF NOT EXISTS idx_cms_api_keys_tenant ON _cms_api_keys(tenant_id)`)
        .run();

      // 2. Tenant-scoped Flows & Webhooks
      await addColumnIfMissing(
        db,
        "_cms_flows",
        "tenant_id",
        `ALTER TABLE _cms_flows ADD COLUMN tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE`
      );
      await addColumnIfMissing(
        db,
        "_cms_webhooks",
        "tenant_id",
        `ALTER TABLE _cms_webhooks ADD COLUMN tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE`
      );
      await db
        .prepare(`CREATE INDEX IF NOT EXISTS idx_cms_flows_tenant ON _cms_flows(tenant_id)`)
        .run();
      await db
        .prepare(`CREATE INDEX IF NOT EXISTS idx_cms_webhooks_tenant ON _cms_webhooks(tenant_id)`)
        .run();

      // 3. Encrypted Flow / Integration Secrets
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS _cms_env_secrets (
             id TEXT PRIMARY KEY,
             tenant_id TEXT REFERENCES _cms_tenants(id) ON DELETE CASCADE,
             name TEXT NOT NULL,
             ciphertext TEXT NOT NULL,
             iv TEXT NOT NULL,
             created_by TEXT REFERENCES _cms_users(id) ON DELETE SET NULL,
             created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
             updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
             UNIQUE(tenant_id, name)
           )`
        )
        .run();
      await db
        .prepare(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_cms_env_secrets_global_name
           ON _cms_env_secrets(name) WHERE tenant_id IS NULL`
        )
        .run();

      // 4. Collection-level public write hardening & read caching
      await addColumnIfMissing(
        db,
        "_cms_collections",
        "public_write_rate_limit",
        `ALTER TABLE _cms_collections ADD COLUMN public_write_rate_limit INTEGER`
      );
      await addColumnIfMissing(
        db,
        "_cms_collections",
        "require_turnstile",
        `ALTER TABLE _cms_collections ADD COLUMN require_turnstile INTEGER NOT NULL DEFAULT 0`
      );
      await addColumnIfMissing(
        db,
        "_cms_collections",
        "public_cache_ttl",
        `ALTER TABLE _cms_collections ADD COLUMN public_cache_ttl INTEGER NOT NULL DEFAULT 0`
      );

      // 5. Field-level validation metadata
      await addColumnIfMissing(
        db,
        "_cms_fields",
        "validation",
        `ALTER TABLE _cms_fields ADD COLUMN validation TEXT`
      );
    },
  },
  {
    name: "0003_auth_rotation_grace.sql",
    description:
      "Refresh token rotation grace window columns (rotated_at, replaced_by_session_id) on _cms_sessions for concurrent BFF/SSR refreshes.",
    isApplied: async (db) => {
      const cols = await getTableColumns(db, "_cms_sessions");
      return cols.has("rotated_at") && cols.has("replaced_by_session_id");
    },
    apply: async (db) => {
      await addColumnIfMissing(
        db,
        "_cms_sessions",
        "rotated_at",
        `ALTER TABLE _cms_sessions ADD COLUMN rotated_at TEXT`
      );
      await addColumnIfMissing(
        db,
        "_cms_sessions",
        "replaced_by_session_id",
        `ALTER TABLE _cms_sessions ADD COLUMN replaced_by_session_id TEXT`
      );
      await db
        .prepare(
          `CREATE INDEX IF NOT EXISTS idx_cms_sessions_replaced_by ON _cms_sessions(replaced_by_session_id)`
        )
        .run();
    },
  },
  {
    name: "0004_media_and_password_reset.sql",
    description:
      "Media metadata columns (duration_sec, width, height, fps, poster_file_id) on _cms_files and _cms_password_resets table for single-use password reset tokens.",
    isApplied: async (db) => {
      const [fileCols, hasResetTable] = await Promise.all([
        getTableColumns(db, "_cms_files"),
        tableExists(db, "_cms_password_resets"),
      ]);
      return (
        hasResetTable &&
        fileCols.has("duration_sec") &&
        fileCols.has("width") &&
        fileCols.has("height") &&
        fileCols.has("fps") &&
        fileCols.has("poster_file_id")
      );
    },
    apply: async (db) => {
      await addColumnIfMissing(
        db,
        "_cms_files",
        "duration_sec",
        `ALTER TABLE _cms_files ADD COLUMN duration_sec REAL`
      );
      await addColumnIfMissing(
        db,
        "_cms_files",
        "width",
        `ALTER TABLE _cms_files ADD COLUMN width INTEGER`
      );
      await addColumnIfMissing(
        db,
        "_cms_files",
        "height",
        `ALTER TABLE _cms_files ADD COLUMN height INTEGER`
      );
      await addColumnIfMissing(
        db,
        "_cms_files",
        "fps",
        `ALTER TABLE _cms_files ADD COLUMN fps REAL`
      );
      await addColumnIfMissing(
        db,
        "_cms_files",
        "poster_file_id",
        `ALTER TABLE _cms_files ADD COLUMN poster_file_id TEXT REFERENCES _cms_files(id) ON DELETE SET NULL`
      );
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS _cms_password_resets (
             id TEXT PRIMARY KEY,
             user_id TEXT NOT NULL REFERENCES _cms_users(id) ON DELETE CASCADE,
             token_hash TEXT NOT NULL UNIQUE,
             expires_at TEXT NOT NULL,
             used_at TEXT,
             created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           )`
        )
        .run();
      await db
        .prepare(
          `CREATE INDEX IF NOT EXISTS idx_cms_password_resets_user ON _cms_password_resets(user_id)`
        )
        .run();
    },
  },
  {
    name: "0005_email_verification.sql",
    description:
      "Adds email_verified_at column on _cms_users and _cms_email_verifications table for single-use email verification tokens.",
    isApplied: async (db) => {
      const [userCols, hasVerifyTable] = await Promise.all([
        getTableColumns(db, "_cms_users"),
        tableExists(db, "_cms_email_verifications"),
      ]);
      return hasVerifyTable && userCols.has("email_verified_at");
    },
    apply: async (db) => {
      await addColumnIfMissing(
        db,
        "_cms_users",
        "email_verified_at",
        `ALTER TABLE _cms_users ADD COLUMN email_verified_at TEXT`
      );
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS _cms_email_verifications (
             id TEXT PRIMARY KEY,
             user_id TEXT NOT NULL REFERENCES _cms_users(id) ON DELETE CASCADE,
             token_hash TEXT NOT NULL UNIQUE,
             expires_at TEXT NOT NULL,
             created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           )`
        )
        .run();
      await db
        .prepare(
          `CREATE INDEX IF NOT EXISTS idx_cms_email_verifications_user ON _cms_email_verifications(user_id)`
        )
        .run();
    },
  },
  {
    name: "0006_visual_editor_sites.sql",
    description:
      "Adds nullable visual_editor_sites JSON column on _cms_settings for single-tenant Visual Editor site configurations.",
    isApplied: async (db) => {
      const cols = await getTableColumns(db, "_cms_settings");
      return cols.has("visual_editor_sites");
    },
    apply: async (db) => {
      await addColumnIfMissing(
        db,
        "_cms_settings",
        "visual_editor_sites",
        `ALTER TABLE _cms_settings ADD COLUMN visual_editor_sites TEXT`
      );
    },
  },
];

export interface SystemMigrationStatus {
  version: string;
  applied: string[];
  pending: SystemMigrationInfo[];
  upToDate: boolean;
}

export async function getSystemMigrationStatus(db: D1Database): Promise<SystemMigrationStatus> {
  const applied: string[] = [];
  const pending: SystemMigrationInfo[] = [];

  if (await tableExists(db, "_cms_users")) {
    applied.push("0001_init.sql");
  }

  for (const mig of SYSTEM_MIGRATIONS) {
    if (await mig.isApplied(db)) {
      applied.push(mig.name);
    } else {
      pending.push({ name: mig.name, description: mig.description });
    }
  }

  return {
    version: FLATBASE_VERSION,
    applied,
    pending,
    upToDate: pending.length === 0,
  };
}

export async function applyPendingSystemMigrations(db: D1Database): Promise<{
  appliedNow: string[];
  status: SystemMigrationStatus;
}> {
  await ensureD1MigrationsTable(db);
  const appliedNow: string[] = [];

  if (await tableExists(db, "_cms_users")) {
    await db
      .prepare(`INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)`)
      .bind("0001_init.sql")
      .run();
  }

  for (const mig of SYSTEM_MIGRATIONS) {
    const already = await mig.isApplied(db);
    if (!already) {
      await mig.apply(db);
      appliedNow.push(mig.name);
    }
    await db
      .prepare(`INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)`)
      .bind(mig.name)
      .run();
  }

  if (appliedNow.length > 0) {
    clearSchemaCache();
    clearMultitenancyCache(db);
  }

  const status = await getSystemMigrationStatus(db);
  return { appliedNow, status };
}
