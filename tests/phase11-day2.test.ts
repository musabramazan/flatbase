import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

describe("Phase 11 — Day-2 Production Readiness (Backups, Sessions, Webhook Retries & MCP Batch)", () => {
  let adminToken = "";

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
        email: "admin@day2.test",
        password: "password123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("creates, lists, downloads, and deletes D1-to-R2 backup snapshots", async () => {
    // Create a collection and seed one row
    await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "notes",
        primaryKeyType: "uuid",
        fields: [{ field: "body", sqlType: "TEXT", nullable: false }],
      }),
    });
    await api("/api/items/notes", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ body: "Backup me" }),
    });

    const createBackup = await api("/api/backups", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(createBackup.status).toBe(201);
    const created = ((await createBackup.json()) as { data: { key: string; collections: number; rows: number } }).data;
    expect(created.key).toMatch(/^backup-.*\.json$/);
    expect(created.collections).toBeGreaterThanOrEqual(1);
    expect(created.rows).toBeGreaterThanOrEqual(1);

    const listRes = await api("/api/backups", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { data: Array<{ key: string }> };
    expect(listData.data.some((b) => b.key === created.key)).toBe(true);

    const dlRes = await api(`/api/backups/${encodeURIComponent(created.key)}/download`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(dlRes.status).toBe(200);
    const snapshot = (await dlRes.json()) as { format: string; data: { notes: Array<{ body: string }> } };
    expect(snapshot.format).toBe("flatbase-backup-v1");
    expect(snapshot.data.notes[0]?.body).toBe("Backup me");

    // Dry-run restore preview
    const previewRes = await api(`/api/backups/${encodeURIComponent(created.key)}/restore`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(previewRes.status).toBe(200);
    const previewData = ((await previewRes.json()) as { data: { dryRun: boolean; totalRows: number } }).data;
    expect(previewData.dryRun).toBe(true);
    expect(previewData.totalRows).toBeGreaterThanOrEqual(1);

    // Wipe rows and restore from snapshot
    await testEnv.DB.prepare("DELETE FROM notes").run();
    const restoreRes = await api(`/api/backups/${encodeURIComponent(created.key)}/restore`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ confirm: true }),
    });
    expect(restoreRes.status).toBe(200);
    const restoredData = ((await restoreRes.json()) as { data: { restoredRows: number } }).data;
    expect(restoredData.restoredRows).toBeGreaterThanOrEqual(1);

    const verifyRows = await testEnv.DB.prepare("SELECT body FROM notes").all<{ body: string }>();
    expect(verifyRows.results?.[0]?.body).toBe("Backup me");

    // Path traversal blocked
    const badKey = await api("/api/backups/..%2Fsecret.json/download", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(badKey.status).toBe(400);

    const delRes = await api(`/api/backups/${encodeURIComponent(created.key)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(200);
  });

  it("lists and revokes active refresh sessions via /api/auth/sessions", async () => {
    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@day2.test", password: "password123", mode: "json" }),
    });
    expect(loginRes.status).toBe(200);

    const listRes = await api("/api/auth/sessions?all=1", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.status).toBe(200);
    const sessions = ((await listRes.json()) as { data: Array<{ id: string }> }).data;
    expect(sessions.length).toBeGreaterThanOrEqual(1);

    const revokeRes = await api(`/api/auth/sessions/${sessions[0]!.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(revokeRes.status).toBe(200);
  });

  it("retries a webhook delivery via POST /api/webhooks/:id/deliveries/:deliveryId/retry", async () => {
    const origFetch = globalThis.fetch;
    const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    globalThis.fetch = mockFetch as typeof fetch;

    try {
      const createHook = await api("/api/webhooks", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Retry Hook",
          url: "https://hooks.example.com/ingest",
          collections: ["notes"],
          actions: ["create"],
        }),
      });
      expect(createHook.status).toBe(201);
      const hookId = ((await createHook.json()) as { data: { id: string } }).data.id;

      const testDel = await api(`/api/webhooks/${hookId}/test`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(testDel.status).toBe(200);
      const delId = ((await testDel.json()) as { data: { id: string } }).data.id;

      const retryRes = await api(`/api/webhooks/${hookId}/deliveries/${delId}/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(retryRes.status).toBe(200);
      const retried = ((await retryRes.json()) as { data: { id: string; success: boolean } }).data;
      expect(retried.id).not.toBe(delId);
      expect(retried.success).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
