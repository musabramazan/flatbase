import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { clearSchemaCache } from "../src/worker/lib/schema";

let proxy: PlatformProxy<Env>;
let testEnv: Env;

function extractRefreshCookie(setCookieHeader: string | null): string | null {
  if (!setCookieHeader) return null;
  const match = setCookieHeader.match(/flatbase_refresh=([^;]+)/);
  return match ? match[1]! : null;
}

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

describe("Yunus API integration", () => {
  let accessToken = "";
  let refreshToken = "";
  let staticToken = "";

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
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("reports healthy D1 connectivity", async () => {
    const res = await api("/api/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; db: string };
    expect(body.status).toBe("ok");
    expect(body.db).toBe("connected");
  });

  it("starts uninitialized and allows one-time admin setup", async () => {
    const statusRes = await api("/api/auth/status");
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { initialized: boolean; projectName: string };
    expect(statusBody.initialized).toBe(false);

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@yunus.dev",
        password: "super-secure-password",
        first_name: "Ada",
        last_name: "Lovelace",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as {
      access_token: string;
      user: { email: string; admin_access: boolean };
    };
    expect(setupBody.access_token).toBeTruthy();
    expect(setupBody.user.email).toBe("admin@yunus.dev");
    expect(setupBody.user.admin_access).toBe(true);

    const cookieToken = extractRefreshCookie(setupRes.headers.get("Set-Cookie"));
    expect(cookieToken).toBeTruthy();
    accessToken = setupBody.access_token;
    refreshToken = cookieToken!;

    // Second setup attempt must be rejected
    const secondSetup = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "hacker@yunus.dev",
        password: "another-password",
      }),
    });
    expect(secondSetup.status).toBe(409);
  });

  it("authenticates login, rejects wrong password, and rotates refresh tokens", async () => {
    const badLogin = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@yunus.dev", password: "wrong-password" }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@yunus.dev", password: "super-secure-password" }),
    });
    expect(goodLogin.status).toBe(200);
    const loginBody = (await goodLogin.json()) as { access_token: string };
    accessToken = loginBody.access_token;
    const loginCookie = extractRefreshCookie(goodLogin.headers.get("Set-Cookie"));
    expect(loginCookie).toBeTruthy();
    refreshToken = loginCookie!;

    // Refresh rotates token
    const refreshRes = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: `flatbase_refresh=${refreshToken}`,
      },
    });
    expect(refreshRes.status).toBe(200);
    const rotatedCookie = extractRefreshCookie(refreshRes.headers.get("Set-Cookie"));
    expect(rotatedCookie).toBeTruthy();
    expect(rotatedCookie).not.toBe(refreshToken);

    // Reusing old refresh token fails
    const replayRes = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: `flatbase_refresh=${refreshToken}`,
      },
    });
    expect(replayRes.status).toBe(401);

    refreshToken = rotatedCookie!;
  });

  it("generates a static API token that authenticates requests", async () => {
    const tokenRes = await api("/api/auth/token", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    expect(tokenRes.status).toBe(200);
    const body = (await tokenRes.json()) as { data: { token: string } };
    expect(body.data.token.startsWith("yun_")).toBe(true);
    staticToken = body.data.token;

    const meRes = await api("/api/auth/me", {
      headers: {
        Authorization: `Bearer ${staticToken}`,
      },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { data: { email: string } };
    expect(meBody.data.email).toBe("admin@yunus.dev");
  });

  it("blocks unauthenticated access to protected routes", async () => {
    const colRes = await api("/api/collections");
    expect(colRes.status).toBe(401);

    const itemsRes = await api("/api/items/posts");
    expect(itemsRes.status).toBe(401);
  });

  it("introspects user tables and relations while excluding sqlite/d1 internal tables", async () => {
    const res = await api("/api/schema", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        collections: Record<
          string,
          {
            primaryKey: string | null;
            fields: Array<{ name: string; choices?: Array<{ value: string }> }>;
            relations: Array<{ manyField: string; oneCollection: string; onePrimaryKey: string }>;
          }
        >;
      };
    };

    expect(body.data.collections.authors).toBeDefined();
    expect(body.data.collections.posts).toBeDefined();
    expect(body.data.collections.tags).toBeDefined();
    expect(body.data.collections.posts_tags).toBeDefined();
    expect(body.data.collections.d1_migrations).toBeUndefined();
    expect(body.data.collections.sqlite_sequence).toBeUndefined();

    const posts = body.data.collections.posts!;
    expect(posts.primaryKey).toBe("id");
    expect(posts.relations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          manyField: "author_id",
          oneCollection: "authors",
          onePrimaryKey: "id",
        }),
      ])
    );
    const statusField = posts.fields.find((f) => f.name === "status");
    expect(statusField?.choices?.map((c) => c.value)).toEqual(["draft", "published", "archived"]);
  });

  it("supports list query params (limit, offset, sort, search) and full CRUD", async () => {
    const listRes = await api(
      "/api/items/posts?limit=2&offset=0&sort=-id&search=SQLite",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: Array<{ id: number; title: string }>;
      meta: { total_count: number; filter_count: number; limit: number; offset: number };
    };
    expect(listBody.meta.total_count).toBe(5);
    expect(listBody.meta.filter_count).toBeGreaterThanOrEqual(2);
    expect(listBody.data.length).toBeLessThanOrEqual(2);
    if (listBody.data.length === 2) {
      expect(listBody.data[0]!.id).toBeGreaterThan(listBody.data[1]!.id);
    }

    const filteredRes = await api(
      "/api/items/posts?filter_field=status&filter_value=published",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as {
      data: Array<{ status: string }>;
      meta: { total_count: number; filter_count: number };
    };
    expect(filteredBody.meta.total_count).toBe(5);
    expect(filteredBody.meta.filter_count).toBe(3);
    expect(filteredBody.data.every((row) => row.status === "published")).toBe(true);

    // Create
    const createRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Vitest Integration Post",
        slug: "vitest-integration-post",
        status: "draft",
        author_id: 1,
        featured: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: number; title: string; featured: boolean };
    };
    expect(created.data.title).toBe("Vitest Integration Post");
    expect(created.data.featured).toBe(true);
    const createdId = created.data.id;

    // Read single
    const getRes = await api(`/api/items/posts/${createdId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(getRes.status).toBe(200);

    // Update
    const patchRes = await api(`/api/items/posts/${createdId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "published" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { data: { status: string } };
    expect(patched.data.status).toBe("published");

    // Delete
    const delRes = await api(`/api/items/posts/${createdId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(delRes.status).toBe(204);

    const missingRes = await api(`/api/items/posts/${createdId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(missingRes.status).toBe(404);
  });

  it("rejects unknown collections, system table item access, and invalid sort fields", async () => {
    const unknownRes = await api("/api/items/nonexistent", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(unknownRes.status).toBe(404);

    const systemRes = await api("/api/items/_cms_users", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(systemRes.status).toBe(403);

    const badSortRes = await api(
      "/api/items/posts?sort=nonexistent_col;DROP TABLE posts",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    expect(badSortRes.status).toBe(400);
  });
});
