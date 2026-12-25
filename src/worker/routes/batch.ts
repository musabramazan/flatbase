import { Hono } from "hono";
import { z } from "zod";
import type { CollectionSchema, FilterRule } from "@shared/types";
import { logActivity } from "../lib/activity";
import {
  assertCollection,
  assertFields,
  HttpError,
  hydrateRecordScalars,
  mapSqliteError,
} from "../lib/db";
import { dispatchFlows } from "../lib/flows";
import {
  compileFilter,
  compileUserFilterWithRbac,
  escapeLike,
  type QueryContext,
} from "../lib/query";
import { assertPermission, getEffectivePermission } from "../lib/rbac";
import { dispatchRealtime } from "../lib/realtime";
import {
  buildSelectClause,
  hydrateRows,
  parseFieldsParam,
  prepareDeleteWithRbac,
  prepareScalarInsertWithRbac,
  prepareScalarUpdateWithRbac,
} from "../lib/relations";
import { recordRevision } from "../lib/revisions";
import { getSchema, quoteIdent } from "../lib/schema";
import { applyAutoTenantFilter } from "../lib/tenants";
import { dispatchWebhooks } from "../lib/webhooks";
import { enforceRateLimit } from "../lib/rate-limit";
import { type AppVariables } from "../middleware/auth";

export const batchRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const MAX_WRITE_BATCH_OPS = 100;
const MAX_READ_BATCH_QUERIES = 20;

const batchWriteOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("create"),
    collection: z.string().trim().min(1).max(64),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal("update"),
    collection: z.string().trim().min(1).max(64),
    id: z.union([z.string().min(1), z.number().int()]),
    data: z.record(z.string(), z.unknown()).optional(),
    increment: z.record(z.string(), z.number().finite()).optional(),
    where: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    op: z.literal("delete"),
    collection: z.string().trim().min(1).max(64),
    id: z.union([z.string().min(1), z.number().int()]),
  }),
]);

const batchWritePayloadSchema = z.union([
  z.object({
    operations: z.array(batchWriteOpSchema).min(1).max(MAX_WRITE_BATCH_OPS),
  }),
  z.array(batchWriteOpSchema).min(1).max(MAX_WRITE_BATCH_OPS),
]);

const batchQueryItemSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  collection: z.string().trim().min(1).max(64),
  fields: z.string().optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  search: z.string().optional(),
  sort: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).optional(),
});

const batchQueryPayloadSchema = z.union([
  z.object({
    queries: z.array(batchQueryItemSchema).min(1).max(MAX_READ_BATCH_QUERIES),
  }),
  z.array(batchQueryItemSchema).min(1).max(MAX_READ_BATCH_QUERIES),
]);

function coercePkParam(collection: CollectionSchema, rawId: string | number): string | number {
  if (!collection.primaryKey) {
    throw new HttpError(
      400,
      "MISSING_PRIMARY_KEY",
      `Collection "${collection.collection}" has no primary key.`
    );
  }
  const pkField = collection.fields.find((f) => f.name === collection.primaryKey);
  if (pkField && pkField.dataType === "integer") {
    const num = typeof rawId === "number" ? rawId : Number(rawId);
    if (!Number.isInteger(num)) {
      throw new HttpError(
        400,
        "INVALID_PAYLOAD",
        `Invalid integer primary key "${String(rawId)}" for "${collection.collection}".`
      );
    }
    return num;
  }
  return String(rawId);
}

async function projectHydratedWrite(
  db: D1Database,
  collection: CollectionSchema,
  record: Record<string, unknown>,
  writtenBody: Record<string, unknown>,
  ctx: QueryContext
): Promise<Record<string, unknown>> {
  const hydrated = hydrateRecordScalars(collection, record);
  const readPerm = await getEffectivePermission(db, ctx.user, collection.collection, "read");
  if (readPerm.allowed) {
    if (readPerm.fields === "*") return hydrated;
    const allowed = new Set(readPerm.fields);
    if (collection.primaryKey) allowed.add(collection.primaryKey);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(hydrated)) {
      if (allowed.has(k)) out[k] = v;
    }
    return out;
  }
  const fallbackKeys = new Set(Object.keys(writtenBody));
  if (collection.primaryKey) fallbackKeys.add(collection.primaryKey);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(hydrated)) {
    if (fallbackKeys.has(k)) out[k] = v;
  }
  return out;
}

/**
 * POST /api/batch — Atomic multi-operation write transaction backed by D1 DB.batch()
 * with per-operation RBAC, tenant isolation, and field validation.
 */
batchRoutes.post("/batch", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = batchWritePayloadSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Expected 1–100 batch operations."
    );
  }

  const ops = Array.isArray(parsed.data) ? parsed.data : parsed.data.operations;
  const schema = await getSchema(c.env.DB);
  const ctx: QueryContext = { user: c.get("user"), nowIso: new Date().toISOString() };
  const isPublicOrPublishable = !ctx.user || c.get("apiKeyType") === "publishable";

  if (isPublicOrPublishable) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      "POST /api/batch requires authentication. Use POST /api/items/:collection for public writes."
    );
  }

  const preparedStmts: D1PreparedStatement[] = [];
  const metaList: Array<{
    op: "create" | "update" | "delete";
    collection: CollectionSchema;
    stmtIndex: number;
    id?: string | number;
    writtenBody?: Record<string, unknown>;
    hasWhere?: boolean;
  }> = [];
  let hasAnyWhereGuard = false;

  for (const op of ops) {
    const collection = assertCollection(schema, op.collection);
    if (isPublicOrPublishable && collection.requireTurnstile) {
      throw new HttpError(
        403,
        "BOT_VERIFICATION_FAILED",
        `Collection "${collection.collection}" requires Turnstile verification and cannot be written via public batch.`
      );
    }

    if (op.op === "create") {
      const prepared = await prepareScalarInsertWithRbac(c.env.DB, collection, op.data, ctx);
      const stmtIndex = preparedStmts.length;
      preparedStmts.push(prepared.statement);
      metaList.push({ op: "create", collection, stmtIndex, writtenBody: prepared.writtenBody });
    } else if (op.op === "update") {
      const pkVal = coercePkParam(collection, op.id);
      const hasWhere = Boolean(op.where && Object.keys(op.where).length > 0);
      const prepared = await prepareScalarUpdateWithRbac(
        c.env.DB,
        schema,
        collection,
        pkVal,
        op.data ?? {},
        ctx,
        {
          increment: op.increment,
          where: op.where as FilterRule | undefined,
        }
      );
      const stmtIndex = preparedStmts.length;
      preparedStmts.push(prepared.statement);
      if (hasWhere) {
        // Force SQLite to abort and roll back the entire DB.batch() transaction
        // if a concurrent race caused the guarded UPDATE to affect 0 rows.
        hasAnyWhereGuard = true;
        preparedStmts.push(
          c.env.DB.prepare(`SELECT CASE WHEN changes() = 0 THEN json('{') ELSE 1 END AS ok`)
        );
      }
      metaList.push({
        op: "update",
        collection,
        stmtIndex,
        id: pkVal,
        writtenBody: prepared.writtenBody,
        hasWhere,
      });
    } else {
      const pkVal = coercePkParam(collection, op.id);
      const stmt = await prepareDeleteWithRbac(c.env.DB, schema, collection, pkVal, ctx);
      const stmtIndex = preparedStmts.length;
      preparedStmts.push(stmt);
      metaList.push({ op: "delete", collection, stmtIndex, id: pkVal });
    }
  }

  let batchResults: D1Result<Record<string, unknown>>[];
  try {
    batchResults = await c.env.DB.batch<Record<string, unknown>>(preparedStmts);
  } catch (err) {
    if (hasAnyWhereGuard && err instanceof Error && /malformed JSON/i.test(err.message)) {
      throw new HttpError(
        409,
        "CONDITION_FAILED",
        "Conditional where guard failed during atomic batch execution; all batch operations were rolled back."
      );
    }
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const responseItems: Array<Record<string, unknown>> = [];
  for (let i = 0; i < metaList.length; i++) {
    const meta = metaList[i]!;
    const res = batchResults[meta.stmtIndex];

    if (meta.op === "delete") {
      const idStr = String(meta.id);
      responseItems.push({
        op: "delete",
        collection: meta.collection.collection,
        id: meta.id,
        deleted: (res?.meta?.changes ?? 0) > 0,
      });
      await logActivity(c.env.DB, {
        action: "delete",
        collection: meta.collection.collection,
        item: idStr,
        user: ctx.user,
      });
      dispatchWebhooks(c, {
        action: "delete",
        collection: meta.collection.collection,
        item: idStr,
        user: ctx.user,
      });
      dispatchRealtime(c, {
        action: "delete",
        collection: meta.collection.collection,
        item: idStr,
        user: ctx.user,
      });
      dispatchFlows(c, {
        action: "delete",
        collection: meta.collection.collection,
        item: idStr,
        user: ctx.user,
      });
      continue;
    }

    const rawRow = (res?.results?.[0] ?? null) as Record<string, unknown> | null;
    if (!rawRow) {
      if (meta.op === "update" && meta.hasWhere) {
        throw new HttpError(
          409,
          "CONDITION_FAILED",
          `Conditional where guard failed for item "${String(meta.id)}" in "${meta.collection.collection}".`
        );
      }
      throw new HttpError(500, "INTERNAL_SERVER_ERROR", `Batch ${meta.op} did not return a record.`);
    }

    const projected = await projectHydratedWrite(
      c.env.DB,
      meta.collection,
      rawRow,
      meta.writtenBody ?? {},
      ctx
    );
    const pkVal = meta.collection.primaryKey ? rawRow[meta.collection.primaryKey] : meta.id ?? null;
    const pkStr = pkVal !== undefined && pkVal !== null ? String(pkVal) : null;

    responseItems.push({
      op: meta.op,
      collection: meta.collection.collection,
      data: projected,
    });

    if (pkStr) {
      await recordRevision(c.env.DB, {
        collection: meta.collection.collection,
        item: pkStr,
        action: meta.op,
        data: rawRow,
        delta: meta.op === "update" ? meta.writtenBody : undefined,
        user: ctx.user,
      });
    }
    await logActivity(c.env.DB, {
      action: meta.op,
      collection: meta.collection.collection,
      item: pkStr,
      user: ctx.user,
      payload: meta.writtenBody,
    });
    dispatchWebhooks(c, {
      action: meta.op,
      collection: meta.collection.collection,
      item: pkStr,
      user: ctx.user,
      payload: rawRow,
    });
    dispatchRealtime(c, {
      action: meta.op,
      collection: meta.collection.collection,
      item: pkStr,
      user: ctx.user,
      record: rawRow,
    });
    dispatchFlows(c, {
      action: meta.op,
      collection: meta.collection.collection,
      item: pkStr,
      payload: rawRow,
      user: ctx.user,
    });
  }

  return c.json({
    data: responseItems,
    meta: { count: responseItems.length },
  });
});

/**
 * POST /api/query/batch — Execute up to 20 read queries in parallel using a single
 * D1 DB.batch() round-trip, enforcing full per-collection RBAC & tenant isolation.
 */
batchRoutes.post("/query/batch", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = batchQueryPayloadSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const pathStr = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      `${pathStr}${issue?.message ?? "Expected 1–20 read queries."}`
    );
  }

  const queries = Array.isArray(parsed.data) ? parsed.data : parsed.data.queries;
  const schema = await getSchema(c.env.DB);
  const user = c.get("user");
  const isPublicOrPublishable = !user || c.get("apiKeyType") === "publishable";
  if (isPublicOrPublishable) {
    enforceRateLimit(c, {
      namespace: "items:public_query_batch",
      max: 30,
      windowMs: 60_000,
    });
  }
  const maxLimit = isPublicOrPublishable ? 100 : 500;
  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };

  const stmts: D1PreparedStatement[] = [];
  const plan: Array<{
    id: string;
    collection: CollectionSchema;
    fieldTree: ReturnType<typeof parseFieldsParam>;
    allowedFields: "*" | string[];
    limit: number;
    offset: number;
  }> = [];

  for (let i = 0; i < queries.length; i++) {
    const q = queries[i]!;
    const collection = assertCollection(schema, q.collection);
    const perm = await assertPermission(c.env.DB, user, collection.collection, "read");

    const effectiveFilter = applyAutoTenantFilter(collection, user, perm.filter);
    const policyWhere = compileFilter(schema, collection, effectiveFilter, ctx, "t0");
    const userWhere = await compileUserFilterWithRbac(
      c.env.DB,
      schema,
      collection,
      (q.filter as FilterRule | undefined) ?? null,
      perm.fields,
      ctx,
      "t0"
    );

    const search = q.search?.trim() ?? "";
    let searchSql = "";
    const searchBindings: unknown[] = [];
    if (search.length > 0) {
      const allowedSet = perm.fields === "*" ? null : new Set(perm.fields);
      const searchableFields = collection.fields.filter(
        (f) =>
          (!allowedSet || allowedSet.has(f.name)) &&
          (f.dataType === "string" || f.dataType === "text" || f.dataType === "json")
      );
      if (searchableFields.length > 0) {
        const pattern = `%${escapeLike(search)}%`;
        const conditions = searchableFields.map((f) => {
          searchBindings.push(pattern);
          return `LOWER(CAST(${quoteIdent("t0")}.${quoteIdent(f.name)} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`;
        });
        searchSql = `(${conditions.join(" OR ")})`;
      } else {
        searchSql = "1 = 0";
      }
    }

    const combinedSqlParts = [policyWhere.sql, userWhere.sql, searchSql].filter(Boolean);
    const filterWhereClause =
      combinedSqlParts.length > 0 ? `WHERE ${combinedSqlParts.join(" AND ")}` : "";
    const combinedBindings = [...policyWhere.bindings, ...userWhere.bindings, ...searchBindings];

    const limit = q.limit ?? 25;
    if (limit > maxLimit) {
      throw new HttpError(
        400,
        "FAILED_VALIDATION",
        `queries[${i}].limit (${limit}) exceeds maximum allowed limit of ${maxLimit}.`
      );
    }
    const offset = q.offset ?? 0;

    const fieldTree = parseFieldsParam(q.fields);
    const { selectSql } = buildSelectClause(schema, collection, fieldTree, perm.fields, "t0");

    let orderClause = "";
    if (q.sort && q.sort.trim() !== "") {
      const allowedSortSet = perm.fields === "*" ? null : new Set(perm.fields);
      const parts = q.sort
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const orderParts = parts.map((part) => {
        const desc = part.startsWith("-");
        const fieldName = desc ? part.slice(1) : part;
        assertFields(collection, [fieldName]);
        if (allowedSortSet && !allowedSortSet.has(fieldName)) {
          throw new HttpError(
            403,
            "FORBIDDEN",
            `You do not have read access to sort by field "${fieldName}".`
          );
        }
        return `${quoteIdent("t0")}.${quoteIdent(fieldName)} ${desc ? "DESC" : "ASC"}`;
      });
      if (orderParts.length > 0) {
        orderClause = `ORDER BY ${orderParts.join(", ")}`;
      }
    } else if (collection.primaryKey) {
      orderClause = `ORDER BY ${quoteIdent("t0")}.${quoteIdent(collection.primaryKey)} DESC`;
    }

    const qTable = quoteIdent(collection.collection);
    stmts.push(
      c.env.DB.prepare(
        `SELECT ${selectSql} FROM ${qTable} AS "t0" ${filterWhereClause} ${orderClause} LIMIT ? OFFSET ?`
      ).bind(...combinedBindings, limit, offset)
    );

    plan.push({
      id: q.id ?? String(i),
      collection,
      fieldTree,
      allowedFields: perm.fields,
      limit,
      offset,
    });
  }

  const rawResults = await c.env.DB.batch<Record<string, unknown>>(stmts);

  const hydratedResults = await Promise.all(
    plan.map(async (item, idx) => {
      const rawRows = (rawResults[idx]?.results ?? []) as Record<string, unknown>[];
      const data = await hydrateRows(
        c.env.DB,
        schema,
        item.collection,
        rawRows,
        item.fieldTree,
        item.allowedFields,
        ctx,
        0
      );
      return {
        id: item.id,
        collection: item.collection.collection,
        data,
        meta: {
          count: data.length,
          limit: item.limit,
          offset: item.offset,
        },
      };
    })
  );

  return c.json({ data: hydratedResults });
});
