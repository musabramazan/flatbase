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

describe("Phase 10: Multi-Tenant BaaS Layer", () => {
  let adminToken = "";
  let tenantAId = "";
  let tenantBId = "";
  let tokenA = "";
  let tokenB = "";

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

    // Create a multi-tenant user table `projects` with a `tenant_id` column
    await testEnv.DB.prepare(
      `CREATE TABLE projects (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         name TEXT NOT NULL
       )`
    ).run();
    clearSchemaCache();

    // 1. Setup admin
    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@yunus.test",
        password: "password123",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;

    // 2. Create two tenants
    const tARes = await api("/api/tenants", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: "Studio Alpha", slug: "studio-alpha" }),
    });
    expect(tARes.status).toBe(201);
    tenantAId = ((await tARes.json()) as { data: { id: string } }).data.id;

    const tBRes = await api("/api/tenants", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: "Studio Beta", slug: "studio-beta" }),
    });
    expect(tBRes.status).toBe(201);
    tenantBId = ((await tBRes.json()) as { data: { id: string } }).data.id;

    // 3. Create one shared "Tenant Member" role + policy with NO manual row filter on `projects`
    const polRes = await api("/api/policies", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: "Tenant Member Policy", admin_access: false, app_access: true }),
    });
    const policyId = ((await polRes.json()) as { data: { id: string } }).data.id;

    const roleRes = await api("/api/roles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: "Tenant Member", policy_ids: [policyId] }),
    });
    const roleId = ((await roleRes.json()) as { data: { id: string } }).data.id;

    for (const action of ["create", "read", "update", "delete"]) {
      const pRes = await api("/api/permissions/upsert", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          policy_id: policyId,
          collection: "projects",
          action,
          enabled: true,
        }),
      });
      expect(pRes.status).toBe(200);
    }

    // 4. Create User A (Tenant A) and User B (Tenant B) under the SAME role
    for (const u of [
      { email: "a@alpha.test", tenant_id: tenantAId },
      { email: "b@beta.test", tenant_id: tenantBId },
    ]) {
      const uRes = await api("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          email: u.email,
          password: "password123",
          role_id: roleId,
          tenant_id: u.tenant_id,
        }),
      });
      expect(uRes.status).toBe(201);
    }

    const loginA = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "a@alpha.test", password: "password123" }),
    });
    tokenA = ((await loginA.json()) as { access_token: string }).access_token;

    const loginB = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "b@beta.test", password: "password123" }),
    });
    tokenB = ((await loginB.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("automatically isolates rows per tenant and prevents tenant_id spoofing", async () => {
    // Tenant A creates a project without passing tenant_id -> auto-stamped
    const createA = await api("/api/items/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ name: "Alpha Brand Refresh" }),
    });
    expect(createA.status).toBe(201);
    const projA = ((await createA.json()) as { data: { id: number; tenant_id: string } }).data;
    expect(projA.tenant_id).toBe(tenantAId);

    // Tenant A cannot spoof tenant_id = tenantBId
    const spoofA = await api("/api/items/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ name: "Spoofed", tenant_id: tenantBId }),
    });
    expect(spoofA.status).toBe(403);

    // Tenant B creates its own project
    const createB = await api("/api/items/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ name: "Beta Packaging" }),
    });
    expect(createB.status).toBe(201);

    // Tenant B only sees its own project (not Alpha's)
    const listB = await api("/api/items/projects", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(listB.status).toBe(200);
    const rowsB = ((await listB.json()) as { data: Array<{ name: string; tenant_id: string }> }).data;
    expect(rowsB.length).toBe(1);
    expect(rowsB[0]?.name).toBe("Beta Packaging");
    expect(rowsB[0]?.tenant_id).toBe(tenantBId);

    // Tenant B cannot patch or delete Tenant A's project
    const patchCross = await api(`/api/items/projects/${projA.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ name: "Hijacked" }),
    });
    expect(patchCross.status).toBe(404);

    const delCross = await api(`/api/items/projects/${projA.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(delCross.status).toBe(404);
  });

  it("blocks suspended tenants with 403 TENANT_SUSPENDED across REST and MCP", async () => {
    const suspendRes = await api(`/api/tenants/${tenantBId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: "suspended" }),
    });
    expect(suspendRes.status).toBe(200);

    const blockedRest = await api("/api/items/projects", {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(blockedRest.status).toBe(403);

    const blockedMcp = await api("/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(blockedMcp.status).toBe(403);

    // Reactivate Tenant B for subsequent tests
    const reactivateRes = await api(`/api/tenants/${tenantBId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: "active" }),
    });
    expect(reactivateRes.status).toBe(200);
  });

  it("supports streamed large uploads, private R2 assets, signed URLs, and tenant-scoped realtime tickets", async () => {
    // 1. Presign upload for a private file as Tenant A
    const presignRes = await api("/api/files/presign", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        filename: "master-deliverable.pdf",
        content_type: "application/pdf",
        filesize: 24,
        visibility: "private",
      }),
    });
    expect(presignRes.status).toBe(200);
    const presign = (await presignRes.json()) as {
      data: { mode: string; upload_url: string; ticket: string };
    };
    expect(presign.data.mode).toBe("worker-stream");

    // 2. Stream bytes directly via PUT
    const uploadPath = new URL(presign.data.upload_url).pathname + new URL(presign.data.upload_url).search;
    const putRes = await api(uploadPath, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: "%PDF-1.7 private master!",
    });
    expect(putRes.status).toBe(200);

    // 3. Complete upload -> creates private _cms_files row scoped to Tenant A
    const completeRes = await api("/api/files/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ ticket: presign.data.ticket }),
    });
    expect(completeRes.status).toBe(201);
    const file = ((await completeRes.json()) as {
      data: { id: string; visibility: string; tenant_id: string };
    }).data;
    expect(file.visibility).toBe("private");
    expect(file.tenant_id).toBe(tenantAId);

    // 4. Private asset blocks anonymous (401) and cross-tenant Tenant B (403)
    const anonGet = await api(`/api/assets/${file.id}`);
    expect(anonGet.status).toBe(401);

    const crossTenantGet = await api(`/api/assets/${file.id}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(crossTenantGet.status).toBe(403);

    // 5. Tenant A signs a short-lived download URL -> works without auth & is never edge-cached
    const signRes = await api(`/api/files/${file.id}/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ expires_in: 120 }),
    });
    expect(signRes.status).toBe(200);
    const signedUrl = ((await signRes.json()) as { data: { url: string } }).data.url;

    const signedGet = await api(signedUrl);
    expect(signedGet.status).toBe(200);
    expect(signedGet.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await signedGet.text()).toBe("%PDF-1.7 private master!");

    // 6. Realtime ticket for Tenant A is scoped to Tenant A's room
    const rtRes = await api("/api/realtime/ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ collection: "projects" }),
    });
    expect(rtRes.status).toBe(200);
    const rtData = ((await rtRes.json()) as { data: { tenant_scope: string } }).data;
    expect(rtData.tenant_scope).toBe(tenantAId);
  });
});
