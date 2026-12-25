import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe("BaaS v1.2 — P0 & P1 Ergonomics, Concurrency, Batching & BFF Auth", () => {
  let adminToken = "";

  beforeAll(async () => {
    proxy = await getPlatformProxy<Env>({
      configPath: "./wrangler.jsonc",
      persist: false,
    });
    testEnv = {
      ...proxy.env,
      JWT_SECRET: "test-jwt-secret-at-least-32-characters-long-12345",
      ALLOWED_ORIGINS: "https://app.example.com",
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
        email: "admin@v12.test",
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

  it("P0.4 + P0.1 + P0.2: POST /api/collections accepts BaaS metadata & ifNotExists, auto-generates UUID PKs, and round-trips JSON & booleans", async () => {
    const createColRes = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "documents",
        primaryKeyType: "uuid",
        publicCacheTtl: 120,
        publicWriteRateLimit: 15,
        requireTurnstile: true,
        ifNotExists: true,
        fields: [
          { field: "slug", sqlType: "TEXT", nullable: false, isUnique: true },
          { field: "title", sqlType: "TEXT", nullable: false },
          { field: "published", sqlType: "BOOLEAN", nullable: false, defaultValue: "0" },
          { field: "config", sqlType: "TEXT", interface: "json", nullable: true },
        ],
      }),
    });
    expect(createColRes.status).toBe(201);
    const colBody = (await createColRes.json()) as {
      data: {
        publicCacheTtl: number;
        publicWriteRateLimit: number | null;
        requireTurnstile: boolean;
      };
    };
    expect(colBody.data.publicCacheTtl).toBe(120);
    expect(colBody.data.publicWriteRateLimit).toBe(15);
    expect(colBody.data.requireTurnstile).toBe(true);

    // Idempotent repeat with ifNotExists: true returns 200
    const repeatRes = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "documents",
        primaryKeyType: "uuid",
        ifNotExists: true,
      }),
    });
    expect(repeatRes.status).toBe(200);
    expect(((await repeatRes.json()) as { meta: { existed: boolean } }).meta.existed).toBe(true);

    // Auto-generate UUID primary key + native JSON object & boolean write/read hydration
    const postRes = await api("/api/items/documents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "hello-world",
        title: "Hello World",
        published: true,
        config: { theme: "dark", blocks: [1, 2, 3] },
      }),
    });
    expect(postRes.status).toBe(201);
    const created = ((await postRes.json()) as { data: Record<string, unknown> }).data;
    expect(typeof created.id).toBe("string");
    expect((created.id as string).length).toBeGreaterThan(20);
    expect(created.published).toBe(true);
    expect(created.config).toEqual({ theme: "dark", blocks: [1, 2, 3] });

    // Read back via GET confirms hydrated boolean & parsed JSON
    const getRes = await api(`/api/items/documents/${created.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(getRes.status).toBe(200);
    const fetched = ((await getRes.json()) as { data: Record<string, unknown> }).data;
    expect(fetched.published).toBe(true);
    expect(fetched.config).toEqual({ theme: "dark", blocks: [1, 2, 3] });

    // Invalid JSON string rejected on write
    const badJsonRes = await api("/api/items/documents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "bad-json",
        title: "Bad JSON",
        published: false,
        config: "{not valid json",
      }),
    });
    expect(badJsonRes.status).toBe(400);
  });

  it("P0.3: BFF auth mode='json', 15s rotation grace window, and body /logout", async () => {
    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@v12.test",
        password: "password123",
        mode: "json",
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = (await loginRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(loginData.access_token).toBeTruthy();
    expect(loginData.refresh_token).toBeTruthy();
    expect(loginRes.headers.get("Set-Cookie")).toBeNull();

    // First refresh rotates token and returns new refresh_token in JSON
    const refresh1 = await api("/api/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        refresh_token: loginData.refresh_token,
        mode: "json",
      }),
    });
    expect(refresh1.status).toBe(200);
    const r1Data = (await refresh1.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(r1Data.refresh_token).toBeTruthy();
    expect(r1Data.refresh_token).not.toBe(loginData.refresh_token);

    // Concurrent/grace-window reuse of the OLD refresh_token succeeds with a valid access_token
    const refreshGrace = await api("/api/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        refresh_token: loginData.refresh_token,
        mode: "json",
      }),
    });
    expect(refreshGrace.status).toBe(200);
    const graceData = (await refreshGrace.json()) as {
      access_token: string;
      rotated_grace?: boolean;
    };
    expect(graceData.access_token).toBeTruthy();
    expect(graceData.rotated_grace).toBe(true);

    // Body /logout revokes the session without needing a cookie
    const logoutRes = await api("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: r1Data.refresh_token }),
    });
    expect(logoutRes.status).toBe(204);

    // Subsequent refresh with revoked token fails with 401
    const afterLogout = await api("/api/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: r1Data.refresh_token, mode: "json" }),
    });
    expect(afterLogout.status).toBe(401);
  });

  it("P0.4 + P0.5: PUT /api/permissions/batch, bulk array POST, and atomic POST /api/batch", async () => {
    // Batch permissions upsert
    const permRes = await api("/api/permissions/batch", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        permissions: [
          {
            policy_id: "public_policy",
            collection: "documents",
            action: "read",
            enabled: true,
            fields: ["id", "slug", "title", "published", "config"],
          },
          {
            policy_id: "public_policy",
            collection: "documents",
            action: "delete",
            enabled: false,
          },
        ],
      }),
    });
    expect(permRes.status).toBe(200);
    const permBody = (await permRes.json()) as { meta: { applied: number; enabled: number } };
    expect(permBody.meta.applied).toBe(2);
    expect(permBody.meta.enabled).toBe(1);

    // Bulk array create on POST /api/items/documents
    const bulkRes = await api("/api/items/documents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        { slug: "bulk-1", title: "Bulk 1", published: true, config: { step: 1 } },
        { slug: "bulk-2", title: "Bulk 2", published: false, config: { step: 2 } },
      ]),
    });
    expect(bulkRes.status).toBe(201);
    const bulkData = (await bulkRes.json()) as {
      data: Array<{ id: string; slug: string; published: boolean }>;
      meta: { count: number };
    };
    expect(bulkData.meta.count).toBe(2);
    expect(bulkData.data[0]!.published).toBe(true);
    expect(bulkData.data[1]!.published).toBe(false);

    // Atomic POST /api/batch (create + update + delete)
    const batchRes = await api("/api/batch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operations: [
          {
            op: "create",
            collection: "documents",
            data: { slug: "batch-3", title: "Batch 3", published: true },
          },
          {
            op: "update",
            collection: "documents",
            id: bulkData.data[0]!.id,
            data: { title: "Bulk 1 Updated" },
          },
          {
            op: "delete",
            collection: "documents",
            id: bulkData.data[1]!.id,
          },
        ],
      }),
    });
    expect(batchRes.status).toBe(200);
    const batchData = (await batchRes.json()) as {
      data: Array<{ op: string; data?: Record<string, unknown>; deleted?: boolean }>;
      meta: { count: number };
    };
    expect(batchData.meta.count).toBe(3);
    expect(batchData.data[0]!.op).toBe("create");
    expect(batchData.data[1]!.data?.title).toBe("Bulk 1 Updated");
    expect(batchData.data[2]!.deleted).toBe(true);
  });

  it("P1.2 + P1.3 + P1.4 + P1.5: ETag/If-Match 412, /by/:field/:value, POST /api/query/batch, and SDK parity", async () => {
    // P1.3: Unique-field lookup
    const byRes = await api("/api/items/documents/by/slug/hello-world", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(byRes.status).toBe(200);
    const etag = byRes.headers.get("ETag");
    expect(etag).toBeTruthy();
    const doc = ((await byRes.json()) as { data: { id: string; title: string } }).data;
    expect(doc.title).toBe("Hello World");

    // Non-unique field lookup rejected with 400
    const nonUniqueRes = await api("/api/items/documents/by/title/Hello%20World", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(nonUniqueRes.status).toBe(400);

    // P1.2: PATCH with wrong If-Match returns 412 Precondition Failed
    const conflictRes = await api(`/api/items/documents/${doc.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
        "If-Match": 'W/"stale-etag-value"',
      },
      body: JSON.stringify({ title: "Should Fail" }),
    });
    expect(conflictRes.status).toBe(412);

    // PATCH with matching If-Match succeeds and returns new ETag
    const okPatch = await api(`/api/items/documents/${doc.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
        "If-Match": etag!,
      },
      body: JSON.stringify({ title: "Hello World v2" }),
    });
    expect(okPatch.status).toBe(200);
    const nextEtag = okPatch.headers.get("ETag");
    expect(nextEtag).toBeTruthy();
    expect(nextEtag).not.toBe(etag);

    // P1.4: Parallel read batching via POST /api/query/batch
    const qbRes = await api("/api/query/batch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        queries: [
          { id: "published", collection: "documents", filter: { published: { _eq: true } } },
          { id: "all", collection: "documents", limit: 10 },
        ],
      }),
    });
    expect(qbRes.status).toBe(200);
    const qbData = (await qbRes.json()) as {
      data: Array<{ id: string; data: Record<string, unknown>[] }>;
    };
    expect(qbData.data.length).toBe(2);
    expect(qbData.data[0]!.id).toBe("published");
    expect(qbData.data[0]!.data.length).toBeGreaterThanOrEqual(2);

    // P1.5: Generated SDK includes X-Yunus-Key, by(), batch(), queryBatch(), files.list()
    const sdkRes = await api("/api/schema/sdk.ts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(sdkRes.status).toBe(200);
    const sdkCode = await sdkRes.text();
    expect(sdkCode).toContain("X-Flatbase-Key");
    expect(sdkCode).toContain("queryBatch(");
    expect(sdkCode).toContain("createMany(");
    expect(sdkCode).toContain("If-Match");
  });

  it("P1.1: GET /api/files supports visibility and mime_prefix filters", async () => {
    const fd1 = new FormData();
    fd1.append("file", new File(["hello"], "notes.txt", { type: "text/plain" }));
    fd1.append("visibility", "public");
    const up1 = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: fd1,
    });
    expect(up1.status).toBe(201);

    const fd2 = new FormData();
    fd2.append("file", new File([new Uint8Array([137, 80, 78, 71])], "pic.png", { type: "image/png" }));
    fd2.append("visibility", "private");
    const up2 = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: fd2,
    });
    expect(up2.status).toBe(201);
    const picId = ((await up2.json()) as { data: { id: string } }).data.id;

    const privList = await api("/api/files?visibility=private&mime_prefix=image/", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(privList.status).toBe(200);
    const privData = (await privList.json()) as { data: Array<{ id: string; visibility: string }> };
    expect(privData.data.length).toBe(1);
    expect(privData.data[0]!.id).toBe(picId);
    expect(privData.data[0]!.visibility).toBe("private");

    // Asset transform query params validate bounds and gracefully fall back in local dev
    const badW = await api(`/api/assets/${picId}?w=99999`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(badW.status).toBe(400);

    const okTransform = await api(`/api/assets/${picId}?w=400&fit=cover&format=auto`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(okTransform.status).toBe(200);
    expect(okTransform.headers.get("X-Flatbase-Image-Transform")).toBe("fallback");
  });
});
