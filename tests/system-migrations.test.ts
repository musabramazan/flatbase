import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { YUNUS_VERSION } from "../src/shared/version";
import { app } from "../src/worker/index";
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

describe("System Upgrades & In-Place D1 Migrations", () => {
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

    // Intentionally apply ONLY 0001_init.sql (simulating an existing v1.0 deployment)
    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", "0001_init.sql"));

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@upgrade.test",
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

  it("reports version on /api/health, detects pending 0002 migration, applies idempotently, and unlocks v1.1 features in-place", async () => {
    // 1. /api/health exposes running Yunus version
    const healthRes = await api("/api/health");
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { version: string; status: string };
    expect(healthJson.version).toBe(YUNUS_VERSION);

    // 2. /api/settings/system requires admin (401 unauthenticated)
    expect((await api("/api/settings/system")).status).toBe(401);

    // 3. Admin sees 0002_baas_primitives.sql pending
    const statusBefore = await api("/api/settings/system", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(statusBefore.status).toBe(200);
    const beforeJson = (await statusBefore.json()) as {
      data: { version: string; upToDate: boolean; pending: Array<{ name: string }> };
    };
    expect(beforeJson.data.upToDate).toBe(false);
    expect(beforeJson.data.pending.map((p) => p.name)).toContain("0002_baas_primitives.sql");

    // 4. Touching /api/keys before migration caches nothing stale; publishable key creation tells admin migration is needed
    const prePk = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Pre-migrate PK",
        key_type: "publishable",
        scopes: ["read"],
      }),
    });
    expect(prePk.status).toBe(500);

    // 5. Apply pending system migrations via Studio endpoint
    const migrateRes = await api("/api/settings/system/migrate", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(migrateRes.status).toBe(200);
    const migrateJson = (await migrateRes.json()) as {
      data: {
        appliedNow: string[];
        status: { upToDate: boolean; pending: unknown[]; applied: string[] };
      };
    };
    expect(migrateJson.data.appliedNow).toEqual([
      "0002_baas_primitives.sql",
      "0003_auth_rotation_grace.sql",
      "0004_media_and_password_reset.sql",
      "0005_email_verification.sql",
      "0006_visual_editor_sites.sql",
    ]);
    expect(migrateJson.data.status.upToDate).toBe(true);
    expect(migrateJson.data.status.pending).toHaveLength(0);

    // 6. Calling migrate again is completely idempotent
    const migrateAgain = await api("/api/settings/system/migrate", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(migrateAgain.status).toBe(200);
    const againJson = (await migrateAgain.json()) as {
      data: { appliedNow: string[]; status: { upToDate: boolean } };
    };
    expect(againJson.data.appliedNow).toEqual([]);
    expect(againJson.data.status.upToDate).toBe(true);

    // 7. Recorded in d1_migrations for full Wrangler CLI compatibility
    const d1MigRows = await testEnv.DB.prepare(`SELECT name FROM d1_migrations`).all<{ name: string }>();
    const recordedNames = (d1MigRows.results ?? []).map((r) => r.name);
    expect(recordedNames).toContain("0001_init.sql");
    expect(recordedNames).toContain("0002_baas_primitives.sql");

    // 8. v1.1 features (publishable keys + encrypted secrets) work immediately in the same isolate!
    const postPk = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Post-migrate PK",
        key_type: "publishable",
        scopes: ["read"],
      }),
    });
    expect(postPk.status).toBe(201);

    const postSecret = await api("/api/secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "UPGRADED_SECRET", value: "hello-v1.1" }),
    });
    expect(postSecret.status).toBe(201);
  });
});
