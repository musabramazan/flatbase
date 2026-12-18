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

describe("Phase 2: Query Engine, Relations & Granular RBAC", () => {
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
    const setupBody = (await setupRes.json()) as { access_token: string };
    adminToken = setupBody.access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("compiles complex Filter ASTs (_and, _or, _icontains, _gte, _null) and relational EXISTS filters", async () => {
    // Complex scalar filter
    const scalarFilter = encodeURIComponent(
      JSON.stringify({
        _and: [
          { status: { _in: ["published", "draft"] } },
          {
            _or: [
              { views: { _gte: 800 } },
              { published_at: { _null: true } },
            ],
          },
        ],
      })
    );

    const res = await api(`/api/items/posts?filter=${scalarFilter}&sort=id`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: number; slug: string }> };
    expect(body.data.map((r) => r.id)).toEqual([1, 2, 3]);

    // M2O relational filter: posts whose author name contains "Amina"
    const m2oFilter = encodeURIComponent(
      JSON.stringify({
        author_id: {
          name: { _icontains: "amina" },
        },
      })
    );
    const m2oRes = await api(`/api/items/posts?filter=${m2oFilter}&sort=id`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(m2oRes.status).toBe(200);
    const m2oBody = (await m2oRes.json()) as { data: Array<{ id: number }> };
    expect(m2oBody.data.map((r) => r.id)).toEqual([1, 3]);

    // M2M relational filter: posts tagged with slug "sqlite"
    const m2mFilter = encodeURIComponent(
      JSON.stringify({
        posts_tags: {
          tag_id: {
            slug: { _eq: "sqlite" },
          },
        },
      })
    );
    const m2mRes = await api(`/api/items/posts?filter=${m2mFilter}&sort=id`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(m2mRes.status).toBe(200);
    const m2mBody = (await m2mRes.json()) as { data: Array<{ id: number }> };
    expect(m2mBody.data.map((r) => r.id)).toEqual([1, 3]);
  });

  it("supports aggregate and groupBy queries", async () => {
    const agg = encodeURIComponent(JSON.stringify({ count: "*", sum: "views" }));
    const res = await api(`/api/items/posts?aggregate=${agg}&groupBy=status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ status: string; count: { "*": number }; sum: { views: number } }>;
    };

    const byStatus = new Map(body.data.map((row) => [row.status, row]));
    expect(byStatus.get("published")?.count["*"]).toBe(3);
    expect(byStatus.get("published")?.sum.views).toBe(1420 + 875 + 630);
    expect(byStatus.get("draft")?.count["*"]).toBe(1);
    expect(byStatus.get("archived")?.count["*"]).toBe(1);
  });

  it("hydrates M2O, O2M, and M2M relations in batched queries", async () => {
    // M2O + M2M on posts
    const postRes = await api(
      "/api/items/posts/1?fields=id,title,author_id.name,posts_tags.tag_id.name",
      {
        headers: { Authorization: `Bearer ${adminToken}` },
      }
    );
    expect(postRes.status).toBe(200);
    const postBody = (await postRes.json()) as {
      data: {
        id: number;
        title: string;
        author_id: { name: string };
        posts_tags: Array<{ tag_id: { name: string } }>;
      };
    };
    expect(postBody.data.author_id).toEqual({ name: "Amina Patel" });
    expect(postBody.data.posts_tags.map((pt) => pt.tag_id.name).sort()).toEqual([
      "Architecture",
      "Cloudflare",
      "SQLite",
    ]);

    // O2M on authors
    const authorRes = await api("/api/items/authors/1?fields=id,name,posts.title", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(authorRes.status).toBe(200);
    const authorBody = (await authorRes.json()) as {
      data: { id: number; name: string; posts: Array<{ title: string }> };
    };
    expect(authorBody.data.posts.length).toBe(2);
  });

  it("executes nested M2O create and nested O2M create/delete", async () => {
    const createRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Nested Relational Post",
        slug: "nested-relational-post",
        status: "draft",
        author_id: {
          name: "Zayd Al-Mansoor",
          email: "zayd@example.dev",
        },
        posts_tags: [{ tag_id: 1 }, { tag_id: 2 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: { id: number; author_id: number } };
    expect(created.data.author_id).toBeGreaterThan(3);

    // Fetch hydrated post to verify nested children
    const fetchRes = await api(
      `/api/items/posts/${created.data.id}?fields=id,author_id.name,posts_tags.id,posts_tags.tag_id.slug`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const fetched = (await fetchRes.json()) as {
      data: {
        author_id: { name: string };
        posts_tags: Array<{ id: number; tag_id: { slug: string } }>;
      };
    };
    expect(fetched.data.author_id.name).toBe("Zayd Al-Mansoor");
    expect(fetched.data.posts_tags.map((pt) => pt.tag_id.slug).sort()).toEqual([
      "cloudflare",
      "sqlite",
    ]);

    // Nested O2M delete & add via PATCH
    const firstJunctionId = fetched.data.posts_tags[0]!.id;
    const patchRes = await api(`/api/items/posts/${created.data.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        posts_tags: {
          create: [{ tag_id: 4 }],
          delete: [firstJunctionId],
        },
      }),
    });
    expect(patchRes.status).toBe(200);

    // Clean up created post & author
    await api(`/api/items/posts/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    await api(`/api/items/authors/${created.data.author_id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
  });

  it("enforces Public role row filters and field allowlists without leaking hidden rows/fields", async () => {
    // Initially unauthenticated request is 401
    const deniedRes = await api("/api/items/posts");
    expect(deniedRes.status).toBe(401);

    // Grant public_policy read permission on posts for published rows & 3 fields only
    const permRes = await api("/api/permissions/upsert", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        policy_id: "public_policy",
        collection: "posts",
        action: "read",
        enabled: true,
        fields: ["id", "title", "status"],
        permissions: { status: { _eq: "published" } },
      }),
    });
    expect(permRes.status).toBe(200);

    const publicRes = await api("/api/items/posts");
    expect(publicRes.status).toBe(200);
    const publicBody = (await publicRes.json()) as {
      data: Array<Record<string, unknown>>;
      meta: { total_count: number };
    };
    expect(publicBody.meta.total_count).toBe(3);
    expect(publicBody.data.length).toBe(3);
    for (const row of publicBody.data) {
      expect(row.status).toBe("published");
      expect(Object.keys(row).sort()).toEqual(["id", "status", "title"]);
      expect(row.body).toBeUndefined();
    }

    // Direct read of a draft post (id=3) by public returns 404
    const draftRes = await api("/api/items/posts/3");
    expect(draftRes.status).toBe(404);
  });

  it("enforces custom role policies, write validation, presets, field restrictions, and relational RBAC", async () => {
    // Create policy, role, permissions, and editor user
    const policyRes = await api("/api/policies", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: "editor_policy",
        name: "Editor Policy",
        app_access: true,
      }),
    });
    expect(policyRes.status).toBe(201);

    const roleRes = await api("/api/roles", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: "editor",
        name: "Editor",
        policy_ids: ["editor_policy"],
      }),
    });
    expect(roleRes.status).toBe(201);

    // Editor can read posts (all fields)
    await api("/api/permissions/upsert", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        policy_id: "editor_policy",
        collection: "posts",
        action: "read",
        enabled: true,
        fields: ["*"],
      }),
    });

    // Editor can create posts with preset status="draft", allowed fields only, and validation requiring non-empty title
    await api("/api/permissions/upsert", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        policy_id: "editor_policy",
        collection: "posts",
        action: "create",
        enabled: true,
        fields: ["title", "slug", "body", "author_id"],
        validation: { title: { _nempty: true } },
        presets: { status: "draft" },
      }),
    });

    // Note: intentionally NO read permission for editor on `authors` to test relational RBAC!

    const userRes = await api("/api/users", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "editor@yunus.dev",
        password: "editor-password-123",
        first_name: "Elena",
        role_id: "editor",
      }),
    });
    expect(userRes.status).toBe(201);

    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "editor@yunus.dev",
        password: "editor-password-123",
      }),
    });
    expect(loginRes.status).toBe(200);
    editorToken = ((await loginRes.json()) as { access_token: string }).access_token;

    // 1. Writing a forbidden field ("featured") returns 403
    const forbiddenFieldRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Forbidden Field Post",
        slug: "forbidden-field-post",
        featured: true,
      }),
    });
    expect(forbiddenFieldRes.status).toBe(403);

    // 2. Violating write validation (empty title) returns 400
    const badValidationRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "",
        slug: "empty-title-post",
      }),
    });
    expect(badValidationRes.status).toBe(400);

    // 3. Valid create applies preset status="draft"
    const okCreateRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Editor Draft Post",
        slug: "editor-draft-post",
        author_id: 1,
      }),
    });
    expect(okCreateRes.status).toBe(201);
    const okCreated = (await okCreateRes.json()) as { data: { id: number; status: string } };
    expect(okCreated.data.status).toBe("draft");

    // 4. Delete without delete permission returns 403
    const delDeniedRes = await api(`/api/items/posts/${okCreated.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(delDeniedRes.status).toBe(403);

    // 5. Relational expansion omits forbidden target collection (`authors`)
    const relRes = await api(`/api/items/posts/${okCreated.data.id}?fields=id,title,author_id.name`, {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(relRes.status).toBe(200);
    const relBody = (await relRes.json()) as { data: { author_id: unknown } };
    expect(relBody.data.author_id).toBeNull();

    // 6. Schema endpoint for editor only exposes `posts`
    const schemaRes = await api("/api/collections", {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(schemaRes.status).toBe(200);
    const schemaBody = (await schemaRes.json()) as { data: Array<{ collection: string }> };
    expect(schemaBody.data.map((c) => c.collection)).toEqual(["posts"]);
  });
});
