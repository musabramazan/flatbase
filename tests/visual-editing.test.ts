import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { clearRateLimitBuckets } from "../src/worker/lib/rate-limit";
import { clearSchemaCache } from "../src/worker/lib/schema";
import { clearPreviewOriginsCache } from "../src/worker/routes/preview";
import {
  normalizeOrigins,
  parseAttr,
  setAttr,
} from "../packages/visual-editing/src/protocol";

describe("@flatbase/visual-editing protocol & attribute encoding", () => {
  it("round-trips collection, item, fields, mode, and labels safely", () => {
    const attr = setAttr({
      collection: "landing_sections",
      item: "hero:v2;primary",
      fields: ["headline", "sub_headline", "cta,label"],
      mode: "drawer",
      label: "Hero Copy: EN/AR · الصفحة الرئيسية",
    });

    const parsed = parseAttr(attr);
    expect(parsed).toEqual({
      collection: "landing_sections",
      item: "hero:v2;primary",
      fields: ["headline", "sub_headline", "cta,label"],
      mode: "drawer",
      label: "Hero Copy: EN/AR · الصفحة الرئيسية",
    });
  });

  it("returns null for missing required fields or malformed attributes", () => {
    expect(parseAttr(null)).toBeNull();
    expect(parseAttr("")).toBeNull();
    expect(parseAttr("collection:pages")).toBeNull();
    expect(parseAttr("item:123")).toBeNull();
    expect(parseAttr("collection:%E0%A4%A;item:1")).toBeNull();
  });

  it("normalizes and deduplicates valid http/https origins while rejecting unsafe schemes", () => {
    expect(
      normalizeOrigins([
        "https://draftwrap.com/landing?ref=1",
        "https://draftwrap.com/",
        "http://localhost:3000/about",
        "javascript:alert(1)",
        "data:text/html,hi",
        "not-a-url",
      ])
    ).toEqual(["https://draftwrap.com", "http://localhost:3000"]);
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

describe("Visual Editing Phase 2 — Preview Sites, Read-Only Preview Tokens, Dynamic CORS & SDK Hook", () => {
  let adminToken = "";
  let editorToken = "";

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
    clearPreviewOriginsCache();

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
        email: "admin@visual.test",
        password: "adminpassword123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;

    // Create a collection with a draft record
    const colRes = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "pages",
        primaryKeyType: "uuid",
        fields: [
          { field: "path", sqlType: "TEXT", nullable: false },
          { field: "title", sqlType: "TEXT", nullable: false },
          { field: "status", sqlType: "TEXT", nullable: false, defaultValue: "draft" },
        ],
      }),
    });
    expect(colRes.status).toBe(201);

    await api("/api/items/pages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path: "/", title: "Draft Home", status: "draft" }),
    });

    // Create an editor role + policy with read & update on pages (can read drafts!)
    await api("/api/policies", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "editor_policy", name: "Editor Policy" }),
    });
    await api("/api/roles", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "editor_role",
        name: "Editor",
        admin_access: false,
        policy_ids: ["editor_policy"],
      }),
    });
    await api("/api/permissions/batch", {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        permissions: [
          { policy_id: "editor_policy", collection: "pages", action: "read", enabled: true },
          { policy_id: "editor_policy", collection: "pages", action: "update", enabled: true },
        ],
      }),
    });
    await api("/api/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "editor@visual.test",
        password: "editorpassword123",
        role_id: "editor_role",
      }),
    });
    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "editor@visual.test",
        password: "editorpassword123",
        mode: "json",
      }),
    });
    editorToken = ((await loginRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("validates, stores, and serves Visual Editor sites and enables dynamic GET/OPTIONS CORS for registered origins", async () => {
    // Rejects wildcard origins
    const badPut = await api("/api/preview/sites", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sites: [
          {
            id: "draftwrap",
            name: "Draftwrap",
            previewUrl: "https://draftwrap.com",
            allowedOrigins: ["https://*.vercel.app"],
          },
        ],
      }),
    });
    expect(badPut.status).toBe(400);

    // Saves valid config
    const okPut = await api("/api/preview/sites", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sites: [
          {
            id: "draftwrap",
            name: "Draftwrap Landing",
            previewUrl: "https://draftwrap.com",
            allowedOrigins: ["https://draftwrap.com"],
            pages: { collection: "pages", pathField: "path", titleField: "title", statusField: "status" },
            locales: [
              { code: "en", label: "English", dir: "ltr", mode: "query" },
              { code: "ar", label: "العربية", dir: "rtl", mode: "pathPrefix" },
            ],
          },
        ],
      }),
    });
    expect(okPut.status).toBe(200);

    // Non-admin editor can read sites
    const getSites = await api("/api/preview/sites", {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(getSites.status).toBe(200);
    const sitesJson = (await getSites.json()) as { data: Array<{ id: string }> };
    expect(sitesJson.data.map((s) => s.id)).toEqual(["draftwrap"]);

    // Registered preview origin gets strict GET/OPTIONS CORS (without credentials)
    const preflight = await api("/api/items/pages", {
      method: "OPTIONS",
      headers: { Origin: "https://draftwrap.com" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("https://draftwrap.com");
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD, OPTIONS");
    expect(preflight.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("mints strictly read-only preview tokens that can read drafts with no-store but fail closed on writes, admin, and impersonation", async () => {
    const tokenRes = await api("/api/auth/preview-token", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ siteId: "draftwrap" }),
    });
    expect(tokenRes.status).toBe(200);
    const previewToken = ((await tokenRes.json()) as { data: { token: string } }).data.token;
    expect(previewToken).toBeTruthy();

    // 1. Can read draft items, and response is never publicly cached
    const readDrafts = await api("/api/items/pages", {
      headers: { Authorization: `Bearer ${previewToken}` },
    });
    expect(readDrafts.status).toBe(200);
    expect(readDrafts.headers.get("Cache-Control")).toContain("no-store");
    const draftsJson = (await readDrafts.json()) as { data: Array<{ title: string }> };
    expect(draftsJson.data[0]?.title).toBe("Draft Home");

    // 2. Blocked on ALL writes (even though editor_role has update permission!)
    const writeAttempt = await api("/api/items/pages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${previewToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path: "/hacked", title: "Nope", status: "draft" }),
    });
    expect(writeAttempt.status).toBe(403);

    // 3. Blocked on authenticated/admin/system routes
    for (const blockedPath of [
      "/api/auth/me",
      "/api/preview/sites",
      "/api/files",
      "/api/settings",
    ]) {
      const res = await api(blockedPath, {
        headers: { Authorization: `Bearer ${previewToken}` },
      });
      expect(res.status).toBe(403);
    }

    // 4. Blocked if impersonation headers are attached
    const impRes = await api("/api/items/pages", {
      headers: {
        Authorization: `Bearer ${previewToken}`,
        "X-Flatbase-Tenant": "other-tenant",
      },
    });
    expect(impRes.status).toBe(403);

    // 5. Generated SDK includes setPreviewToken hook
    const sdkRes = await api("/api/schema/sdk.ts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(sdkRes.status).toBe(200);
    expect(await sdkRes.text()).toContain("setPreviewToken(");
  });

  it("exposes MCP prompts/list, prompts/get (cmsify_site), and configure_visual_editor_site tool", async () => {
    const initRes = await api("/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { capabilities: { tools?: object; prompts?: object } };
    };
    expect(initJson.result.capabilities.prompts).toBeDefined();

    const listPromptsRes = await api("/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "prompts/list" }),
    });
    expect(listPromptsRes.status).toBe(200);
    const promptsJson = (await listPromptsRes.json()) as {
      result: { prompts: Array<{ name: string }> };
    };
    expect(promptsJson.result.prompts.some((p) => p.name === "cmsify_site")).toBe(true);

    const getPromptRes = await api("/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "prompts/get",
        params: {
          name: "cmsify_site",
          arguments: { site_name: "Draftwrap", framework: "Nuxt", preview_url: "https://draftwrap.com" },
        },
      }),
    });
    expect(getPromptRes.status).toBe(200);
    const promptBody = (await getPromptRes.json()) as {
      result: { messages: Array<{ content: { text: string } }> };
    };
    expect(promptBody.result.messages[0]?.content.text).toContain("Draftwrap");
    expect(promptBody.result.messages[0]?.content.text).toContain("frame-ancestors");

    // Register a new site via MCP tool
    const cfgRes = await api("/api/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "configure_visual_editor_site",
          arguments: {
            id: "mcp-site",
            name: "MCP Registered Site",
            previewUrl: "https://mcp-demo.example.com",
            allowedOrigins: ["https://mcp-demo.example.com"],
          },
        },
      }),
    });
    expect(cfgRes.status).toBe(200);
    const cfgJson = (await cfgRes.json()) as {
      result: { isError?: boolean; structuredContent?: { client_editor_url?: string } };
    };
    expect(cfgJson.result.isError).toBeUndefined();
    expect(cfgJson.result.structuredContent?.client_editor_url).toContain("/edit/mcp-site");
  });
});
