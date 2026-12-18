import type { ActivityAction, AuthUser } from "@shared/types";

export interface ActivityLogInput {
  action: ActivityAction;
  collection: string;
  item?: string | number | null;
  user?: AuthUser | null;
  comment?: string | null;
  payload?: unknown;
}

function serializePayload(payload: unknown): string | null {
  if (payload === undefined || payload === null) {
    return null;
  }
  try {
    const json = JSON.stringify(payload);
    if (!json) return null;
    if (json.length <= 4000) {
      return json;
    }
    return JSON.stringify({
      truncated: true,
      preview: json.slice(0, 3900),
    });
  } catch {
    return null;
  }
}

export async function logActivity(db: D1Database, entry: ActivityLogInput): Promise<void> {
  try {
    const id = crypto.randomUUID();
    const itemValue =
      entry.item !== undefined && entry.item !== null ? String(entry.item) : null;
    const serialized = serializePayload(entry.payload);

    await db
      .prepare(
        `INSERT INTO _cms_activity
           (id, action, collection, item, actor_id, actor_email, comment, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        entry.action,
        entry.collection,
        itemValue,
        entry.user?.id ?? null,
        entry.user?.email ?? null,
        entry.comment ?? null,
        serialized
      )
      .run();
  } catch {
    // Audit logging is fail-safe and must never block primary mutations or pre-migration DBs.
  }
}
