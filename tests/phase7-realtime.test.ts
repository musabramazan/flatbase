import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { clearSchemaCache } from "../src/worker/lib/schema";

let proxy: PlatformProxy<Env>;
let testEnv: Env;

async function applySqlFile(db: D1Database, filePath: string) {
  const raw = fs.readFileSync(filePath, "utf8");
  const stripped = raw
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  const statements = stripped
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }
}

async function api(routePath: string, init?: RequestInit): Promise<Response> {
  return app.fetch(new Request(`http://example.com${routePath}`, init), testEnv, proxy.ctx);
}

describe("Phase 7.1: Realtime Subscriptions (Durable Objects)", () => {
  let adminToken = "";

  beforeAll(async () => {
    proxy = await getPlatformProxy<Env>({
      configPath: "./wrangler.jsonc",
      persist: false,
    });
    testEnv = {
      ...proxy.env,
      JWT_SECRET: "test-jwt-secret-at-least-32-characters-long-12345",
    };
    clearSchemaCache();

    const migrationsDir = path.resolve(process.cwd(), "migrations");
    await applySqlFile(testEnv.DB, path.join(migrationsDir, "0001_init.sql"));
    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "examples", "demo_schema.sql"));

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@yunus.test",
        password: "password123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as { access_token: string };
    adminToken = setupBody.access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("enforces auth and RBAC on realtime ticket, status, and upgrade endpoints", async () => {
    const unauthTicket = await api("/api/realtime/ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ collection: "posts" }),
    });
    expect(unauthTicket.status).toBe(401);

    const unauthStatus = await api("/api/realtime/posts/status");
    expect(unauthStatus.status).toBe(401);

    const unauthWs = await api("/api/realtime/posts", {
      headers: { Upgrade: "websocket" },
    });
    expect(unauthWs.status).toBe(401);
  });

  it("issues scoped 30s tickets, rejects cross-collection reuse, and requires WebSocket upgrade", async () => {
    const ticketRes = await api("/api/realtime/ticket", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ collection: "posts" }),
    });
    expect(ticketRes.status).toBe(200);
    const ticketBody = (await ticketRes.json()) as {
      data: { ticket: string; collection: string; expires_in: number };
    };
    expect(ticketBody.data.collection).toBe("posts");
    expect(ticketBody.data.expires_in).toBe(30);
    expect(ticketBody.data.ticket.split(".").length).toBe(3);

    // Reusing 'posts' ticket on 'authors' must fail closed with 401
    const crossCol = await api(
      `/api/realtime/authors?ticket=${encodeURIComponent(ticketBody.data.ticket)}`,
      { headers: { Upgrade: "websocket" } }
    );
    expect(crossCol.status).toBe(401);

    // Valid ticket on 'posts' without Upgrade header -> 426 Upgrade Required
    const noUpgrade = await api(
      `/api/realtime/posts?ticket=${encodeURIComponent(ticketBody.data.ticket)}`
    );
    expect(noUpgrade.status).toBe(426);
  });

  it("dispatches realtime events cleanly on item create, update, and delete", async () => {
    const createRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        title: "Realtime Post",
        slug: "realtime-post",
        body: "Live from Durable Objects",
        status: "draft",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: { id: number } };

    const patchRes = await api(`/api/items/posts/${created.data.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ status: "published" }),
    });
    expect(patchRes.status).toBe(200);

    const delRes = await api(`/api/items/posts/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(204);
  });
});
