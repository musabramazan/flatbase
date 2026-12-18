import { DurableObject } from "cloudflare:workers";

export type RealtimeAction = "create" | "update" | "delete";

export interface RealtimeBroadcastEvent {
  type: "event";
  action: RealtimeAction;
  collection: string;
  item: string | null;
  actorId: string | null;
  timestamp: string;
}

/**
 * Per-collection WebSocket pub/sub hub backed by Cloudflare Durable Objects
 * with WebSocket Hibernation (zero idle billing when connections are quiet).
 *
 * Broadcasts lightweight metadata-only invalidation events so subscribers
 * re-fetch through RBAC-enforced endpoints without leaking restricted rows/fields.
 */
export class RealtimeHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  override async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      return new Response("Expected Upgrade: websocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    this.ctx.acceptWebSocket(server);
    server.send(
      JSON.stringify({
        type: "connected",
        timestamp: new Date().toISOString(),
      })
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async broadcast(event: RealtimeBroadcastEvent): Promise<number> {
    const payload = JSON.stringify(event);
    const sockets = this.ctx.getWebSockets();
    let delivered = 0;

    for (const ws of sockets) {
      try {
        ws.send(payload);
        delivered++;
      } catch {
        try {
          ws.close(1011, "Send failed");
        } catch {
          // ignore close errors on already-closed sockets
        }
      }
    }

    return delivered;
  }

  async getStats(): Promise<{ connections: number }> {
    return { connections: this.ctx.getWebSockets().length };
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    if (message === "ping") {
      ws.send(JSON.stringify({ type: "pong", timestamp: new Date().toISOString() }));
      return;
    }
    try {
      const parsed = JSON.parse(message) as { type?: string };
      if (parsed?.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", timestamp: new Date().toISOString() }));
      }
    } catch {
      // Ignore unrecognized client frames
    }
  }

  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean
  ): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // already closed
    }
  }
}
