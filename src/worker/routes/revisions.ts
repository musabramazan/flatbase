import { Hono } from "hono";
import { logActivity } from "../lib/activity";
import { assertCollection, HttpError } from "../lib/db";
import { compileFilter, evaluateFilterRule, type QueryContext } from "../lib/query";
import { assertPermission, getEffectivePermission } from "../lib/rbac";
import { updateItemWithRbac } from "../lib/relations";
import { recordRevision, serializeRevisionRow } from "../lib/revisions";
import { getSchema, quoteIdent } from "../lib/schema";
import { dispatchWebhooks } from "../lib/webhooks";
import { type AppVariables, requireAuth } from "../middleware/auth";

export const revisionRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface RawRevisionRow {
  id: string;
  collection: string;
  item: string;
  version: number;
  action: "create" | "update" | "restore";
  data: string;
  delta: string | null;
  actor_id: string | null;
  actor_email: string | null;
  created_at: string;
}

function filterAllowedFields(
  obj: Record<string, unknown> | null,
  allowed: string[] | "*"
): Record<string, unknown> | null {
  if (!obj || allowed === "*") return obj;
  const set = new Set(allowed);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (set.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

revisionRoutes.get("/:collection/:id", requireAuth, async (c) => {
  const collectionName = c.req.param("collection");
  const itemId = c.req.param("id");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  const user = c.get("user");
  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };
  const perm = await assertPermission(c.env.DB, user, collection.collection, "read");

  if (perm.filter && collection.primaryKey) {
    const pkField = collection.fields.find((f) => f.name === collection.primaryKey);
    const pkVal =
      pkField?.dataType === "integer" && Number.isInteger(Number(itemId)) ? Number(itemId) : itemId;
    const rowExists = await c.env.DB.prepare(
      `SELECT 1 FROM ${quoteIdent(collection.collection)} WHERE ${quoteIdent(collection.primaryKey)} = ?`
    )
      .bind(pkVal)
      .first();
    if (rowExists) {
      const policyWhere = compileFilter(schema, collection, perm.filter, ctx, "t0");
      const allowedRow = await c.env.DB.prepare(
        `SELECT 1 FROM ${quoteIdent(collection.collection)} AS "t0" WHERE ${quoteIdent("t0")}.${quoteIdent(collection.primaryKey)} = ?${policyWhere.sql ? ` AND (${policyWhere.sql})` : ""}`
      )
        .bind(pkVal, ...policyWhere.bindings)
        .first();
      if (!allowedRow) {
        throw new HttpError(403, "FORBIDDEN", `You do not have permission to view revisions for "${itemId}".`);
      }
    }
  }

  const res = await c.env.DB.prepare(
    `SELECT * FROM _cms_revisions
     WHERE collection = ? AND item = ?
     ORDER BY version DESC
     LIMIT 50`
  )
    .bind(collection.collection, itemId)
    .all<RawRevisionRow>();

  const rows = (res.results ?? [])
    .map((row) => serializeRevisionRow(row))
    .filter((rev) => !perm.filter || evaluateFilterRule(perm.filter, rev.data, ctx))
    .map((rev) => ({
      ...rev,
      data: filterAllowedFields(rev.data, perm.fields) ?? {},
      delta: filterAllowedFields(rev.delta, perm.fields),
    }));

  return c.json({ data: rows });
});

revisionRoutes.post("/:revisionId/restore", requireAuth, async (c) => {
  const revisionId = c.req.param("revisionId");
  const raw = await c.env.DB.prepare("SELECT * FROM _cms_revisions WHERE id = ?")
    .bind(revisionId)
    .first<RawRevisionRow>();
  if (!raw) {
    throw new HttpError(404, "NOT_FOUND", `Revision "${revisionId}" not found.`);
  }

  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, raw.collection);
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collection.collection}" is read-only.`);
  }

  const user = c.get("user");
  await assertPermission(c.env.DB, user, collection.collection, "update");

  const rev = serializeRevisionRow(raw);
  const writableNames = new Set(
    collection.fields
      .filter((f) => !f.isPrimaryKey && !f.isAutoIncrement)
      .map((f) => f.name)
  );

  const restorePayload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rev.data)) {
    if (writableNames.has(k)) {
      restorePayload[k] = v;
    }
  }

  const pkName = collection.primaryKey;
  if (!pkName) {
    throw new HttpError(
      400,
      "MISSING_PRIMARY_KEY",
      `Collection "${collection.collection}" has no primary key.`
    );
  }
  const pkField = collection.fields.find((f) => f.name === pkName);
  let pkValue: string | number = raw.item;
  if (pkField && pkField.dataType === "integer") {
    const parsedNum = Number(raw.item);
    if (Number.isInteger(parsedNum)) {
      pkValue = parsedNum;
    }
  }

  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };
  const restored = await updateItemWithRbac(
    c.env.DB,
    schema,
    collection,
    pkValue,
    restorePayload,
    ctx
  );

  await recordRevision(c.env.DB, {
    collection: collection.collection,
    item: raw.item,
    action: "restore",
    data: restored,
    delta: restorePayload,
    user,
  });

  await logActivity(c.env.DB, {
    action: "update",
    collection: collection.collection,
    item: raw.item,
    user,
    comment: `Restored revision v${rev.version}`,
    payload: restorePayload,
  });

  dispatchWebhooks(c, {
    action: "update",
    collection: collection.collection,
    item: raw.item,
    user,
    payload: restored,
  });

  const readPerm = await getEffectivePermission(c.env.DB, user, collection.collection, "read");
  const projected = readPerm.allowed
    ? filterAllowedFields(restored, readPerm.fields) ?? {}
    : filterAllowedFields(restored, [...Object.keys(restorePayload), pkName]) ?? {};

  return c.json({ data: projected });
});
