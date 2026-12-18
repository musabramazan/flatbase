import { Hono } from "hono";
import type { ActivityAction, CmsActivityEntry } from "@shared/types";
import { HttpError } from "../lib/db";
import { escapeLike } from "../lib/query";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const activityRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface RawActivityRow {
  id: string;
  action: ActivityAction;
  collection: string;
  item: string | null;
  actor_id: string | null;
  actor_email: string | null;
  comment: string | null;
  payload: string | null;
  timestamp: string;
}

function parsePayload(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return null;
  }
}

activityRoutes.get("/", requireAuth, requireAdmin, async (c) => {
  const action = c.req.query("action")?.trim() ?? "";
  const collection = c.req.query("collection")?.trim() ?? "";
  const search = c.req.query("search")?.trim() ?? "";

  let limit = 50;
  const rawLimit = c.req.query("limit");
  if (rawLimit !== undefined) {
    const parsed = Number.parseInt(rawLimit, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'limit' must be >= 1.");
    }
    limit = Math.min(parsed, 100);
  }

  let offset = 0;
  const rawOffset = c.req.query("offset");
  if (rawOffset !== undefined) {
    const parsed = Number.parseInt(rawOffset, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'offset' must be >= 0.");
    }
    offset = parsed;
  }

  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (action) {
    conditions.push("action = ?");
    bindings.push(action);
  }
  if (collection) {
    conditions.push("collection = ?");
    bindings.push(collection);
  }
  if (search) {
    const pattern = `%${escapeLike(search)}%`;
    conditions.push(
      "(LOWER(collection) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(item, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(actor_email, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(comment, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(payload, '')) LIKE LOWER(?) ESCAPE '\\')"
    );
    bindings.push(pattern, pattern, pattern, pattern, pattern);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countStmt = c.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM _cms_activity ${whereSql}`
  ).bind(...bindings);

  const listStmt = c.env.DB.prepare(
    `SELECT id, action, collection, item, actor_id, actor_email, comment, payload, timestamp
     FROM _cms_activity ${whereSql}
     ORDER BY timestamp DESC, id DESC
     LIMIT ? OFFSET ?`
  ).bind(...bindings, limit, offset);

  const [countRes, listRes] = await c.env.DB.batch([countStmt, listStmt]);
  const totalCount = (countRes?.results?.[0] as { count: number } | undefined)?.count ?? 0;
  const rows = (listRes?.results ?? []) as RawActivityRow[];

  const data: CmsActivityEntry[] = rows.map((row) => ({
    id: row.id,
    action: row.action,
    collection: row.collection,
    item: row.item,
    actor_id: row.actor_id,
    actor_email: row.actor_email,
    comment: row.comment,
    payload: parsePayload(row.payload),
    timestamp: row.timestamp,
  }));

  return c.json({
    data,
    meta: {
      total_count: totalCount,
      limit,
      offset,
    },
  });
});
