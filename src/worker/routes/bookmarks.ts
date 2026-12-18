import { Hono } from "hono";
import { z } from "zod";
import { assertCollection, HttpError } from "../lib/db";
import { assertPermission } from "../lib/rbac";
import { getSchema } from "../lib/schema";
import { requireAuth, type AppVariables } from "../middleware/auth";

export const bookmarkRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface BookmarkRow {
  id: string;
  collection: string;
  name: string;
  user_id: string | null;
  is_shared: number;
  query: string;
  created_at: string;
}

const createBookmarkSchema = z.object({
  collection: z.string().min(1).max(120),
  name: z.string().trim().min(1).max(80),
  is_shared: z.boolean().optional(),
  query: z.record(z.string(), z.unknown()),
});

function formatBookmark(row: BookmarkRow) {
  let query: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.query);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      query = parsed as Record<string, unknown>;
    }
  } catch {
    query = {};
  }
  return {
    id: row.id,
    collection: row.collection,
    name: row.name,
    user_id: row.user_id,
    is_shared: row.is_shared === 1,
    query,
    created_at: row.created_at,
  };
}

bookmarkRoutes.use("*", requireAuth);

bookmarkRoutes.get("/", async (c) => {
  const user = c.get("user")!;
  const collection = c.req.query("collection")?.trim();

  if (collection) {
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, collection);
    await assertPermission(c.env.DB, user, col.collection, "read");

    const rows = await c.env.DB.prepare(
      `SELECT id, collection, name, user_id, is_shared, query, created_at
       FROM _cms_bookmarks
       WHERE collection = ? AND (user_id = ? OR is_shared = 1)
       ORDER BY is_shared DESC, name ASC`
    )
      .bind(col.collection, user.id)
      .all<BookmarkRow>();

    return c.json({ data: (rows.results ?? []).map(formatBookmark) });
  }

  const rows = await c.env.DB.prepare(
    `SELECT id, collection, name, user_id, is_shared, query, created_at
     FROM _cms_bookmarks
     WHERE user_id = ? OR is_shared = 1
     ORDER BY collection ASC, name ASC`
  )
    .bind(user.id)
    .all<BookmarkRow>();

  return c.json({ data: (rows.results ?? []).map(formatBookmark) });
});

bookmarkRoutes.post("/", async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = createBookmarkSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid bookmark payload.");
  }

  const schema = await getSchema(c.env.DB);
  const col = assertCollection(schema, parsed.data.collection);
  await assertPermission(c.env.DB, user, col.collection, "read");

  const isShared = Boolean(parsed.data.is_shared);
  if (isShared && !user.admin_access) {
    throw new HttpError(403, "FORBIDDEN", "Only administrators can create shared workspace bookmarks.");
  }

  const id = crypto.randomUUID();
  const queryJson = JSON.stringify(parsed.data.query);

  await c.env.DB.prepare(
    `INSERT INTO _cms_bookmarks (id, collection, name, user_id, is_shared, query)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, col.collection, parsed.data.name, user.id, isShared ? 1 : 0, queryJson)
    .run();

  const created = await c.env.DB.prepare(
    `SELECT id, collection, name, user_id, is_shared, query, created_at
     FROM _cms_bookmarks WHERE id = ?`
  )
    .bind(id)
    .first<BookmarkRow>();

  return c.json({ data: created ? formatBookmark(created) : null }, 201);
});

bookmarkRoutes.delete("/:id", async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare(
    `SELECT id, user_id, is_shared FROM _cms_bookmarks WHERE id = ?`
  )
    .bind(id)
    .first<{ id: string; user_id: string | null; is_shared: number }>();

  if (!existing) {
    throw new HttpError(404, "BOOKMARK_NOT_FOUND", "Bookmark not found.");
  }

  if (existing.user_id !== user.id && !user.admin_access) {
    throw new HttpError(403, "FORBIDDEN", "You can only delete your own bookmarks.");
  }

  await c.env.DB.prepare(`DELETE FROM _cms_bookmarks WHERE id = ?`).bind(id).run();
  return c.body(null, 204);
});
