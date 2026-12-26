import { Hono } from "hono";
import type { PortableSchemaSnapshot } from "@shared/types";
import { FLATBASE_VERSION } from "@shared/version";
import { logActivity } from "../lib/activity";
import { applySchemaDiff, buildSchemaSnapshot, diffSchemaSnapshot } from "../lib/codegen";
import { HttpError, mapSqliteError } from "../lib/db";
import { getSchema, quoteIdent } from "../lib/schema";
import { requireAdmin, requireAuth, type AppVariables } from "../middleware/auth";

export const backupRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

backupRoutes.use("*", requireAuth, requireAdmin, async (c, next) => {
  if (c.get("user")?.scoped_tenant) {
    throw new HttpError(403, "FORBIDDEN", "Tenant-scoped keys cannot access workspace-wide backups.");
  }
  await next();
});

const BACKUP_PREFIX = "_yunus_backups/";
const SAFE_KEY_RE = /^[a-zA-Z0-9._-]{1,120}$/;

function isSafeBackupKey(key: string): boolean {
  return SAFE_KEY_RE.test(key) && !key.includes("..") && key.endsWith(".json");
}

export interface BackupSummary {
  key: string;
  size: number;
  uploaded: string;
  version: string | null;
  collections: number;
  rows: number;
}

export async function createD1BackupSnapshot(
  env: Env,
  actor?: { id: string; email: string } | null
): Promise<BackupSummary> {
  if (!env.STORAGE) {
    throw new HttpError(
      503,
      "R2_NOT_CONFIGURED",
      "Cloudflare R2 storage (STORAGE binding) is required for backups."
    );
  }

  const schema = await getSchema(env.DB, { forceRefresh: true });
  const portableSchema = buildSchemaSnapshot(schema);
  const userCollections = Object.values(schema.collections).filter(
    (c) => !c.isSystem && c.type === "table"
  );

  const data: Record<string, Record<string, unknown>[]> = {};
  let totalRows = 0;

  for (const col of userCollections) {
    const res = await env.DB.prepare(`SELECT * FROM ${quoteIdent(col.collection)}`).all<
      Record<string, unknown>
    >();
    const rows = res.results ?? [];
    data[col.collection] = rows;
    totalRows += rows.length;
  }

  const createdAt = new Date().toISOString();
  const safeStamp = createdAt.replace(/[:.]/g, "-");
  const filename = `backup-${safeStamp}.json`;
  const storageKey = `${BACKUP_PREFIX}${filename}`;

  const payload = JSON.stringify(
    {
      format: "flatbase-backup-v1",
      version: FLATBASE_VERSION,
      created_at: createdAt,
      created_by: actor?.email ?? "scheduled",
      schema: portableSchema,
      data,
    },
    null,
    2
  );

  const bytes = new TextEncoder().encode(payload);
  await env.STORAGE.put(storageKey, bytes, {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
    customMetadata: {
      version: FLATBASE_VERSION,
      collections: String(userCollections.length),
      rows: String(totalRows),
    },
  });

  return {
    key: filename,
    size: bytes.byteLength,
    uploaded: createdAt,
    version: FLATBASE_VERSION,
    collections: userCollections.length,
    rows: totalRows,
  };
}

/**
 * Deletes older D1 backup snapshots in R2 beyond the most recent `retainCount`.
 */
export async function pruneD1Backups(env: Env, retainCount: number): Promise<number> {
  if (!env.STORAGE || retainCount < 1) return 0;
  const listed = await env.STORAGE.list({ prefix: BACKUP_PREFIX, limit: 200 });
  const objects = listed.objects
    .filter((obj) => isSafeBackupKey(obj.key.slice(BACKUP_PREFIX.length)))
    .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime());

  if (objects.length <= retainCount) return 0;
  const toDelete = objects.slice(retainCount).map((obj) => obj.key);
  await Promise.all(toDelete.map((key) => env.STORAGE.delete(key)));
  return toDelete.length;
}

backupRoutes.get("/", async (c) => {
  if (!c.env.STORAGE) {
    return c.json({ data: [], meta: { storage_enabled: false } });
  }

  const listed = await c.env.STORAGE.list({ prefix: BACKUP_PREFIX, limit: 100 });
  const backups: BackupSummary[] = listed.objects
    .map((obj) => ({
      key: obj.key.slice(BACKUP_PREFIX.length),
      size: obj.size,
      uploaded: obj.uploaded.toISOString(),
      version: obj.customMetadata?.version ?? null,
      collections: Number(obj.customMetadata?.collections ?? 0),
      rows: Number(obj.customMetadata?.rows ?? 0),
    }))
    .sort((a, b) => b.uploaded.localeCompare(a.uploaded));

  return c.json({ data: backups, meta: { storage_enabled: true } });
});

backupRoutes.post("/", async (c) => {
  const user = c.get("user")!;
  const summary = await createD1BackupSnapshot(c.env, { id: user.id, email: user.email });
  await logActivity(c.env.DB, {
    action: "create",
    collection: "_cms_settings",
    item: summary.key,
    user,
    comment: `Created D1 backup snapshot (${summary.collections} collections, ${summary.rows} rows)`,
  });
  return c.json({ data: summary }, 201);
});

backupRoutes.get("/:key/download", async (c) => {
  if (!c.env.STORAGE) {
    throw new HttpError(503, "R2_NOT_CONFIGURED", "Cloudflare R2 storage is not configured.");
  }
  const key = c.req.param("key");
  if (!isSafeBackupKey(key)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Invalid backup key.");
  }
  const obj = await c.env.STORAGE.get(`${BACKUP_PREFIX}${key}`);
  if (!obj) {
    throw new HttpError(404, "NOT_FOUND", `Backup "${key}" not found.`);
  }
  return new Response(obj.body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${key}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
});

backupRoutes.delete("/:key", async (c) => {
  if (!c.env.STORAGE) {
    throw new HttpError(503, "R2_NOT_CONFIGURED", "Cloudflare R2 storage is not configured.");
  }
  const key = c.req.param("key");
  if (!isSafeBackupKey(key)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Invalid backup key.");
  }
  await c.env.STORAGE.delete(`${BACKUP_PREFIX}${key}`);
  await logActivity(c.env.DB, {
    action: "delete",
    collection: "_cms_settings",
    item: key,
    user: c.get("user"),
    comment: `Deleted D1 backup snapshot "${key}"`,
  });
  return c.json({ data: { key, deleted: true } });
});

backupRoutes.post("/:key/restore", async (c) => {
  if (!c.env.STORAGE) {
    throw new HttpError(503, "R2_NOT_CONFIGURED", "Cloudflare R2 storage is not configured.");
  }
  const key = c.req.param("key");
  if (!isSafeBackupKey(key)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Invalid backup key.");
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    dryRun?: boolean;
    confirm?: boolean;
  };

  const obj = await c.env.STORAGE.get(`${BACKUP_PREFIX}${key}`);
  if (!obj) {
    throw new HttpError(404, "NOT_FOUND", `Backup "${key}" not found.`);
  }

  let parsed: {
    format?: string;
    version?: string;
    created_at?: string;
    schema?: PortableSchemaSnapshot;
    data?: Record<string, Record<string, unknown>[]>;
  };
  try {
    parsed = JSON.parse(await obj.text());
  } catch {
    throw new HttpError(400, "INVALID_PAYLOAD", "Backup file is not valid JSON.");
  }
  if (
    (parsed.format !== "flatbase-backup-v1" && parsed.format !== "yunus-backup-v1") ||
    !parsed.schema ||
    !parsed.data
  ) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Unrecognized backup snapshot format.");
  }

  const currentSchema = await getSchema(c.env.DB, { forceRefresh: true });
  const diff = diffSchemaSnapshot(currentSchema, parsed.schema);
  const additiveChanges = diff.collectionsToCreate.length + diff.fieldsToAdd.length;
  const collectionNames = Object.keys(parsed.data);
  const totalRows = collectionNames.reduce(
    (acc, col) => acc + (Array.isArray(parsed.data![col]) ? parsed.data![col]!.length : 0),
    0
  );

  if (body.dryRun === true || body.confirm !== true) {
    return c.json({
      data: {
        key,
        dryRun: true,
        created_at: parsed.created_at ?? null,
        collections: collectionNames.length,
        totalRows,
        schemaChanges: additiveChanges,
      },
    });
  }

  // Apply non-destructive schema additions first
  if (additiveChanges > 0) {
    await applySchemaDiff(c.env.DB, currentSchema, parsed.schema, { allowDestructive: false });
  }
  const refreshedSchema = await getSchema(c.env.DB, { forceRefresh: true });

  let restoredRows = 0;
  let restoredCollections = 0;

  try {
    for (const colName of collectionNames) {
      const colSchema = refreshedSchema.collections[colName];
      if (!colSchema || colSchema.isSystem || colSchema.type !== "table") continue;
      const rows = parsed.data[colName];
      if (!Array.isArray(rows) || rows.length === 0) {
        restoredCollections++;
        continue;
      }

      const validFieldSet = new Set(colSchema.fields.map((f) => f.name));
      const qTable = quoteIdent(colSchema.collection);

      for (let i = 0; i < rows.length; i += 50) {
        const chunk = rows.slice(i, i + 50);
        const stmts: D1PreparedStatement[] = [];
        for (const row of chunk) {
          const cols = Object.keys(row).filter((k) => validFieldSet.has(k));
          if (cols.length === 0) continue;
          const colList = cols.map(quoteIdent).join(", ");
          const placeholders = cols.map(() => "?").join(", ");
          const vals = cols.map((k) => (row[k] === undefined ? null : row[k]));
          stmts.push(
            c.env.DB.prepare(`INSERT OR REPLACE INTO ${qTable} (${colList}) VALUES (${placeholders})`).bind(
              ...vals
            )
          );
        }
        if (stmts.length > 0) {
          await c.env.DB.batch(stmts);
          restoredRows += stmts.length;
        }
      }
      restoredCollections++;
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_settings",
    item: key,
    user: c.get("user"),
    comment: `Restored D1 backup "${key}" (${restoredCollections} collections, ${restoredRows} rows)`,
  });

  return c.json({
    data: {
      key,
      dryRun: false,
      restoredCollections,
      restoredRows,
    },
  });
});
