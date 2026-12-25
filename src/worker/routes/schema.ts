import { Hono } from "hono";
import { z } from "zod";
import type { CollectionSchema, PortableSchemaSnapshot } from "@shared/types";
import { logActivity } from "../lib/activity";
import { dispatchWebhooks } from "../lib/webhooks";
import {
  applySchemaDiff,
  buildSchemaSnapshot,
  diffSchemaSnapshot,
  generateMigrationSql,
  generateTypedClientSdk,
  generateTypeScriptTypes,
} from "../lib/codegen";
import {
  addField,
  createCollection,
  dropCollection,
  dropField,
  updateCollectionMeta,
  updateField,
} from "../lib/ddl";
import { assertCollection, HttpError } from "../lib/db";
import { compileFilter, type QueryContext } from "../lib/query";
import { getEffectivePermission, getReadableCollections } from "../lib/rbac";
import { clearSchemaCache, getSchema, quoteIdent } from "../lib/schema";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const schemaRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

// Scope auth strictly to schema/collections/fields routes (never "*")
schemaRoutes.use("/schema", requireAuth);
schemaRoutes.use("/schema/*", requireAuth, requireAdmin);
schemaRoutes.use("/collections", requireAuth);
schemaRoutes.use("/collections/*", requireAuth);
schemaRoutes.use("/fields", requireAuth, requireAdmin);
schemaRoutes.use("/fields/*", requireAuth, requireAdmin);

const fieldInterfaceEnum = z.enum([
  "input",
  "textarea",
  "numeric",
  "boolean",
  "select-dropdown",
  "datetime",
  "json",
  "select-dropdown-m2o",
  "file",
  "file-image",
]);

const fieldDisplayEnum = z.enum([
  "raw",
  "formatted-value",
  "badge",
  "boolean",
  "color",
  "image",
  "datetime",
  "datetime-relative",
  "link",
  "json",
]);

const foreignKeySchema = z.object({
  table: z.string().trim().min(1),
  column: z.string().trim().min(1).optional(),
  onDelete: z.enum(["CASCADE", "SET NULL", "RESTRICT", "NO ACTION"]).optional(),
});

const fieldValidationSchema = z
  .object({
    format: z.enum(["email", "url", "uuid"]).optional(),
    minLength: z.number().int().min(0).max(100_000).optional(),
    maxLength: z.number().int().min(0).max(100_000).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    pattern: z
      .string()
      .min(1)
      .max(200)
      .refine((pat) => {
        try {
          new RegExp(pat);
          return true;
        } catch {
          return false;
        }
      }, "Invalid regular expression pattern.")
      .optional(),
    enum: z.array(z.union([z.string(), z.number()])).min(1).max(200).optional(),
  })
  .strict();

const createFieldSchema = z.object({
  field: z.string().trim().min(1).max(64),
  sqlType: z.enum(["TEXT", "INTEGER", "REAL", "BOOLEAN"]),
  nullable: z.boolean().optional(),
  defaultValue: z.string().nullable().optional(),
  isUnique: z.boolean().optional(),
  choices: z.array(z.string().trim().min(1)).optional(),
  foreignKey: foreignKeySchema.nullable().optional(),
  interface: fieldInterfaceEnum.nullable().optional(),
  display: fieldDisplayEnum.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  readonly: z.boolean().optional(),
  hidden: z.boolean().optional(),
  required: z.boolean().optional(),
  validation: fieldValidationSchema.nullable().optional(),
});

const updateFieldSchema = z.object({
  newName: z.string().trim().min(1).max(64).optional(),
  sqlType: z.enum(["TEXT", "INTEGER", "REAL", "BOOLEAN"]).optional(),
  nullable: z.boolean().optional(),
  defaultValue: z.string().nullable().optional(),
  isUnique: z.boolean().optional(),
  choices: z.array(z.string().trim().min(1)).nullable().optional(),
  choiceRemap: z.record(z.string(), z.string()).optional(),
  foreignKey: foreignKeySchema.nullable().optional(),
  interface: fieldInterfaceEnum.nullable().optional(),
  display: fieldDisplayEnum.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  readonly: z.boolean().optional(),
  hidden: z.boolean().optional(),
  required: z.boolean().optional(),
  validation: fieldValidationSchema.nullable().optional(),
});

const createCollectionSchema = z.object({
  collection: z.string().trim().min(1).max(64),
  primaryKeyType: z.enum(["autoincrement", "uuid"]).default("autoincrement"),
  note: z.string().max(500).nullable().optional(),
  displayTemplate: z.string().max(200).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  hidden: z.boolean().optional(),
  singleton: z.boolean().optional(),
  sort: z.number().int().nullable().optional(),
  includeStatus: z.boolean().optional(),
  includeTimestamps: z.boolean().optional(),
  publicWriteRateLimit: z.number().int().min(1).max(10_000).nullable().optional(),
  requireTurnstile: z.boolean().optional(),
  publicCacheTtl: z.number().int().min(0).max(86_400).optional(),
  ifNotExists: z.boolean().optional(),
  fields: z.array(createFieldSchema).optional(),
});

const updateCollectionSchema = z.object({
  note: z.string().max(500).nullable().optional(),
  displayTemplate: z.string().max(200).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  hidden: z.boolean().optional(),
  singleton: z.boolean().optional(),
  sort: z.number().int().nullable().optional(),
  publicWriteRateLimit: z.number().int().min(1).max(10_000).nullable().optional(),
  requireTurnstile: z.boolean().optional(),
  publicCacheTtl: z.number().int().min(0).max(86_400).optional(),
});

function projectCollectionFields(
  col: CollectionSchema,
  allowedFields: "*" | string[]
): CollectionSchema {
  if (allowedFields === "*") return col;
  const allowedSet = new Set(allowedFields);
  return {
    ...col,
    fields: col.fields.filter((f) => allowedSet.has(f.name)),
  };
}

// ---------- SCHEMA & CODEGEN ----------

schemaRoutes.get("/schema", async (c) => {
  const user = c.get("user");
  const isAdmin = Boolean(user?.admin_access);
  const forceRefresh = isAdmin && c.req.query("refresh") === "1";
  const snapshot = await getSchema(c.env.DB, { forceRefresh });
  const readable = await getReadableCollections(c.env.DB, user);

  if (isAdmin) {
    return c.json({ data: snapshot });
  }

  const filteredCollections: typeof snapshot.collections = {};
  for (const [name, col] of Object.entries(snapshot.collections)) {
    if (col.isSystem) continue;
    if (readable !== "*" && !readable.has(name)) continue;
    const perm = await getEffectivePermission(c.env.DB, user, name, "read");
    if (!perm.allowed) continue;
    filteredCollections[name] = projectCollectionFields(col, perm.fields);
  }
  const visibleNames = new Set(Object.keys(filteredCollections));
  const filteredRelations = snapshot.relations.filter(
    (r) => visibleNames.has(r.manyCollection) && visibleNames.has(r.oneCollection)
  );

  return c.json({
    data: {
      ...snapshot,
      collections: filteredCollections,
      relations: filteredRelations,
    },
  });
});

schemaRoutes.get("/schema/types.ts", async (c) => {
  const snapshot = await getSchema(c.env.DB);
  const code = generateTypeScriptTypes(snapshot);
  return c.text(code, 200, { "Content-Type": "text/plain; charset=utf-8" });
});

schemaRoutes.get("/schema/sdk.ts", async (c) => {
  const snapshot = await getSchema(c.env.DB);
  const sdk = generateTypedClientSdk(snapshot);
  return c.text(sdk, 200, { "Content-Type": "text/plain; charset=utf-8" });
});

schemaRoutes.get("/schema/export.sql", async (c) => {
  const snapshot = await getSchema(c.env.DB);
  const sql = await generateMigrationSql(c.env.DB, snapshot);
  return c.text(sql, 200, { "Content-Type": "text/plain; charset=utf-8" });
});

schemaRoutes.get("/schema/snapshot", async (c) => {
  const snapshot = await getSchema(c.env.DB);
  return c.json({ data: buildSchemaSnapshot(snapshot) });
});

schemaRoutes.post("/schema/diff", async (c) => {
  const body = (await c.req.json().catch(() => null)) as PortableSchemaSnapshot | null;
  if (!body || !Array.isArray(body.collections)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Expected a PortableSchemaSnapshot payload.");
  }
  const current = await getSchema(c.env.DB);
  return c.json({ data: diffSchemaSnapshot(current, body) });
});

schemaRoutes.post("/schema/apply", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    snapshot?: PortableSchemaSnapshot;
    allowDestructive?: boolean;
  } | null;
  if (!body?.snapshot || !Array.isArray(body.snapshot.collections)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Expected { snapshot, allowDestructive? }.");
  }
  const current = await getSchema(c.env.DB);
  const result = await applySchemaDiff(c.env.DB, current, body.snapshot, {
    allowDestructive: Boolean(body.allowDestructive),
  });
  return c.json({ data: result });
});

/**
 * POST /api/schema/sync — Reconcile raw D1 SQL tables & columns (e.g. created via
 * `wrangler d1 migrations apply`) into `_cms_collections` and `_cms_fields` metadata
 * without mutating any table DDL.
 */
schemaRoutes.post("/schema/sync", async (c) => {
  const snapshot = await getSchema(c.env.DB, { forceRefresh: true });
  const userCollections = Object.values(snapshot.collections).filter((col) => !col.isSystem);

  const stmts: D1PreparedStatement[] = [];
  const stmtKinds: Array<"collection" | "field"> = [];

  for (const col of userCollections) {
    stmts.push(
      c.env.DB.prepare(`INSERT OR IGNORE INTO _cms_collections (collection) VALUES (?)`).bind(
        col.collection
      )
    );
    stmtKinds.push("collection");

    for (let i = 0; i < col.fields.length; i++) {
      const f = col.fields[i]!;
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO _cms_fields (id, collection, field, interface, display, sort)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(crypto.randomUUID(), col.collection, f.name, f.interface, f.display, i + 1)
      );
      stmtKinds.push("field");
    }
  }

  let syncedCollections = 0;
  let syncedFields = 0;

  if (stmts.length > 0) {
    const results = await c.env.DB.batch(stmts);
    for (let i = 0; i < results.length; i++) {
      const changes = results[i]?.meta?.changes ?? 0;
      if (changes > 0) {
        if (stmtKinds[i] === "collection") syncedCollections += changes;
        else syncedFields += changes;
      }
    }
  }

  if (syncedCollections > 0 || syncedFields > 0) {
    clearSchemaCache();
  }

  await logActivity(c.env.DB, {
    action: "ddl",
    collection: "_cms_collections",
    user: c.get("user"),
    comment: `Synced D1 schema metadata (${syncedCollections} collections, ${syncedFields} fields)`,
  });

  return c.json({
    data: {
      syncedCollections,
      syncedFields,
      totalCollections: userCollections.length,
    },
  });
});

// ---------- COLLECTIONS ----------

schemaRoutes.get("/collections", async (c) => {
  const user = c.get("user");
  const isAdmin = Boolean(user?.admin_access);
  const forceRefresh = isAdmin && c.req.query("refresh") === "1";
  const includeSystem = isAdmin && c.req.query("include_system") === "1";
  const includeCounts = c.req.query("counts") === "1";

  const snapshot = await getSchema(c.env.DB, { forceRefresh, includeSystem });
  const readable = await getReadableCollections(c.env.DB, user);

  let collections = Object.values(snapshot.collections);

  if (!includeSystem) {
    collections = collections.filter((col) => !col.isSystem);
  }
  if (!isAdmin && readable !== "*") {
    collections = collections.filter((col) => !col.isSystem && readable.has(col.collection));
  }

  collections.sort((a, b) => {
    const sortA = a.sort ?? 9999;
    const sortB = b.sort ?? 9999;
    if (sortA !== sortB) return sortA - sortB;
    return a.collection.localeCompare(b.collection);
  });

  if (!isAdmin) {
    const ctx: QueryContext = { user: user ?? null, nowIso: new Date().toISOString() };
    const projected = await Promise.all(
      collections.map(async (col) => {
        const perm = await getEffectivePermission(c.env.DB, user, col.collection, "read");
        const nextCol = projectCollectionFields(col, perm.fields);
        if (!includeCounts) return nextCol;
        const policyWhere = compileFilter(snapshot, col, perm.filter, ctx, "t0");
        const whereClause = policyWhere.sql ? ` WHERE ${policyWhere.sql}` : "";
        const row = await c.env.DB.prepare(
          `SELECT COUNT(*) AS count FROM ${quoteIdent(col.collection)} AS "t0"${whereClause}`
        )
          .bind(...policyWhere.bindings)
          .first<{ count: number }>();
        return { ...nextCol, rowCount: row?.count ?? 0 };
      })
    );
    collections = projected;
  } else if (includeCounts && collections.length > 0) {
    const countQueries = collections.map((col) =>
      c.env.DB.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(col.collection)}`)
    );
    const results = await c.env.DB.batch<{ count: number }>(countQueries);
    collections = collections.map((col, idx) => ({
      ...col,
      rowCount: results[idx]?.results?.[0]?.count ?? 0,
    }));
  }

  return c.json({ data: collections });
});

schemaRoutes.get("/collections/:collection", async (c) => {
  const name = c.req.param("collection");
  const user = c.get("user");
  const isAdmin = Boolean(user?.admin_access);
  const snapshot = await getSchema(c.env.DB, {
    includeSystem: isAdmin && name.startsWith("_cms_"),
  });
  const readable = await getReadableCollections(c.env.DB, user);

  const collection = assertCollection(snapshot, name, {
    allowSystem: isAdmin,
  });
  if (!isAdmin && readable !== "*" && !readable.has(collection.collection)) {
    throw new HttpError(403, "FORBIDDEN", `You do not have access to "${name}".`);
  }
  if (!isAdmin) {
    const perm = await getEffectivePermission(c.env.DB, user, collection.collection, "read");
    return c.json({ data: projectCollectionFields(collection, perm.fields) });
  }
  return c.json({ data: collection });
});

schemaRoutes.post("/collections", requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createCollectionSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid collection definition."
    );
  }
  const snapshot = await getSchema(c.env.DB);
  const result = await createCollection(c.env.DB, snapshot, parsed.data);
  if (result.existed) {
    return c.json({ data: result.collection, meta: { sql: [], existed: true } }, 200);
  }
  await logActivity(c.env.DB, {
    action: "ddl",
    collection: result.collection.collection,
    user: c.get("user"),
    comment: `Created collection "${result.collection.collection}"`,
    payload: { sql: result.sql },
  });
  dispatchWebhooks(c, {
    action: "ddl",
    collection: result.collection.collection,
    user: c.get("user"),
    payload: { operation: "create_collection", sql: result.sql },
  });
  return c.json({ data: result.collection, sql: result.sql }, 201);
});

schemaRoutes.patch("/collections/:collection", requireAdmin, async (c) => {
  const name = c.req.param("collection");
  const body = await c.req.json().catch(() => null);
  const parsed = updateCollectionSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid collection update."
    );
  }
  const snapshot = await getSchema(c.env.DB);
  const updated = await updateCollectionMeta(c.env.DB, snapshot, name, parsed.data);
  return c.json({ data: updated });
});

schemaRoutes.delete("/collections/:collection", requireAdmin, async (c) => {
  const name = c.req.param("collection");
  const snapshot = await getSchema(c.env.DB);
  const result = await dropCollection(c.env.DB, snapshot, name);
  await logActivity(c.env.DB, {
    action: "ddl",
    collection: name,
    user: c.get("user"),
    comment: `Dropped collection "${name}"`,
    payload: { sql: result.sql },
  });
  dispatchWebhooks(c, {
    action: "ddl",
    collection: name,
    user: c.get("user"),
    payload: { operation: "drop_collection", sql: result.sql },
  });
  return c.json({ data: { deleted: true, sql: result.sql } });
});

// ---------- FIELDS ----------

schemaRoutes.post("/fields/:collection", async (c) => {
  const collectionName = c.req.param("collection");
  const body = await c.req.json().catch(() => null);
  const parsed = createFieldSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid field definition."
    );
  }
  const snapshot = await getSchema(c.env.DB);
  const result = await addField(c.env.DB, snapshot, collectionName, parsed.data);
  await logActivity(c.env.DB, {
    action: "ddl",
    collection: collectionName,
    item: result.field.name,
    user: c.get("user"),
    comment: `Added field "${result.field.name}"`,
    payload: { sql: result.sql },
  });
  dispatchWebhooks(c, {
    action: "ddl",
    collection: collectionName,
    item: result.field.name,
    user: c.get("user"),
    payload: { operation: "add_field", sql: result.sql },
  });
  return c.json({ data: result.field, sql: result.sql }, 201);
});

schemaRoutes.patch("/fields/:collection/:field", async (c) => {
  const collectionName = c.req.param("collection");
  const fieldName = c.req.param("field");
  const body = await c.req.json().catch(() => null);
  const parsed = updateFieldSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid field update."
    );
  }
  const snapshot = await getSchema(c.env.DB);
  const result = await updateField(c.env.DB, snapshot, collectionName, fieldName, parsed.data);
  await logActivity(c.env.DB, {
    action: "ddl",
    collection: collectionName,
    item: result.field.name,
    user: c.get("user"),
    comment: `Updated field "${fieldName}"`,
    payload: { sql: result.sql },
  });
  dispatchWebhooks(c, {
    action: "ddl",
    collection: collectionName,
    item: result.field.name,
    user: c.get("user"),
    payload: { operation: "update_field", sql: result.sql },
  });
  return c.json({ data: result.field, sql: result.sql });
});

schemaRoutes.delete("/fields/:collection/:field", async (c) => {
  const collectionName = c.req.param("collection");
  const fieldName = c.req.param("field");
  const snapshot = await getSchema(c.env.DB);
  const result = await dropField(c.env.DB, snapshot, collectionName, fieldName);
  await logActivity(c.env.DB, {
    action: "ddl",
    collection: collectionName,
    item: fieldName,
    user: c.get("user"),
    comment: `Dropped field "${fieldName}"`,
    payload: { sql: result.sql },
  });
  dispatchWebhooks(c, {
    action: "ddl",
    collection: collectionName,
    item: fieldName,
    user: c.get("user"),
    payload: { operation: "drop_field", sql: result.sql },
  });
  return c.json({ data: { deleted: true, sql: result.sql } });
});
