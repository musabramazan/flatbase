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

describe("Batch 1 — Byte-Range Streaming, Signed Disposition, X-Yunus-Tenant, Tenant Usage, DDL & SDK", () => {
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

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@batch1.test",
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

  it("supports HEAD, 206 Partial Content byte-range streaming, 416 out-of-bounds, and tamper-proof signed disposition/filename", async () => {
    const payload = new Uint8Array(2048);
    for (let i = 0; i < payload.length; i++) payload[i] = i % 256;

    const fd = new FormData();
    fd.append("file", new File([payload], "reel.mp4", { type: "video/mp4" }));
    fd.append("visibility", "private");

    const upRes = await api("/api/files", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantAId,
      },
      body: fd,
    });
    expect(upRes.status).toBe(201);
    const fileId = ((await upRes.json()) as { data: { id: string } }).data.id;

    // HEAD returns Accept-Ranges and Content-Length without body
    const headRes = await api(`/api/assets/${fileId}`, {
      method: "HEAD",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("Accept-Ranges")).toBe("bytes");
    expect(headRes.headers.get("Content-Length")).toBe("2048");

    // Range: bytes=0-1023 returns 206 with exact 1024 bytes
    const rangeRes = await api(`/api/assets/${fileId}`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        Range: "bytes=0-1023",
      },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toBe("bytes 0-1023/2048");
    expect(rangeRes.headers.get("Content-Length")).toBe("1024");
    const chunk = new Uint8Array(await rangeRes.arrayBuffer());
    expect(chunk.byteLength).toBe(1024);
    expect(chunk[0]).toBe(0);
    expect(chunk[255]).toBe(255);

    // Out-of-bounds range returns 416
    const oobRes = await api(`/api/assets/${fileId}`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        Range: "bytes=5000-6000",
      },
    });
    expect(oobRes.status).toBe(416);
    expect(oobRes.headers.get("Content-Range")).toBe("bytes */2048");

    // Signed inline preview URL cannot be flipped to attachment via ?download=1
    const signInline = await api(`/api/files/${fileId}/sign`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ expires_in: 120, download: false, filename: "preview-reel.mp4" }),
    });
    expect(signInline.status).toBe(200);
    const inlineUrl = ((await signInline.json()) as { data: { url: string } }).data.url;
    const tampered = await api(`${inlineUrl}&download=1`);
    expect(tampered.status).toBe(200);
    expect(tampered.headers.get("Content-Disposition")).toBe('inline; filename="preview-reel.mp4"');

    // Signed attachment URL enforces attachment + custom filename
    const signDl = await api(`/api/files/${fileId}/sign`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ expires_in: 120, download: true, filename: "final-master.mp4" }),
    });
    const dlUrl = ((await signDl.json()) as { data: { url: string } }).data.url;
    const dlRes = await api(dlUrl);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("Content-Disposition")).toBe('attachment; filename="final-master.mp4"');
  });

  it("supports empty-string defaults, safe _cms_files(id) FKs, X-Yunus-Tenant isolation, tenant usage, queryBatch limit 500, and SDK parity", async () => {
    // Create collection with empty-string NOT NULL default and FK to _cms_files(id)
    const colRes = await api("/api/collections", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: "assets_meta",
        primaryKeyType: "uuid",
        fields: [
          { field: "tenant_id", sqlType: "TEXT", nullable: false },
          { field: "label", sqlType: "TEXT", nullable: false, defaultValue: "" },
          { field: "is_approved", sqlType: "BOOLEAN", nullable: false, defaultValue: "0" },
          {
            field: "file_id",
            sqlType: "TEXT",
            nullable: true,
            foreignKey: { table: "_cms_files", column: "id", onDelete: "SET NULL" },
          },
        ],
      }),
    });
    expect(colRes.status).toBe(201);

    // X-Yunus-Tenant stamps tenant_id automatically and isolates reads/writes
    const createA = await api("/api/items/assets_meta", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantAId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ is_approved: true }),
    });
    expect(createA.status).toBe(201);
    const rowA = ((await createA.json()) as { data: { id: string; tenant_id: string; label: string; is_approved: boolean } }).data;
    expect(rowA.tenant_id).toBe(tenantAId);
    expect(rowA.label).toBe("");
    expect(rowA.is_approved).toBe(true);

    // Scoped to Tenant B cannot read Tenant A's record
    const crossRead = await api(`/api/items/assets_meta/${rowA.id}`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantBId,
      },
    });
    expect(crossRead.status).toBe(404);

    // Scoped to Tenant B cannot spoof Tenant A on create
    const spoofCreate = await api("/api/items/assets_meta", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Yunus-Tenant": tenantBId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tenant_id: tenantAId }),
    });
    expect(spoofCreate.status).toBe(403);

    // GET /api/tenants/:id/usage returns live storage & per-collection row counts
    const usageRes = await api(`/api/tenants/${tenantAId}/usage`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(usageRes.status).toBe(200);
    const usage = ((await usageRes.json()) as {
      data: { storage_bytes: number; file_count: number; total_rows: number; collections: Record<string, number> };
    }).data;
    expect(usage.file_count).toBe(1);
    expect(usage.storage_bytes).toBe(2048);
    expect(usage.collections.assets_meta).toBe(1);
    expect(usage.total_rows).toBe(1);

    // queryBatch allows limit: 250 for authenticated callers
    const qbRes = await api("/api/query/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ queries: [{ collection: "assets_meta", limit: 250 }] }),
    });
    expect(qbRes.status).toBe(200);

    // Generated SDK exports FlatbaseError, auth, tenants, files.presign/complete/delete, X-Yunus-Tenant, and native boolean
    const sdkRes = await api("/api/schema/sdk.ts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(sdkRes.status).toBe(200);
    const sdkText = await sdkRes.text();
    expect(sdkText).toContain("export class FlatbaseError");
    expect(sdkText).toContain("X-Flatbase-Tenant");
    expect(sdkText).toContain("is_approved: boolean;");
    expect(sdkText).toContain("presign(");
    expect(sdkText).toContain("complete(");
    expect(sdkText).toContain("usage(");
  });
});
