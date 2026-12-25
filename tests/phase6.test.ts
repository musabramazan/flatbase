import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import type { CollectionSchema } from "../src/shared/types";
import { coerceImportRow, parseCsvText, serializeRowsToCsv } from "../src/studio/lib/transfer";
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

async function api(routePath: string, init?: RequestInit, envOverride?: Partial<Env & Record<string, string>>): Promise<Response> {
  return app.fetch(
    new Request(`http://example.com${routePath}`, init),
    { ...testEnv, ...envOverride } as Env,
    proxy.ctx
  );
}

describe("Phase 6: Typed SDK, Content Revisions, CSV/JSON Transfer & Hardening", () => {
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
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("serializes CSV, parses RFC-4180 quoted cells, and coerces import payloads cleanly", () => {
    const csv = serializeRowsToCsv(
      [
        { title: 'Edge "CMS", v1', views: 42, featured: 1 },
        { title: "Plain Post", views: 0, featured: 0 },
      ],
      ["title", "views", "featured"]
    );
    expect(csv).toContain('"Edge ""CMS"", v1",42,1');

    const parsed = parseCsvText(csv);
    expect(parsed).toEqual([
      { title: 'Edge "CMS", v1', views: "42", featured: "1" },
      { title: "Plain Post", views: "0", featured: "0" },
    ]);

    const mockCol: CollectionSchema = {
      collection: "posts",
      type: "table",
      isSystem: false,
      primaryKey: "id",
      icon: null,
      note: null,
      displayTemplate: null,
      hidden: false,
      singleton: false,
      sort: 1,
      relations: [],
      fields: [
        {
          collection: "posts",
          name: "id",
          sqlType: "INTEGER",
          dataType: "integer",
          nullable: false,
          defaultValue: null,
          isPrimaryKey: true,
          isAutoIncrement: true,
          isUnique: true,
          interface: "numeric",
          options: null,
          display: null,
          displayOptions: null,
          readonly: true,
          hidden: false,
          sort: 1,
          width: "full",
          note: null,
          required: false,
        },
        {
          collection: "posts",
          name: "title",
          sqlType: "TEXT",
          dataType: "string",
          nullable: false,
          defaultValue: null,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          interface: "input",
          options: null,
          display: null,
          displayOptions: null,
          readonly: false,
          hidden: false,
          sort: 2,
          width: "full",
          note: null,
          required: true,
        },
        {
          collection: "posts",
          name: "views",
          sqlType: "INTEGER",
          dataType: "integer",
          nullable: false,
          defaultValue: "0",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          interface: "numeric",
          options: null,
          display: null,
          displayOptions: null,
          readonly: false,
          hidden: false,
          sort: 3,
          width: "half",
          note: null,
          required: true,
        },
        {
          collection: "posts",
          name: "featured",
          sqlType: "INTEGER",
          dataType: "boolean",
          nullable: false,
          defaultValue: "0",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          interface: "boolean",
          options: null,
          display: null,
          displayOptions: null,
          readonly: false,
          hidden: false,
          sort: 4,
          width: "half",
          note: null,
          required: true,
        },
      ],
    };

    const coerced = coerceImportRow(
      { id: "999", unknown_col: "skip", title: "Imported", views: "15", featured: "true" },
      mockCol
    );
    expect(coerced).toEqual({ title: "Imported", views: 15, featured: 1 });
  });

  it("generates a self-contained Typed Client SDK from introspected D1 schema", async () => {
    const res = await api("/api/schema/sdk.ts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    const sdk = await res.text();
    expect(sdk).toContain("export interface PostsRow");
    expect(sdk).toContain("export interface FlatbaseSchema");
    expect(sdk).toContain("export function createFlatbaseClient(options: FlatbaseClientOptions)");
    expect(sdk).toContain("items<K extends CollectionName>(collection: K)");
  });

  it("tracks create/update revisions and restores prior versions cleanly", async () => {
    const createRes = await api("/api/items/tags", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Durable Objects",
        slug: "durable-objects",
        color: "#f97316",
      }),
    });
    expect(createRes.status).toBe(201);
    const tag = ((await createRes.json()) as { data: { id: number; name: string } }).data;

    const patchRes = await api(`/api/items/tags/${tag.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Cloudflare DO", color: "#0ea5e9" }),
    });
    expect(patchRes.status).toBe(200);

    const listRevRes = await api(`/api/revisions/tags/${tag.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRevRes.status).toBe(200);
    const revBody = (await listRevRes.json()) as {
      data: Array<{
        id: string;
        version: number;
        action: string;
        data: { name: string; color: string };
        delta: Record<string, unknown> | null;
      }>;
    };
    expect(revBody.data.length).toBe(2);
    expect(revBody.data[0]?.version).toBe(2);
    expect(revBody.data[0]?.action).toBe("update");
    expect(revBody.data[0]?.delta).toEqual({ name: "Cloudflare DO", color: "#0ea5e9" });
    expect(revBody.data[1]?.version).toBe(1);
    expect(revBody.data[1]?.action).toBe("create");

    const v1Id = revBody.data[1]!.id;
    const restoreRes = await api(`/api/revisions/${v1Id}/restore`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(restoreRes.status).toBe(200);
    const restored = ((await restoreRes.json()) as { data: { name: string; color: string } }).data;
    expect(restored.name).toBe("Durable Objects");
    expect(restored.color).toBe("#f97316");

    const afterRevRes = await api(`/api/revisions/tags/${tag.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const afterRevs = ((await afterRevRes.json()) as {
      data: Array<{ version: number; action: string }>;
    }).data;
    expect(afterRevs.length).toBe(3);
    expect(afterRevs[0]?.version).toBe(3);
    expect(afterRevs[0]?.action).toBe("restore");
  });

  it("enforces configurable CORS headers and blocks private/loopback webhook targets", async () => {
    // Allowed CORS preflight
    const allowedPreflight = await api(
      "/api/items/posts",
      {
        method: "OPTIONS",
        headers: { Origin: "https://frontend.example.com" },
      },
      { ALLOWED_ORIGINS: "https://frontend.example.com,https://admin.example.com" }
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://frontend.example.com"
    );
    expect(allowedPreflight.headers.get("Access-Control-Allow-Credentials")).toBe("true");

    // Disallowed origin gets no Access-Control-Allow-Origin
    const disallowedGet = await api(
      "/api/health",
      {
        method: "GET",
        headers: { Origin: "https://evil.example.net" },
      },
      { ALLOWED_ORIGINS: "https://frontend.example.com" }
    );
    expect(disallowedGet.status).toBe(200);
    expect(disallowedGet.headers.get("Access-Control-Allow-Origin")).toBeNull();

    // Webhook SSRF rejections
    for (const ssrfUrl of [
      "http://127.0.0.1/hook",
      "http://169.254.169.254/latest/meta-data",
      "http://localhost:8080/hook",
      "http://10.0.0.5/internal",
      "http://[::1]:3000/hook",
    ]) {
      const res = await api("/api/webhooks", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "SSRF Test",
          url: ssrfUrl,
          collections: ["posts"],
          actions: ["create"],
        }),
      });
      expect(res.status).toBe(400);
    }
  });
});
