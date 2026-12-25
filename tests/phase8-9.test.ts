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
    expect(initBody.result.serverInfo.name).toBe("flatbase");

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

  it("supports Builder, Analytics, and Codegen MCP tools with strict admin+* scope enforcement", async () => {
    const callMcp = (token: string, name: string, args: Record<string, unknown> = {}) =>
      api("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 10000),
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });

    // 1. Read-only key can run aggregate_items, get_typescript_types, and get_typed_sdk
    const aggRes = await callMcp(readOnlyKey, "aggregate_items", {
      collection: "tags",
      metric: "count",
    });
    expect(aggRes.status).toBe(200);
    const aggBody = (await aggRes.json()) as {
      result: { structuredContent: { collection: string; data: Array<{ count: number }> } };
    };
    expect(aggBody.result.structuredContent.collection).toBe("tags");

    const sdkReadRes = await callMcp(readOnlyKey, "get_typed_sdk");
    expect(sdkReadRes.status).toBe(200);
    const sdkReadBody = (await sdkReadRes.json()) as {
      result: { structuredContent: { sdk: string } };
    };
    expect(sdkReadBody.result.structuredContent.sdk).toContain("createFlatbaseClient");

    // 2. Read-only key is blocked from admin builder tools
    const roCreateCol = await callMcp(readOnlyKey, "create_collection", {
      collection: "blocked_table",
    });
    expect(roCreateCol.status).toBe(403);

    // 3. Write-only key is ALSO blocked from admin builder tools (must have '*' scope)
    const writeKeyRes = await api("/api/keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "MCP Write-Only Key",
        scopes: ["write"],
      }),
    });
    expect(writeKeyRes.status).toBe(201);
    const writeKey = ((await writeKeyRes.json()) as { data: { token: string } }).data.token;

    const woCreateCol = await callMcp(writeKey, "create_collection", {
      collection: "blocked_write_table",
    });
    expect(woCreateCol.status).toBe(403);

    // 4. Full admin token executes full builder lifecycle end-to-end
    const createColRes = await callMcp(adminToken, "create_collection", {
      collection: "mcp_projects",
      primaryKeyType: "autoincrement",
      includeStatus: true,
      includeTimestamps: true,
      fields: [
        { field: "name", sqlType: "TEXT", nullable: false },
        { field: "tenant_id", sqlType: "TEXT", nullable: true },
      ],
    });
    expect(createColRes.status).toBe(200);
    const createColBody = (await createColRes.json()) as {
      result: { isError?: boolean; structuredContent: { addedFields: string[] } };
    };
    expect(createColBody.result.isError).toBeUndefined();
    expect(createColBody.result.structuredContent.addedFields).toEqual(["name", "tenant_id"]);

    // Add an extra field
    const addFieldRes = await callMcp(adminToken, "add_field", {
      collection: "mcp_projects",
      field: "budget",
      sqlType: "INTEGER",
      defaultValue: "0",
    });
    expect(addFieldRes.status).toBe(200);

    // Upsert RBAC permission (blocks _cms_secrets, succeeds on mcp_projects)
    const badPerm = await callMcp(adminToken, "upsert_permission", {
      policy_id: "public_policy",
      collection: "_cms_secrets",
      action: "read",
    });
    const badPermBody = (await badPerm.json()) as { result: { isError?: boolean } };
    expect(badPermBody.result.isError).toBe(true);

    const okPerm = await callMcp(adminToken, "upsert_permission", {
      policy_id: "public_policy",
      collection: "mcp_projects",
      action: "read",
      fields: ["id", "name", "status"],
      permissions: { status: { _eq: "published" } },
    });
    expect(okPerm.status).toBe(200);

    // Create tenant & verify list_tenants
    const tenantRes = await callMcp(adminToken, "create_tenant", {
      name: "Acme MCP",
      slug: "acme-mcp",
    });
    expect(tenantRes.status).toBe(200);

    const listTenantsRes = await callMcp(adminToken, "list_tenants");
    const listTenantsBody = (await listTenantsRes.json()) as {
      result: { structuredContent: { tenants: Array<{ slug: string }> } };
    };
    expect(listTenantsBody.result.structuredContent.tenants.some((t) => t.slug === "acme-mcp")).toBe(
      true
    );

    // SSRF guard on create_webhook & create_flow
    const ssrfWebhook = await callMcp(adminToken, "create_webhook", {
      name: "Bad Hook",
      url: "http://169.254.169.254/latest/meta-data/",
      collections: ["mcp_projects"],
      actions: ["create"],
    });
    const ssrfWebhookBody = (await ssrfWebhook.json()) as { result: { isError?: boolean } };
    expect(ssrfWebhookBody.result.isError).toBe(true);

    const okWebhook = await callMcp(adminToken, "create_webhook", {
      name: "Project Created Hook",
      url: "https://hooks.example.com/yunus",
      collections: ["mcp_projects"],
      actions: ["create"],
      secret: "whsec_test_123",
    });
    expect(okWebhook.status).toBe(200);

    // Generated SDK now includes mcp_projects
    const finalSdkRes = await callMcp(adminToken, "get_typed_sdk");
    const finalSdkBody = (await finalSdkRes.json()) as {
      result: { structuredContent: { sdk: string } };
    };
    expect(finalSdkBody.result.structuredContent.sdk).toContain("mcp_projects");
  });
});
