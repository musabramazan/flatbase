import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { matchesCronExpression, runScheduledFlows } from "../src/worker/lib/flows";
import { clearSchemaCache } from "../src/worker/lib/schema";

describe("Cron Expression Matcher", () => {
  it("matches standard 5-field UTC cron expressions cleanly", () => {
    const sun3am = new Date("2026-12-27T03:00:00Z"); // Sunday 03:00 UTC
    const sun4am = new Date("2026-12-27T04:00:00Z");
    const sun6am = new Date("2026-12-27T06:00:00Z");

    expect(matchesCronExpression("0 3 * * *", sun3am)).toBe(true);
    expect(matchesCronExpression("0 3 * * *", sun4am)).toBe(false);
    expect(matchesCronExpression("0 */6 * * *", sun6am)).toBe(true);
    expect(matchesCronExpression("0 */6 * * *", sun3am)).toBe(false);
    expect(matchesCronExpression("0 3 * * 0", sun3am)).toBe(true);
    expect(matchesCronExpression("0 * * * *", sun4am)).toBe(true);
  });
});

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

describe("Scheduled Cron Backup Flow (backup_d1 + retain_count)", () => {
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

    for (const mig of [
      "0001_init.sql",
      "0002_baas_primitives.sql",
      "0003_auth_rotation_grace.sql",
      "0004_media_and_password_reset.sql",
      "0005_email_verification.sql",
      "0006_visual_editor_sites.sql",
    ]) {
      await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", mig));
    }

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@backupflow.test",
        password: "adminpassword123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("blocks tenant-scoped backup_d1 flows, runs scheduled daily backups on matching UTC tick, and prunes beyond retain_count", async () => {
    // 1. Tenant-scoped backup_d1 flow is rejected with 403
    const tenantRes = await api("/api/tenants", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Tenant A", slug: "tenant-a" }),
    });
    const tenantId = ((await tenantRes.json()) as { data: { id: string } }).data.id;

    const badFlow = await api("/api/flows", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Tenant Backup",
        tenant_id: tenantId,
        trigger_type: "schedule",
        trigger_config: { cron: "0 3 * * *" },
        operations: [{ type: "backup_d1", retain_count: 2 }],
      }),
    });
    expect(badFlow.status).toBe(403);

    // 2. Global scheduled backup_d1 flow succeeds
    const okFlow = await api("/api/flows", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Scheduled D1 Backup",
        trigger_type: "schedule",
        trigger_config: { cron: "0 3 * * *" },
        operations: [{ type: "backup_d1", retain_count: 2 }],
      }),
    });
    expect(okFlow.status).toBe(201);

    // 3. Non-matching UTC hour (04:00) skips the daily 03:00 flow
    const skipped = await runScheduledFlows(
      testEnv,
      "0 * * * *",
      new Date("2026-12-27T04:00:00Z")
    );
    expect(skipped).toBe(0);

    // 4. Matching UTC hour (03:00) runs the flow 3 times; retain_count: 2 prunes the oldest
    for (let i = 0; i < 3; i++) {
      const ran = await runScheduledFlows(
        testEnv,
        "0 * * * *",
        new Date("2026-12-27T03:00:00Z")
      );
      expect(ran).toBe(1);
      await new Promise((r) => setTimeout(r, 15));
    }

    const backupsRes = await api("/api/backups", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(backupsRes.status).toBe(200);
    const backupsJson = (await backupsRes.json()) as { data: Array<{ key: string }> };
    expect(backupsJson.data.length).toBe(2);
  });
});
