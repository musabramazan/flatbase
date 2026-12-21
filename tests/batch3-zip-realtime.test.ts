import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { clearRateLimitBuckets } from "../src/worker/lib/rate-limit";
import { clearSchemaCache } from "../src/worker/lib/schema";

let proxy: PlatformProxy<Env>;
let testEnv: Env;

async function applySqlFile(db: D1Database, filePath: string) {
  const raw = fs.readFileSync(filePath, "utf8");
  const stripped = raw
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .filter((line) => line.trim().length > 0)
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

describe("Batch 3 — Streaming ZIP Archive & Tenant/Field-Filtered Realtime Tickets", () => {
  let adminToken = "";
  let tenantAId = "";
  let tenantBId = "";

  beforeAll(async () => {
    proxy = await getPlatformProxy<Env>({
      configPath: "./wrangler.jsonc",
      persist: false,
    });
    testEnv = {
      ...proxy.env,
      JWT_SECRET: "test-jwt-secret-at-least-32-characters-long-12345",
    } as Env;
    clearSchemaCache();
    clearRateLimitBuckets();

    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", "0001_init.sql"));
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0002_baas_primitives.sql")
    );
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0003_auth_rotation_grace.sql")
    );
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0004_media_and_password_reset.sql")
    );

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@batch3.test",
        password: "password123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;

    const tA = await api("/api/tenants", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Tenant A", slug: "tenant-a" }),
    });
    tenantAId = ((await tA.json()) as { data: { id: string } }).data.id;

    const tB = await api("/api/tenants", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Tenant B", slug: "tenant-b" }),
    });
    tenantBId = ((await tB.json()) as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("streams a valid PKZIP archive of authorized R2 files and blocks cross-tenant access", async () => {
    const fd1 = new FormData();
    fd1.append("file", new File(["hello file one"], "readme.txt", { type: "text/plain" }));
    fd1.append("visibility", "private");
    const up1 = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "X-Yunus-Tenant": tenantAId },
      body: fd1,
    });
    expect(up1.status).toBe(201);
    const id1 = ((await up1.json()) as { data: { id: string } }).data.id;

    const fd2 = new FormData();
    fd2.append("file", new File(["hello file two"], "readme.txt", { type: "text/plain" }));
    fd2.append("visibility", "private");
    const up2 = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "X-Yunus-Tenant": tenantAId },
      body: fd2,
    });
    expect(up2.status).toBe(201);
    const id2 = ((await up2.json()) as { data: { id: string } }).data.id;

    // Cross-tenant archive request rejected with 403
    const crossRes = await api("/api/files/archive", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantBId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file_ids: [id1] }),
    });
    expect(crossRes.status).toBe(403);

    // Authorized archive streams valid PKZIP (starts with PK\x03\x04, ends with PK\x05\x06 EOCD)
    const zipRes = await api("/api/files/archive", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantAId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file_ids: [id1, id2], filename: "handoff-pack" }),
    });
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get("Content-Type")).toBe("application/zip");
    expect(zipRes.headers.get("Content-Disposition")).toBe('attachment; filename="handoff-pack.zip"');

    const bytes = new Uint8Array(await zipRes.arrayBuffer());
    // PK\x03\x04 local header magic
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    // PK\x05\x06 EOCD magic at end - 22
    const eocdOffset = bytes.byteLength - 22;
    expect(bytes[eocdOffset]).toBe(0x50);
    expect(bytes[eocdOffset + 1]).toBe(0x4b);
    expect(bytes[eocdOffset + 2]).toBe(0x05);
    expect(bytes[eocdOffset + 3]).toBe(0x06);
    // Contains both file payloads and deduplicated filename "readme (1).txt"
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("hello file one");
    expect(text).toContain("hello file two");
    expect(text).toContain("readme.txt");
    expect(text).toContain("readme (1).txt");
  });

  it("issues tenant-scoped and field-filtered Realtime tickets and validates filter fields", async () => {
    await api("/api/collections", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: "comments",
        primaryKeyType: "uuid",
        fields: [
          { field: "tenant_id", sqlType: "TEXT", nullable: false },
          { field: "project_id", sqlType: "TEXT", nullable: false },
          { field: "body", sqlType: "TEXT", nullable: false },
        ],
      }),
    });

    // Valid tenant + field filter ticket succeeds
    const ticketRes = await api("/api/realtime/ticket", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: "comments",
        tenant_id: tenantAId,
        filter: { project_id: "proj_123" },
      }),
    });
    expect(ticketRes.status).toBe(200);
    const ticketData = ((await ticketRes.json()) as {
      data: { ticket: string; tenant_scope: string; filter: Record<string, unknown> };
    }).data;
    expect(ticketData.ticket).toBeTruthy();
    expect(ticketData.tenant_scope).toBe(tenantAId);
    expect(ticketData.filter).toEqual({ project_id: "proj_123" });

    // Unknown filter field rejected with 400
    const badFilter = await api("/api/realtime/ticket", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: "comments",
        filter: { nonexistent_col: "abc" },
      }),
    });
    expect(badFilter.status).toBe(400);

    // Scoped admin cannot request ticket for a different tenant
    const crossTenantTicket = await api("/api/realtime/ticket", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantAId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "comments",
        tenant_id: tenantBId,
      }),
    });
    expect(crossTenantTicket.status).toBe(403);
  });
});
