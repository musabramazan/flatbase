export class DurableObject<E = unknown> {
  protected ctx: unknown;
  protected env: E;

  constructor(ctx: unknown, env: E) {
    this.ctx = ctx;
    this.env = env;
  }

  fetch(_request: Request): Response | Promise<Response> {
    return new Response("Not implemented", { status: 501 });
  }

  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void | Promise<void> {}
  webSocketClose(_ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): void | Promise<void> {}
  webSocketError(_ws: WebSocket, _error: unknown): void | Promise<void> {}
}
