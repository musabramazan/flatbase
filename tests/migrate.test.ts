import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { clearSchemaCache, getSchema } from "../src/worker/lib/schema";
import { sortCollectionsByDependencies } from "../src/worker/routes/migrate";

let proxy: PlatformProxy<Env>;
let testEnv: Env;

async function applySqlFile(db: D1Database, filePath: string) {
  const raw = fs.readFileSync(filePath, "utf8");
  const stripped = raw
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  for (const stmt of stripped
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.prepare(stmt).run();
  }
}

async function api(routePath: string, init?: RequestInit): Promise<Response> {
  return app.fetch(new Request(`http://example.com${routePath}`, init), testEnv, proxy.ctx);
}

describe("Instance Migrator (/api/migrate)", () => {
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

    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", "0001_init.sql"));
    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "examples", "demo_schema.sql"));

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@migrate.test",
        password: "password123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await proxy.dispose();
  });

  it("sorts collections in topological FK dependency order (parents before children)", async () => {
    const schema = await getSchema(testEnv.DB);
    const ordered = sortCollectionsByDependencies(schema, [
      "posts_tags",
      "posts",
      "tags",
      "authors",
    ]);
    expect(ordered.indexOf("authors")).toBeLessThan(ordered.indexOf("posts"));
    expect(ordered.indexOf("posts")).toBeLessThan(ordered.indexOf("posts_tags"));
    expect(ordered.indexOf("tags")).toBeLessThan(ordered.indexOf("posts_tags"));
  });

  it("rejects unauthenticated requests and blocks SSRF target URLs", async () => {
    const unauth = await api("/api/migrate/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_url: "https://target.workers.dev",
        target_api_key: "flt_k_secret_target_key_12345",
      }),
    });
    expect(unauth.status).toBe(401);

    const ssrf = await api("/api/migrate/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        target_url: "http://169.254.169.254/latest",
        target_api_key: "flt_k_secret_target_key_12345",
      }),
    });
    expect(ssrf.status).toBe(400);
  });

  it("tests, previews, and executes schema + data migration without persisting target API key", async () => {
    const postedPaths: string[] = [];
    const targetSecretKey = "flt_k_super_secret_target_token_999";

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;

      if (pathname === "/api/health") {
        return new Response(JSON.stringify({ status: "ok", service: "flatbase" }), { status: 200 });
      }
      if (pathname === "/api/auth/status") {
        return new Response(JSON.stringify({ projectName: "Prod Yunus", initialized: true }), {
          status: 200,
        });
      }
      if (pathname === "/api/schema") {
        return new Response(
          JSON.stringify({ data: { version: 2, collections: {}, relations: [] } }),
          { status: 200 }
        );
      }
      if (pathname === "/api/schema/diff") {
        return new Response(
          JSON.stringify({
            data: {
              operations: [
                {
                  kind: "create_collection",
                  collection: "authors",
                  destructive: false,
                  summary: "Create table authors",
                },
              ],
              hasDestructive: false,
            },
          }),
          { status: 200 }
        );
      }
      if (pathname === "/api/schema/apply") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { allowDestructive?: boolean };
        expect(parsed.allowDestructive).toBe(false);
        return new Response(
          JSON.stringify({ data: { sql: ["CREATE TABLE authors (...)"], skippedDestructive: [] } }),
          { status: 200 }
        );
      }
      if (pathname.startsWith("/api/items/")) {
        postedPaths.push(pathname);
        return new Response(JSON.stringify({ data: { ok: true } }), { status: 201 });
      }
      return new Response("Not found", { status: 404 });
    });

    // 1. Test connection
    const testRes = await api("/api/migrate/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        target_url: "https://prod-yunus.example.workers.dev/",
        target_api_key: targetSecretKey,
      }),
    });
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as { data: { project_name: string } };
    expect(testBody.data.project_name).toBe("Prod Yunus");

    // 2. Preview migration
    const previewRes = await api("/api/migrate/preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        target_url: "https://prod-yunus.example.workers.dev",
        target_api_key: targetSecretKey,
        mode: "both",
        collections: ["posts", "authors"],
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      data: { data_plan: Array<{ collection: string }> };
    };
    expect(previewBody.data.data_plan.map((p) => p.collection)).toEqual(["authors", "posts"]);

    // 3. Run migration
    const runRes = await api("/api/migrate/run", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        target_url: "https://prod-yunus.example.workers.dev",
        target_api_key: targetSecretKey,
        mode: "both",
        collections: ["posts", "authors"],
      }),
    });
    expect(runRes.status).toBe(200);
    expect(postedPaths.indexOf("/api/items/authors")).toBeLessThan(
      postedPaths.indexOf("/api/items/posts")
    );

    // Confirm target API key was NEVER logged to _cms_activity
    const actRows = await testEnv.DB.prepare("SELECT comment, payload FROM _cms_activity").all<{
      comment: string | null;
      payload: string | null;
    }>();
    const serialized = JSON.stringify(actRows.results ?? []);
    expect(serialized).not.toContain(targetSecretKey);

    fetchSpy.mockRestore();
  });

  it("enforces admin+* scope and confirm_target_origin guardrail on MCP migration tools", async () => {
    const keyRes = await api("/api/keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ name: "Read Key", scopes: ["read"] }),
    });
    const readKey = ((await keyRes.json()) as { data: { token: string } }).data.token;

    const callMcp = (token: string, name: string, args: Record<string, unknown>) =>
      api("/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });

    // Read-only key cannot call preview_migration or run_migration
    const roPreview = await callMcp(readKey, "preview_migration", {
      target_url: "https://prod-yunus.example.workers.dev",
      target_api_key: "flt_k_target_12345678",
    });
    expect(roPreview.status).toBe(403);

    // Admin calling run_migration with mismatched confirm_target_origin is blocked by guardrail
    const badConfirm = await callMcp(adminToken, "run_migration", {
      target_url: "https://prod-yunus.example.workers.dev",
      target_api_key: "flt_k_target_12345678",
      confirm_target_origin: "https://wrong.workers.dev",
      mode: "schema",
    });
    expect(badConfirm.status).toBe(200);
    const badConfirmBody = (await badConfirm.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(badConfirmBody.result.isError).toBe(true);
    expect(badConfirmBody.result.content[0]?.text).toContain("confirm_target_origin");

    // Admin preview_migration + run_migration with exact confirm_target_origin succeeds
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      if (pathname === "/api/schema/diff") {
        return new Response(
          JSON.stringify({
            data: {
              collectionsToCreate: ["authors"],
              collectionsToDrop: [],
              fieldsToAdd: [],
              fieldsToDrop: [],
              sqlPreview: ["CREATE TABLE authors (...)"],
            },
          }),
          { status: 200 }
        );
      }
      if (pathname === "/api/schema/apply") {
        return new Response(
          JSON.stringify({ data: { sql: ["CREATE TABLE authors (...)"], skippedDestructive: [] } }),
          { status: 200 }
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const okPreview = await callMcp(adminToken, "preview_migration", {
      target_url: "https://prod-yunus.example.workers.dev",
      target_api_key: "flt_k_target_12345678",
      mode: "schema",
      collections: ["authors"],
    });
    expect(okPreview.status).toBe(200);

    const okRun = await callMcp(adminToken, "run_migration", {
      target_url: "https://prod-yunus.example.workers.dev",
      target_api_key: "flt_k_target_12345678",
      confirm_target_origin: "https://prod-yunus.example.workers.dev",
      mode: "schema",
      collections: ["authors"],
    });
    expect(okRun.status).toBe(200);
    const okRunBody = (await okRun.json()) as {
      result: { isError?: boolean; structuredContent: { data: { schema: { applied_sql_count: number } } } };
    };
    expect(okRunBody.result.isError).toBeUndefined();
    expect(okRunBody.result.structuredContent.data.schema.applied_sql_count).toBe(1);

    fetchSpy.mockRestore();
  });
});
