import { Hono } from "hono";
import type { CollectionSchema, FilterRule } from "@shared/types";
import { logActivity } from "../lib/activity";
import { recordRevision } from "../lib/revisions";
import { dispatchRealtime } from "../lib/realtime";
import { dispatchFlows } from "../lib/flows";
import { dispatchWebhooks } from "../lib/webhooks";
import { assertCollection, assertFields, HttpError } from "../lib/db";
import {
  compileFilter,
  compileUserFilterWithRbac,
  escapeLike,
  parseAggregateParam,
  type QueryContext,
  runAggregateQuery,
} from "../lib/query";
import { assertPermission, getEffectivePermission, mergeFilters } from "../lib/rbac";
import {
  buildSelectClause,
  hydrateRows,
  insertItemWithRbac,
  parseFieldsParam,
  updateItemWithRbac,
} from "../lib/relations";
import { getSchema, quoteIdent } from "../lib/schema";
import { applyAutoTenantFilter } from "../lib/tenants";
import { type AppVariables } from "../middleware/auth";

export const itemRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

function requirePrimaryKey(collection: CollectionSchema): string {
  if (!collection.primaryKey) {
    throw new HttpError(
      400,
      "MISSING_PRIMARY_KEY",
      `Collection "${collection.collection}" has no primary key.`
    );
  }
  return collection.primaryKey;
}

function parsePrimaryKeyParam(collection: CollectionSchema, rawId: string): string | number {
  const pkName = requirePrimaryKey(collection);
  const pkField = collection.fields.find((f) => f.name === pkName);
  if (pkField && pkField.dataType === "integer") {
    const num = Number(rawId);
    if (!Number.isInteger(num)) {
      throw new HttpError(400, "INVALID_PAYLOAD", `Invalid integer primary key "${rawId}".`);
    }
    return num;
  }
  return rawId;
}

async function projectWrittenRecord(
  db: D1Database,
  collection: CollectionSchema,
  record: Record<string, unknown>,
  writtenBody: Record<string, unknown>,
  ctx: QueryContext
): Promise<Record<string, unknown>> {
  const readPerm = await getEffectivePermission(db, ctx.user, collection.collection, "read");
  if (readPerm.allowed) {
    if (readPerm.fields === "*") return record;
    const allowed = new Set(readPerm.fields);
    if (collection.primaryKey) allowed.add(collection.primaryKey);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (allowed.has(k)) out[k] = v;
    }
    return out;
  }
  const fallbackKeys = new Set(Object.keys(writtenBody));
  if (collection.primaryKey) fallbackKeys.add(collection.primaryKey);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (fallbackKeys.has(k)) out[k] = v;
  }
  return out;
}

function parseUserFilterParam(
  rawFilter: string | undefined,
  filterField: string | undefined,
  filterValue: string | undefined
): FilterRule | null {
  let parsedFilter: FilterRule | null = null;
  if (rawFilter && rawFilter.trim() !== "") {
    let json: unknown;
    try {
      json = JSON.parse(rawFilter);
    } catch {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'filter' must be valid JSON.");
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'filter' must be a JSON object.");
    }
    parsedFilter = json as FilterRule;
  }

  let exactFilter: FilterRule | null = null;
  if (filterField && filterField.trim() !== "") {
    const fieldName = filterField.trim();
    exactFilter =
      filterValue === undefined || filterValue === "null"
        ? { [fieldName]: { _null: true } }
        : { [fieldName]: { _eq: filterValue } };
  }

  return mergeFilters(parsedFilter, exactFilter);
}

itemRoutes.get("/:collection", async (c) => {
  const collectionName = c.req.param("collection");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  const user = c.get("user");
  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };

  const perm = await assertPermission(c.env.DB, user, collection.collection, "read");

  // Parse filter & compile policy vs RBAC-checked user filter
  const userFilter = parseUserFilterParam(
    c.req.query("filter"),
    c.req.query("filter_field"),
    c.req.query("filter_value")
  );

  const effectiveFilter = applyAutoTenantFilter(collection, user, perm.filter);
  const policyWhere = compileFilter(schema, collection, effectiveFilter, ctx, "t0");
  const userWhere = await compileUserFilterWithRbac(
    c.env.DB,
    schema,
    collection,
    userFilter,
    perm.fields,
    ctx,
    "t0"
  );

  // Search clause across readable string/text/json columns
  const search = c.req.query("search")?.trim() ?? "";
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
  const combinedWhereSql = combinedSqlParts.length > 0 ? combinedSqlParts.join(" AND ") : "";
  const combinedBindings = [...policyWhere.bindings, ...userWhere.bindings, ...searchBindings];

  // Check aggregate / groupBy query
  const rawQueryRecord = c.req.query();
  const aggQuery = parseAggregateParam(c.req.query("aggregate"), rawQueryRecord);
  const rawGroupBy = c.req.query("groupBy")?.trim() ?? "";
  const groupByFields = rawGroupBy
    ? rawGroupBy.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  if (aggQuery || groupByFields.length > 0) {
    const aggData = await runAggregateQuery(
      c.env.DB,
      collection,
      aggQuery ?? {},
      groupByFields,
      perm.fields,
      { sql: combinedWhereSql, bindings: combinedBindings },
      "t0"
    );
    return c.json({ data: aggData });
  }

  // Pagination
  const rawLimit = c.req.query("limit");
  const rawOffset = c.req.query("offset");
  const rawPage = c.req.query("page");

  let limit = 25;
  if (rawLimit !== undefined) {
    const parsed = Number.parseInt(rawLimit, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'limit' must be >= 1.");
    }
    limit = Math.min(parsed, 100);
  }

  let offset = 0;
  if (rawOffset !== undefined) {
    const parsed = Number.parseInt(rawOffset, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'offset' must be >= 0.");
    }
    offset = parsed;
  } else if (rawPage !== undefined) {
    const page = Number.parseInt(rawPage, 10);
    if (!Number.isFinite(page) || page < 1) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'page' must be >= 1.");
    }
    offset = (page - 1) * limit;
  }

  // Fields tree
  const fieldTree = parseFieldsParam(c.req.query("fields"));
  const { selectSql } = buildSelectClause(schema, collection, fieldTree, perm.fields, "t0");

  // Sort validation
  const rawSort = c.req.query("sort");
  let orderClause = "";
  if (rawSort && rawSort.trim() !== "") {
    const allowedSortSet = perm.fields === "*" ? null : new Set(perm.fields);
    const parts = rawSort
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
  const policyWhereClause = policyWhere.sql ? `WHERE ${policyWhere.sql}` : "";
  const filterWhereClause = combinedWhereSql ? `WHERE ${combinedWhereSql}` : "";

  const totalStmt = c.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM ${qTable} AS "t0" ${policyWhereClause}`
  ).bind(...policyWhere.bindings);
  const filterStmt = c.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM ${qTable} AS "t0" ${filterWhereClause}`
  ).bind(...combinedBindings);
  const rowsStmt = c.env.DB.prepare(
    `SELECT ${selectSql} FROM ${qTable} AS "t0" ${filterWhereClause} ${orderClause} LIMIT ? OFFSET ?`
  ).bind(...combinedBindings, limit, offset);

  const [totalRes, filterRes, rowsRes] = await c.env.DB.batch([totalStmt, filterStmt, rowsStmt]);
  const totalCount = (totalRes?.results?.[0] as { count: number } | undefined)?.count ?? 0;
  const filterCount = (filterRes?.results?.[0] as { count: number } | undefined)?.count ?? 0;

  const rawRows = (rowsRes?.results ?? []) as Record<string, unknown>[];
  const data = await hydrateRows(
    c.env.DB,
    schema,
    collection,
    rawRows,
    fieldTree,
    perm.fields,
    ctx,
    0
  );

  return c.json({
    data,
    meta: {
      total_count: totalCount,
      filter_count: filterCount,
      limit,
      offset,
    },
  });
});

itemRoutes.get("/:collection/:id", async (c) => {
  const collectionName = c.req.param("collection");
  const rawId = c.req.param("id");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  const user = c.get("user");
  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };

  const perm = await assertPermission(c.env.DB, user, collection.collection, "read");
  const pkName = requirePrimaryKey(collection);
  const pkValue = parsePrimaryKeyParam(collection, rawId);

  const fieldTree = parseFieldsParam(c.req.query("fields"));
  const { selectSql } = buildSelectClause(schema, collection, fieldTree, perm.fields, "t0");
  const effectiveFilter = applyAutoTenantFilter(collection, user, perm.filter);
  const policyWhere = compileFilter(schema, collection, effectiveFilter, ctx, "t0");

  const whereSql = policyWhere.sql
    ? `${quoteIdent("t0")}.${quoteIdent(pkName)} = ? AND (${policyWhere.sql})`
    : `${quoteIdent("t0")}.${quoteIdent(pkName)} = ?`;

  const row = await c.env.DB.prepare(
    `SELECT ${selectSql} FROM ${quoteIdent(collection.collection)} AS "t0" WHERE ${whereSql}`
  )
    .bind(pkValue, ...policyWhere.bindings)
    .first<Record<string, unknown>>();

  if (!row) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Item "${rawId}" not found in "${collectionName}".`);
  }

  const hydrated = await hydrateRows(
    c.env.DB,
    schema,
    collection,
    [row],
    fieldTree,
    perm.fields,
    ctx,
    0
  );

  return c.json({ data: hydrated[0] });
});

itemRoutes.post("/:collection", async (c) => {
  const collectionName = c.req.param("collection");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  const ctx: QueryContext = { user: c.get("user"), nowIso: new Date().toISOString() };

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Request body must be a JSON object.");
  }

  const created = await insertItemWithRbac(c.env.DB, schema, collection, body, ctx);
  const projectedCreated = await projectWrittenRecord(c.env.DB, collection, created, body, ctx);
  const pkVal = collection.primaryKey ? created[collection.primaryKey] : null;
  if (pkVal !== undefined && pkVal !== null) {
    await recordRevision(c.env.DB, {
      collection: collection.collection,
      item: String(pkVal),
      action: "create",
      data: created,
      user: ctx.user,
    });
  }
  await logActivity(c.env.DB, {
    action: "create",
    collection: collection.collection,
    item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
    user: ctx.user,
    payload: body,
  });
  dispatchWebhooks(c, {
    action: "create",
    collection: collection.collection,
    item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
    user: ctx.user,
    payload: created,
  });
  dispatchRealtime(c, {
    action: "create",
    collection: collection.collection,
    item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
    user: ctx.user,
  });
  dispatchFlows(c, {
    action: "create",
    collection: collection.collection,
    item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
    payload: created,
    user: ctx.user,
  });
  return c.json({ data: projectedCreated }, 201);
});

itemRoutes.patch("/:collection/:id", async (c) => {
  const collectionName = c.req.param("collection");
  const rawId = c.req.param("id");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  const ctx: QueryContext = { user: c.get("user"), nowIso: new Date().toISOString() };

  const pkValue = parsePrimaryKeyParam(collection, rawId);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Request body must be a JSON object.");
  }

  const updated = await updateItemWithRbac(c.env.DB, schema, collection, pkValue, body, ctx);
  const projectedUpdated = await projectWrittenRecord(c.env.DB, collection, updated, body, ctx);
  await recordRevision(c.env.DB, {
    collection: collection.collection,
    item: rawId,
    action: "update",
    data: updated,
    delta: body,
    user: ctx.user,
  });
  await logActivity(c.env.DB, {
    action: "update",
    collection: collection.collection,
    item: rawId,
    user: ctx.user,
    payload: body,
  });
  dispatchWebhooks(c, {
    action: "update",
    collection: collection.collection,
    item: rawId,
    user: ctx.user,
    payload: updated,
  });
  dispatchRealtime(c, {
    action: "update",
    collection: collection.collection,
    item: rawId,
    user: ctx.user,
  });
  dispatchFlows(c, {
    action: "update",
    collection: collection.collection,
    item: rawId,
    payload: updated,
    user: ctx.user,
  });
  return c.json({ data: projectedUpdated });
});

itemRoutes.delete("/:collection/:id", async (c) => {
  const collectionName = c.req.param("collection");
  const rawId = c.req.param("id");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collectionName}" is read-only.`);
  }

  const user = c.get("user");
  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };
  const perm = await assertPermission(c.env.DB, user, collection.collection, "delete");

  const pkName = requirePrimaryKey(collection);
  const pkValue = parsePrimaryKeyParam(collection, rawId);

  const effectiveDeleteFilter = applyAutoTenantFilter(collection, user, perm.filter);
  const policyWhere = compileFilter(
    schema,
    collection,
    effectiveDeleteFilter,
    ctx,
    collection.collection
  );
  const whereSql = policyWhere.sql
    ? `${quoteIdent(pkName)} = ? AND (${policyWhere.sql})`
    : `${quoteIdent(pkName)} = ?`;

  const result = await c.env.DB.prepare(
    `DELETE FROM ${quoteIdent(collection.collection)} WHERE ${whereSql}`
  )
    .bind(pkValue, ...policyWhere.bindings)
    .run();

  if ((result.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Item "${rawId}" not found in "${collectionName}".`);
  }

  await logActivity(c.env.DB, {
    action: "delete",
    collection: collection.collection,
    item: rawId,
    user,
  });
  dispatchWebhooks(c, {
    action: "delete",
    collection: collection.collection,
    item: rawId,
    user,
  });
  dispatchRealtime(c, {
    action: "delete",
    collection: collection.collection,
    item: rawId,
    user,
  });
  dispatchFlows(c, {
    action: "delete",
    collection: collection.collection,
    item: rawId,
    user,
  });

  return c.body(null, 204);
});
