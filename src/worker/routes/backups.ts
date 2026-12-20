import { Hono } from "hono";
import { YUNUS_VERSION } from "@shared/version";
import { logActivity } from "../lib/activity";
import { buildSchemaSnapshot } from "../lib/codegen";
import { HttpError } from "../lib/db";
import { getSchema, quoteIdent } from "../lib/schema";
import { requireAdmin, requireAuth, type AppVariables } from "../middleware/auth";

export const backupRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

backupRoutes.use("*", requireAuth, requireAdmin);

const BACKUP_PREFIX = "_yunus_backups/";
const SAFE_KEY_RE = /^[a-zA-Z0-9._-]{1,120}$/;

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
      format: "yunus-backup-v1",
      version: YUNUS_VERSION,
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
      version: YUNUS_VERSION,
      collections: String(userCollections.length),
      rows: String(totalRows),
    },
  });

  return {
    key: filename,
    size: bytes.byteLength,
    uploaded: createdAt,
    version: YUNUS_VERSION,
    collections: userCollections.length,
    rows: totalRows,
  };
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
  if (!SAFE_KEY_RE.test(key)) {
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
  if (!SAFE_KEY_RE.test(key)) {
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
