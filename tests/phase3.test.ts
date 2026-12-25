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

describe("Phase 3: Live DDL, Codegen, Snapshot Diff & SQL Console", () => {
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
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("creates collections, adds/rebuilds/renames/drops fields safely, and drops collections", async () => {
    // Reject reserved / invalid identifiers
    const badRes = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "_cms_hack",
        primaryKeyType: "autoincrement",
      }),
    });
    expect(badRes.status).toBe(400);

    // Create `projects` table with FK to authors
    const createRes = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "projects",
        primaryKeyType: "autoincrement",
        includeStatus: true,
        includeTimestamps: true,
        displayTemplate: "{{title}}",
        fields: [
          { field: "title", sqlType: "TEXT", nullable: false },
          {
            field: "owner_id",
            sqlType: "INTEGER",
            nullable: true,
            foreignKey: { table: "authors", onDelete: "SET NULL" },
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);

    // Insert a row into newly created table
    const itemRes = await api("/api/items/projects", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Cloudflare Edge CMS",
        status: "published",
        owner_id: 1,
      }),
    });
    expect(itemRes.status).toBe(201);

    // Add `budget` field
    const addFieldRes = await api("/api/fields/projects", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        field: "budget",
        sqlType: "INTEGER",
        nullable: true,
        defaultValue: "100",
      }),
    });
    expect(addFieldRes.status).toBe(201);

    // Alter `budget` -> `budget_usd` REAL NOT NULL DEFAULT 0 via atomic table rebuild (preserves existing row!)
    const rebuildRes = await api("/api/fields/projects/budget", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        newName: "budget_usd",
        sqlType: "REAL",
        nullable: false,
        defaultValue: "0",
      }),
    });
    expect(rebuildRes.status).toBe(200);

    // Verify existing row survived rebuild with renamed column
    const listRes = await api("/api/items/projects", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const listBody = (await listRes.json()) as {
      data: Array<{ title: string; budget_usd: number }>;
    };
    expect(listBody.data.length).toBe(1);
    expect(listBody.data[0]!.title).toBe("Cloudflare Edge CMS");
    expect(listBody.data[0]!.budget_usd).toBe(100);

    // Drop `budget_usd`
    const dropFieldRes = await api("/api/fields/projects/budget_usd", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(dropFieldRes.status).toBe(200);

    // Drop `projects` table
    const dropColRes = await api("/api/collections/projects", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(dropColRes.status).toBe(200);

    const schemaRes = await api("/api/schema", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const schemaBody = (await schemaRes.json()) as {
      data: { collections: Record<string, unknown> };
    };
    expect(schemaBody.data.collections.projects).toBeUndefined();
  });

  it("generates TypeScript types, SQL migration export, and diffs/applies schema snapshots", async () => {
    const [tsRes, sqlRes, snapRes] = await Promise.all([
      api("/api/schema/types.ts", { headers: { Authorization: `Bearer ${adminToken}` } }),
      api("/api/schema/export.sql", { headers: { Authorization: `Bearer ${adminToken}` } }),
      api("/api/schema/snapshot", { headers: { Authorization: `Bearer ${adminToken}` } }),
    ]);

    expect(tsRes.status).toBe(200);
    const tsCode = await tsRes.text();
    expect(tsCode).toContain("export interface PostsRow");
    expect(tsCode).toContain("'draft' | 'published' | 'archived'");
    expect(tsCode).toContain("export interface FlatbaseSchema");

    expect(sqlRes.status).toBe(200);
    const sqlText = await sqlRes.text();
    expect(sqlText).toContain("CREATE TABLE");
    expect(sqlText.indexOf("CREATE TABLE authors")).toBeLessThan(
      sqlText.indexOf("CREATE TABLE posts")
    );

    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      data: {
        version: number;
        exportedAt: string;
        collections: Array<{
          collection: string;
          note: string | null;
          displayTemplate: string | null;
          icon: string | null;
          fields: Array<{
            field: string;
            sqlType: string;
            nullable: boolean;
            defaultValue: string | null;
            isPrimaryKey: boolean;
            isAutoIncrement: boolean;
            isUnique: boolean;
          }>;
        }>;
      };
    };

    // Add a synthetic collection to target snapshot and diff/apply
    const nextSnap = {
      ...snap.data,
      collections: [
        ...snap.data.collections,
        {
          collection: "bookmarks",
          note: "Saved links",
          displayTemplate: "{{url}}",
          icon: null,
          fields: [
            {
              field: "id",
              sqlType: "INTEGER",
              nullable: false,
              defaultValue: null,
              isPrimaryKey: true,
              isAutoIncrement: true,
              isUnique: true,
            },
            {
              field: "url",
              sqlType: "TEXT",
              nullable: false,
              defaultValue: null,
              isPrimaryKey: false,
              isAutoIncrement: false,
              isUnique: true,
            },
          ],
        },
      ],
    };

    const diffRes = await api("/api/schema/diff", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(nextSnap),
    });
    expect(diffRes.status).toBe(200);
    const diffBody = (await diffRes.json()) as {
      data: { collectionsToCreate: string[]; sqlPreview: string[] };
    };
    expect(diffBody.data.collectionsToCreate).toEqual(["bookmarks"]);

    const applyRes = await api("/api/schema/apply", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ snapshot: nextSnap }),
    });
    expect(applyRes.status).toBe(200);

    // Confirm bookmarks is live
    const bmRes = await api("/api/items/bookmarks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: "https://developers.cloudflare.com/d1/" }),
    });
    expect(bmRes.status).toBe(201);
  });

  it("executes SQL Console queries, enforces read-only guard, and refreshes schema on DDL", async () => {
    const selectRes = await api("/api/sql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sql: "SELECT id, title FROM posts ORDER BY id ASC;",
        readOnly: true,
      }),
    });
    expect(selectRes.status).toBe(200);
    const selectBody = (await selectRes.json()) as {
      data: { columns: string[]; rows: Array<{ id: number }>; meta: { schemaRefreshed: boolean } };
    };
    expect(selectBody.data.columns).toEqual(["id", "title"]);
    expect(selectBody.data.rows.length).toBe(5);
    expect(selectBody.data.meta.schemaRefreshed).toBe(false);

    // Read-only blocks DELETE
    const blockedRes = await api("/api/sql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sql: "DELETE FROM posts WHERE id = 1;",
        readOnly: true,
      }),
    });
    expect(blockedRes.status).toBe(400);

    // DDL refreshes schema automatically
    const ddlRes = await api("/api/sql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sql: "CREATE TABLE sql_created_demo (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT);",
        readOnly: false,
      }),
    });
    expect(ddlRes.status).toBe(200);
    const ddlBody = (await ddlRes.json()) as { data: { meta: { schemaRefreshed: boolean } } };
    expect(ddlBody.data.meta.schemaRefreshed).toBe(true);

    const schemaRes = await api("/api/schema", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const schemaBody = (await schemaRes.json()) as {
      data: { collections: Record<string, unknown> };
    };
    expect(schemaBody.data.collections.sql_created_demo).toBeDefined();
  });
});
