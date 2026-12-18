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

describe("Phase 8 (Flows) & Phase 9 (Native /api/mcp Server)", () => {
  let adminToken = "";
  let readOnlyKey = "";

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

    // Create a read-only scoped API key for MCP scope enforcement tests
    const keyRes = await api("/api/keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "MCP Read-Only Key",
        scopes: ["read"],
      }),
    });
    expect(keyRes.status).toBe(201);
    const keyBody = (await keyRes.json()) as { data: { token: string } };
    readOnlyKey = keyBody.data.token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("creates, triggers, logs, and SSRF-guards Flows (Phase 8)", async () => {
    // SSRF guard rejects private/loopback http_request URLs
    const ssrfRes = await api("/api/flows", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Evil SSRF Flow",
        trigger_type: "manual",
        operations: [{ type: "http_request", url: "http://127.0.0.1:8080/internal" }],
      }),
    });
    expect(ssrfRes.status).toBe(400);

    // Create a valid multi-step flow: log + create_item in tags
    const createRes = await api("/api/flows", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Auto Tag Spawner",
        trigger_type: "manual",
        operations: [
          { type: "log", name: "Log start", message: "Spawning tag for {{payload.topic}}" },
          {
            type: "create_item",
            name: "Create tag",
            collection: "tags",
            data: { name: "flow-{{payload.topic}}", slug: "flow-{{payload.topic}}" },
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: { id: string } };

    // Trigger manually
    const runRes = await api(`/api/flows/${created.data.id}/trigger`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ payload: { topic: "automation" } }),
    });
    expect(runRes.status).toBe(200);
    const runBody = (await runRes.json()) as {
      data: { status: string; steps: Array<{ status: string }> };
    };
    expect(runBody.data.status).toBe("success");
    expect(runBody.data.steps.length).toBe(2);
    expect(runBody.data.steps.every((s) => s.status === "success")).toBe(true);

    // Verify run history endpoint
    const historyRes = await api(`/api/flows/${created.data.id}/runs`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as { data: Array<{ status: string }> };
    expect(historyBody.data.length).toBe(1);
    expect(historyBody.data[0]?.status).toBe("success");
  });

  it("serves Streamable HTTP JSON-RPC MCP tools and enforces read-only API key scopes (Phase 9)", async () => {
    // Unauthenticated MCP request -> 401
    const unauth = await api("/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(unauth.status).toBe(401);

    // Initialize with read-only API key
    const initRes = await api("/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${readOnlyKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initBody.result.serverInfo.name).toBe("yunus-cms");

    // tools/list with read-only key hides write tools
    const roListRes = await api("/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${readOnlyKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(roListRes.status).toBe(200);
    const roList = (await roListRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const roNames = roList.result.tools.map((t) => t.name);
    expect(roNames).toContain("list_collections");
    expect(roNames).toContain("query_items");
    expect(roNames).not.toContain("create_item");
    expect(roNames).not.toContain("delete_item");

    // Calling create_item with read-only key is rejected with 403
    const roWrite = await api("/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${readOnlyKey}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "create_item",
          arguments: { collection: "tags", data: { name: "nope", slug: "nope" } },
        },
      }),
    });
    expect(roWrite.status).toBe(403);

    // Full-access admin token can list_collections, create_item, query_items, and delete_item
    const createCall = await api("/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "create_item",
          arguments: {
            collection: "tags",
            data: { name: "MCP Tag", slug: "mcp-tag" },
          },
        },
      }),
    });
    expect(createCall.status).toBe(200);
    const createdBody = (await createCall.json()) as {
      result: { structuredContent: { data: { id: number; name: string } } };
    };
    expect(createdBody.result.structuredContent.data.name).toBe("MCP Tag");

    const delCall = await api("/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "delete_item",
          arguments: {
            collection: "tags",
            id: createdBody.result.structuredContent.data.id,
          },
        },
      }),
    });
    expect(delCall.status).toBe(200);
    const delBody = (await delCall.json()) as {
      result: { structuredContent: { deleted: boolean } };
    };
    expect(delBody.result.structuredContent.deleted).toBe(true);
  });
});
