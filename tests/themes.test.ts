import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import type { AuthStatusResponse, CmsSettings } from "../src/shared/types";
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

describe("Studio Theme Settings API", () => {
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
        email: "admin@yunus.dev",
        password: "super-secure-password",
      }),
    });
    expect(setupRes.status).toBe(201);

    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@yunus.dev",
        password: "super-secure-password",
      }),
    });
    expect(loginRes.status).toBe(200);
    adminToken = ((await loginRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("exposes defaultTheme on /api/auth/status and persists default_theme in _cms_settings", async () => {
    const initialStatus = (await (await api("/api/auth/status")).json()) as AuthStatusResponse;
    expect(initialStatus.defaultTheme).toBe("paper");

    const patchThemeRes = await api("/api/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ default_theme: "obsidian" }),
    });
    expect(patchThemeRes.status).toBe(200);
    const updated = ((await patchThemeRes.json()) as { data: CmsSettings }).data;
    expect(updated.default_theme).toBe("obsidian");
    expect(updated.project_name).toBe("Flatbase");

    // Partial update of project_name preserves default_theme
    const patchNameRes = await api("/api/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project_name: "Acme Studio" }),
    });
    expect(patchNameRes.status).toBe(200);
    const updatedName = ((await patchNameRes.json()) as { data: CmsSettings }).data;
    expect(updatedName.project_name).toBe("Acme Studio");
    expect(updatedName.default_theme).toBe("obsidian");

    const statusAfter = (await (await api("/api/auth/status")).json()) as AuthStatusResponse;
    expect(statusAfter.projectName).toBe("Acme Studio");
    expect(statusAfter.defaultTheme).toBe("obsidian");

    const getSettingsRes = await api("/api/settings", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(getSettingsRes.status).toBe(200);
    const fetched = ((await getSettingsRes.json()) as { data: CmsSettings }).data;
    expect(fetched.default_theme).toBe("obsidian");
  });

  it("rejects unknown default_theme values", async () => {
    const res = await api("/api/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ default_theme: "neon-pink" }),
    });
    expect(res.status).toBe(400);
  });
});
