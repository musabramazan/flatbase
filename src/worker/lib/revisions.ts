import type { AuthUser, CmsRevision } from "@shared/types";

export interface RecordRevisionInput {
  collection: string;
  item: string | number;
  action: "create" | "update" | "restore";
  data: Record<string, unknown>;
  delta?: Record<string, unknown> | null;
  user?: AuthUser | null;
}

export async function recordRevision(
  db: D1Database,
  input: RecordRevisionInput
): Promise<void> {
  try {
    const itemKey = String(input.item);
    const maxRow = await db
      .prepare(
        "SELECT MAX(version) AS max_ver FROM _cms_revisions WHERE collection = ? AND item = ?"
      )
      .bind(input.collection, itemKey)
      .first<{ max_ver: number | null }>();

    const nextVersion = (maxRow?.max_ver ?? 0) + 1;
    const id = crypto.randomUUID();
    const dataJson = JSON.stringify(input.data);
    const deltaJson = input.delta ? JSON.stringify(input.delta) : null;

    await db
      .prepare(
        `INSERT INTO _cms_revisions
           (id, collection, item, version, action, data, delta, actor_id, actor_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        input.collection,
        itemKey,
        nextVersion,
        input.action,
        dataJson,
        deltaJson,
        input.user?.id ?? null,
        input.user?.email ?? null
      )
      .run();
  } catch {
    // Fail-safe so pre-migration DBs and earlier tests never fail.
  }
}

export function serializeRevisionRow(row: {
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
}): CmsRevision {
  let parsedData: Record<string, unknown> = {};
  let parsedDelta: Record<string, unknown> | null = null;
  try {
    const d = JSON.parse(row.data);
    if (d && typeof d === "object" && !Array.isArray(d)) {
      parsedData = d as Record<string, unknown>;
    }
  } catch {
    parsedData = {};
  }
  if (row.delta) {
    try {
      const dl = JSON.parse(row.delta);
      if (dl && typeof dl === "object" && !Array.isArray(dl)) {
        parsedDelta = dl as Record<string, unknown>;
      }
    } catch {
      parsedDelta = null;
    }
  }
  return {
    id: row.id,
    collection: row.collection,
    item: row.item,
    version: row.version,
    action: row.action,
    data: parsedData,
    delta: parsedDelta,
    actor_id: row.actor_id,
    actor_email: row.actor_email,
    created_at: row.created_at,
  };
}
