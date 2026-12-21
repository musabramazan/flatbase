import type { AuthUser } from "@shared/types";
import type { AppContext } from "../middleware/auth";
import type { RealtimeAction, RealtimeBroadcastEvent } from "../durable-objects/RealtimeHub";

export interface RealtimeDispatchInput {
  action: RealtimeAction;
  collection: string;
  item?: string | number | null;
  user?: AuthUser | null;
  tenantId?: string | null;
  /** Optional record fields used strictly server-side in RealtimeHub to evaluate channel filters. */
  record?: Record<string, unknown> | null;
}

export function realtimeRoomName(collection: string, tenantId?: string | null): string {
  const scope = tenantId && tenantId.trim() ? tenantId.trim() : "global";
  return `tenant:${scope}:collection:${collection}`;
}

export function dispatchRealtime(c: AppContext, input: RealtimeDispatchInput): void {
  const hub = c.env.REALTIME_HUB;
  if (!hub) return;

  const event: RealtimeBroadcastEvent = {
    type: "event",
    action: input.action,
    collection: input.collection,
    item: input.item !== undefined && input.item !== null ? String(input.item) : null,
    actorId: input.user?.id ?? null,
    timestamp: new Date().toISOString(),
  };

  const recordTenant =
    input.record && typeof input.record.tenant_id === "string" ? input.record.tenant_id : null;
  const targetTenant = input.tenantId ?? recordTenant ?? input.user?.tenant_id ?? null;
  const rooms = new Set<string>([realtimeRoomName(input.collection, "global")]);
  if (targetTenant) {
    rooms.add(realtimeRoomName(input.collection, targetTenant));
  }

  const task = (async () => {
    for (const room of rooms) {
      try {
        const stub = hub.getByName(room);
        await stub.broadcast(event, input.record ?? null);
      } catch (err) {
        console.error(
          JSON.stringify({
            message: "realtime broadcast failed",
            room,
            collection: input.collection,
            action: input.action,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }
  })();

  try {
    c.executionCtx.waitUntil(task);
  } catch {
    void task;
  }
}
