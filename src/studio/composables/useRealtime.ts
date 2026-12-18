import { onUnmounted, ref, watch, type Ref } from "vue";
import { apiFetch } from "@/lib/api";

export interface RealtimeEvent {
  type: "event";
  action: "create" | "update" | "delete";
  collection: string;
  item: string | null;
  actorId: string | null;
  timestamp: string;
}

export type RealtimeStatus = "disconnected" | "connecting" | "connected";

export function useRealtime(
  collection: Ref<string>,
  onEvent: (event: RealtimeEvent) => void
) {
  const status = ref<RealtimeStatus>("disconnected");
  const lastEvent = ref<RealtimeEvent | null>(null);
  const pulse = ref(false);

  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let disposed = false;

  function cleanupSocket() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      const ws = socket;
      socket = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close(1000, "Client disconnect");
      } catch {
        // ignore
      }
    }
  }

  function scheduleReconnect(targetCollection: string) {
    if (disposed || collection.value !== targetCollection) return;
    const delay = Math.min(15_000, 1000 * Math.pow(2, attempt));
    attempt = Math.min(attempt + 1, 5);
    reconnectTimer = setTimeout(() => {
      void connect(targetCollection);
    }, delay);
  }

  async function connect(targetCollection: string) {
    cleanupSocket();
    if (disposed || !targetCollection) {
      status.value = "disconnected";
      return;
    }

    status.value = "connecting";

    let ticket = "";
    try {
      const res = await apiFetch<{ data: { ticket: string } }>("/api/realtime/ticket", {
        method: "POST",
        body: JSON.stringify({ collection: targetCollection }),
      });
      ticket = res.data.ticket;
    } catch {
      status.value = "disconnected";
      scheduleReconnect(targetCollection);
      return;
    }

    if (disposed || collection.value !== targetCollection) return;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${window.location.host}/api/realtime/${encodeURIComponent(
      targetCollection
    )}?ticket=${encodeURIComponent(ticket)}`;

    try {
      const ws = new WebSocket(url);
      socket = ws;

      ws.onopen = () => {
        if (socket !== ws) return;
        attempt = 0;
        status.value = "connected";
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 25_000);
      };

      ws.onmessage = (msg) => {
        if (typeof msg.data !== "string") return;
        try {
          const parsed = JSON.parse(msg.data) as { type?: string } & Partial<RealtimeEvent>;
          if (parsed.type === "event" && parsed.collection === targetCollection && parsed.action) {
            const evt: RealtimeEvent = {
              type: "event",
              action: parsed.action,
              collection: parsed.collection,
              item: parsed.item ?? null,
              actorId: parsed.actorId ?? null,
              timestamp: parsed.timestamp ?? new Date().toISOString(),
            };
            lastEvent.value = evt;
            pulse.value = true;
            if (pulseTimer) clearTimeout(pulseTimer);
            pulseTimer = setTimeout(() => {
              pulse.value = false;
            }, 900);
            onEvent(evt);
          }
        } catch {
          // ignore non-JSON frames
        }
      };

      ws.onerror = () => {
        if (socket === ws) {
          status.value = "disconnected";
        }
      };

      ws.onclose = () => {
        if (socket === ws) {
          socket = null;
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          status.value = "disconnected";
          scheduleReconnect(targetCollection);
        }
      };
    } catch {
      status.value = "disconnected";
      scheduleReconnect(targetCollection);
    }
  }

  watch(
    collection,
    (next) => {
      attempt = 0;
      void connect(next);
    },
    { immediate: true }
  );

  onUnmounted(() => {
    disposed = true;
    if (pulseTimer) clearTimeout(pulseTimer);
    cleanupSocket();
  });

  return {
    status,
    lastEvent,
    pulse,
  };
}
