import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import type { CollectionSchema, FieldMeta } from "../src/shared/types";
import {
  formatDatetime,
  formatLinkHref,
  formatNumberValue,
  formatRelativeTime,
  isHexColor,
  resolveFieldDisplay,
  summarizeJsonValue,
} from "../src/studio/lib/display";
import { app } from "../src/worker/index";
import { clearSchemaCache } from "../src/worker/lib/schema";

function makeField(overrides: Partial<FieldMeta>): FieldMeta {
  return {
    name: "sample",
    sqliteType: "TEXT",
    dataType: "string",
    interface: "input",
    nullable: true,
    defaultValue: null,
    isPrimaryKey: false,
    isAutoIncrement: false,
    isUnique: false,
    choices: null,
    foreignKey: null,
    note: null,
    hidden: false,
    readonly: false,
    sort: null,
    display: null,
    ...overrides,
  };
}

describe("Studio field display formatters", () => {
  it("resolves explicit field.display ahead of heuristic inference", () => {
    const field = makeField({ name: "views", dataType: "integer", display: "raw" });
    expect(resolveFieldDisplay(field)).toBe("raw");
  });

  it("infers smart display defaults from field metadata", () => {
    expect(resolveFieldDisplay(makeField({ name: "cover", interface: "file-image" }))).toBe("image");
    expect(resolveFieldDisplay(makeField({ name: "color" }))).toBe("color");
    expect(resolveFieldDisplay(makeField({ name: "brand_color" }))).toBe("color");
    expect(resolveFieldDisplay(makeField({ name: "status", choices: ["draft", "published"] }))).toBe("badge");
    expect(resolveFieldDisplay(makeField({ name: "active", dataType: "boolean" }))).toBe("boolean");
    expect(resolveFieldDisplay(makeField({ name: "published_at", dataType: "datetime" }))).toBe(
      "datetime-relative"
    );
    expect(resolveFieldDisplay(makeField({ name: "views", dataType: "integer" }))).toBe("formatted-value");
    expect(resolveFieldDisplay(makeField({ name: "meta", dataType: "json" }))).toBe("json");
    expect(resolveFieldDisplay(makeField({ name: "email" }))).toBe("link");
    expect(resolveFieldDisplay(makeField({ name: "avatar_url" }))).toBe("link");
    expect(resolveFieldDisplay(makeField({ name: "title" }))).toBe("raw");
  });

  it("formats numbers, colors, datetimes, links, and json summaries cleanly", () => {
    expect(formatNumberValue(1420)).toBe("1,420");
    expect(formatNumberValue("87500")).toBe("87,500");
    expect(formatNumberValue(null)).toBe("—");

    expect(isHexColor("#6366f1")).toBe(true);
    expect(isHexColor("#fff")).toBe(true);
    expect(isHexColor("indigo")).toBe(false);

    expect(formatDatetime("2026-12-01T10:00:00Z")).toBe("2026-12-01 10:00");
    expect(formatDatetime(null)).toBe("—");

    expect(formatLinkHref("amina@example.dev", "email")).toBe("mailto:amina@example.dev");
    expect(formatLinkHref("https://yunus.dev/docs", "website")).toBe("https://yunus.dev/docs");
    expect(formatLinkHref("/docs", "website")).toBe("/docs");

    expect(summarizeJsonValue({ a: 1, b: 2 })).toEqual({
      summary: "{2 keys}",
      pretty: '{\n  "a": 1,\n  "b": 2\n}',
    });
    expect(summarizeJsonValue("[1, 2, 3]").summary).toBe("[3 items]");
  });

  it("formats deterministic relative timestamps", () => {
    const now = Date.UTC(2026, 11, 15, 12, 0, 0);
    expect(formatRelativeTime("2026-12-15T11:59:45Z", now).relative).toBe("just now");
    expect(formatRelativeTime("2026-12-15T11:50:00Z", now).relative).toBe("10m ago");
    expect(formatRelativeTime("2026-12-15T09:00:00Z", now).relative).toBe("3h ago");
    expect(formatRelativeTime("2026-12-13T12:00:00Z", now).relative).toBe("2d ago");
    expect(formatRelativeTime("2026-12-17T12:00:00Z", now).relative).toBe("in 2d");
    expect(formatRelativeTime(null, now)).toEqual({ relative: "—", full: "" });
  });
});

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

describe("Field display persistence API", () => {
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

  it("persists _cms_fields.display on PATCH and exposes it in collection schema", async () => {
    const patchRes = await api("/api/fields/posts/views", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ display: "formatted-value" }),
    });
    expect(patchRes.status).toBe(200);

    const schemaRes = await api("/api/collections/posts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(schemaRes.status).toBe(200);
    const schema = ((await schemaRes.json()) as { data: CollectionSchema }).data;
    const viewsField = schema.fields.find((f) => f.name === "views");
    expect(viewsField?.display).toBe("formatted-value");

    // Reset display back to null (Auto)
    const resetRes = await api("/api/fields/posts/views", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ display: null }),
    });
    expect(resetRes.status).toBe(200);

    const schemaAfterResetRes = await api("/api/collections/posts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(schemaAfterResetRes.status).toBe(200);
    const schemaAfterReset = (
      (await schemaAfterResetRes.json()) as { data: CollectionSchema }
    ).data;
    expect(schemaAfterReset.fields.find((f) => f.name === "views")?.display ?? null).toBeNull();
  });

  it("rejects unknown field display types via Zod validation", async () => {
    const badRes = await api("/api/fields/posts/views", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ display: "not-a-valid-display" }),
    });
    expect(badRes.status).toBe(400);
  });

  it("updates status choices with choiceRemap and migrates existing records atomically", async () => {
    const patchRes = await api("/api/fields/posts/status", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        choices: ["in_progress", "review", "published"],
        defaultValue: "in_progress",
        choiceRemap: {
          draft: "in_progress",
          archived: "published",
        },
      }),
    });
    expect(patchRes.status).toBe(200);

    const schemaRes = await api("/api/collections/posts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(schemaRes.status).toBe(200);
    const schema = ((await schemaRes.json()) as { data: CollectionSchema }).data;
    const statusField = schema.fields.find((f) => f.name === "status");
    expect(statusField?.choices?.map((c) => c.value)).toEqual([
      "in_progress",
      "review",
      "published",
    ]);
    expect(statusField?.defaultValue).toContain("in_progress");

    const itemsRes = await api("/api/items/posts?limit=20", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(itemsRes.status).toBe(200);
    const rows = ((await itemsRes.json()) as { data: Array<{ id: number; status: string }> }).data;
    // Post #3 was 'draft' -> 'in_progress'; Post #5 was 'archived' -> 'published'
    expect(rows.find((r) => r.id === 3)?.status).toBe("in_progress");
    expect(rows.find((r) => r.id === 5)?.status).toBe("published");
  });
});
