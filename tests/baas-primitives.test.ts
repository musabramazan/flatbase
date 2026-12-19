import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { executeFlow, parseFlowRow, type RawFlowRow } from "../src/worker/lib/flows";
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

describe("BaaS Primitives — Batch A (P0)", () => {
  let adminToken = "";
  let tenantAId = "";
  let tenantBId = "";

  beforeAll(async () => {
    proxy = await getPlatformProxy<Env>({
      configPath: "./wrangler.jsonc",
      persist: false,
    });
    testEnv = {
      ...proxy.env,
      JWT_SECRET: "test-jwt-secret-at-least-32-characters-long-12345",
      ALLOWED_ORIGINS: "https://site-a.example.com,https://site-b.example.com",
      TURNSTILE_SECRET_KEY: "test-turnstile-secret-key",
    } as Env;
    clearSchemaCache();
    clearRateLimitBuckets();

    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", "0001_init.sql"));
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0002_baas_primitives.sql")
    );

    // Setup admin
    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@baas.test",
        password: "password123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;

    // Create two multi-tenant collections: pages (read) and submissions (create)
    await testEnv.DB.prepare(
      `CREATE TABLE pages (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         slug TEXT NOT NULL,
         title TEXT NOT NULL
       )`
    ).run();
    await testEnv.DB.prepare(
      `CREATE TABLE submissions (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         email TEXT NOT NULL,
         message TEXT
       )`
    ).run();
    clearSchemaCache();

    // Create Tenant A & Tenant B
    const tARes = await api("/api/tenants", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Tenant A", slug: "tenant-a" }),
    });
    expect(tARes.status).toBe(201);
    tenantAId = ((await tARes.json()) as { data: { id: string } }).data.id;

    const tBRes = await api("/api/tenants", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Tenant B", slug: "tenant-b" }),
    });
    expect(tBRes.status).toBe(201);
    tenantBId = ((await tBRes.json()) as { data: { id: string } }).data.id;

    // Grant public_policy read on pages & create on submissions
    await testEnv.DB.prepare(
      `INSERT INTO _cms_permissions (id, policy_id, collection, action, fields)
       VALUES (?, 'public_policy', 'pages', 'read', '*')`
    )
      .bind(crypto.randomUUID())
      .run();
    await testEnv.DB.prepare(
      `INSERT INTO _cms_permissions (id, policy_id, collection, action, fields)
       VALUES (?, 'public_policy', 'submissions', 'create', '*')`
    )
      .bind(crypto.randomUUID())
      .run();

    // Seed pages for Tenant A and Tenant B
    await testEnv.DB.prepare(
      `INSERT INTO pages (tenant_id, slug, title) VALUES (?, 'home', 'Tenant A Home'), (?, 'home', 'Tenant B Home')`
    )
      .bind(tenantAId, tenantBId)
      .run();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await proxy.dispose();
  });

  it("enforces publishable key creation rules, granular scopes, tenant isolation, origin checks, and non-escalation", async () => {
    // 1. Publishable key with '*' scope must be rejected
    const badPkRes = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Bad PK",
        key_type: "publishable",
        tenant_id: tenantAId,
        scopes: ["*"],
      }),
    });
    expect(badPkRes.status).toBe(400);

    // 2. Create valid publishable key for Tenant A
    const pkRes = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Tenant A Site Key",
        key_type: "publishable",
        tenant_id: tenantAId,
        allowed_origins: ["https://site-a.example.com"],
        scopes: ["pages:read", "submissions:create"],
      }),
    });
    expect(pkRes.status).toBe(201);
    const pkBody = (await pkRes.json()) as {
      data: { token: string; key_type: string; tenant_id: string; allowed_origins: string[] };
    };
    const pkToken = pkBody.data.token;
    expect(pkToken.startsWith("yun_pk_")).toBe(true);
    expect(pkBody.data.key_type).toBe("publishable");
    expect(pkBody.data.tenant_id).toBe(tenantAId);

    // 3. Origin mismatch blocked with 403 ORIGIN_NOT_ALLOWED
    const badOriginRes = await api("/api/items/pages", {
      headers: {
        "X-Yunus-Key": pkToken,
        Origin: "https://evil.example.com",
      },
    });
    expect(badOriginRes.status).toBe(403);
    const badOriginJson = (await badOriginRes.json()) as { errors: Array<{ extensions: { code: string } }> };
    expect(badOriginJson.errors[0]?.extensions.code).toBe("ORIGIN_NOT_ALLOWED");

    // 4. Matching origin + X-Yunus-Key reads ONLY Tenant A pages
    const readRes = await api("/api/items/pages", {
      headers: {
        "X-Yunus-Key": pkToken,
        Origin: "https://site-a.example.com",
      },
    });
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as { data: Array<{ tenant_id: string; title: string }> };
    expect(readJson.data).toHaveLength(1);
    expect(readJson.data[0]?.tenant_id).toBe(tenantAId);
    expect(readJson.data[0]?.title).toBe("Tenant A Home");

    // 5. Granular scope blocks reading submissions (only submissions:create is granted)
    const blockedRead = await api("/api/items/submissions", {
      headers: { Authorization: `Bearer ${pkToken}` },
    });
    expect(blockedRead.status).toBe(403);

    // 6. Granular scope allows creating submission & auto-stamps tenant_id = tenantAId
    const createSub = await api("/api/items/submissions", {
      method: "POST",
      headers: {
        "X-Yunus-Key": pkToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "visitor@a.test", message: "Hello!" }),
    });
    expect(createSub.status).toBe(201);
    const savedSub = await testEnv.DB.prepare(
      `SELECT tenant_id, email FROM submissions WHERE email = 'visitor@a.test'`
    ).first<{ tenant_id: string; email: string }>();
    expect(savedSub?.tenant_id).toBe(tenantAId);

    // 7. Attempting to spoof Tenant B in payload is rejected with 403 TENANT_ISOLATION_VIOLATION
    const spoofRes = await api("/api/items/submissions", {
      method: "POST",
      headers: {
        "X-Yunus-Key": pkToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tenant_id: tenantBId,
        email: "spoof@b.test",
        message: "Nope",
      }),
    });
    expect(spoofRes.status).toBe(403);

    // 8. Non-escalation: publishable key cannot access /api/keys, /api/secrets, or /api/mcp
    for (const restricted of ["/api/keys", "/api/secrets", "/api/auth/me"]) {
      const res = await api(restricted, {
        headers: { Authorization: `Bearer ${pkToken}` },
      });
      expect(res.status).toBe(403);
    }

    // 9. Suspending Tenant A immediately blocks the publishable key with 403 TENANT_SUSPENDED
    await api(`/api/tenants/${tenantAId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "suspended" }),
    });
    const suspendedRes = await api("/api/items/pages", {
      headers: { "X-Yunus-Key": pkToken },
    });
    expect(suspendedRes.status).toBe(403);
    const suspendedJson = (await suspendedRes.json()) as { errors: Array<{ extensions: { code: string } }> };
    expect(suspendedJson.errors[0]?.extensions.code).toBe("TENANT_SUSPENDED");

    // Re-activate Tenant A for subsequent tests
    await api(`/api/tenants/${tenantAId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "active" }),
    });
  });

  it("encrypts secrets at rest, resolves {{$secret.NAME}} strictly per tenant, and redacts secrets from flow runs", async () => {
    const tenantSecretVal = "sk_live_tenant_a_super_secret_99999";
    const globalSecretVal = "sk_live_global_admin_secret_88888";

    // Create a tenant-A secret and a global secret
    const s1 = await api("/api/secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "RESEND_KEY", value: tenantSecretVal, tenant_id: tenantAId }),
    });
    expect(s1.status).toBe(201);
    const s1Json = (await s1.json()) as { data: Record<string, unknown> };
    expect(s1Json.data.name).toBe("RESEND_KEY");
    expect(s1Json.data.value).toBeUndefined();
    expect(s1Json.data.ciphertext).toBeUndefined();

    const sGlobal = await api("/api/secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "GLOBAL_ONLY_KEY", value: globalSecretVal }),
    });
    expect(sGlobal.status).toBe(201);

    // Listing secrets never leaks plaintext or ciphertext
    const listRes = await api("/api/secrets", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(tenantSecretVal);
    expect(listText).not.toContain(globalSecretVal);
    expect(listText).not.toContain("ciphertext");

    // Create a Tenant-A flow that references both RESEND_KEY (owned) and GLOBAL_ONLY_KEY (should NOT resolve!)
    const flowRes = await api("/api/flows", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Tenant A Mailer",
        tenant_id: tenantAId,
        trigger_type: "manual",
        operations: [
          {
            type: "http_request",
            url: "https://hooks.example.com/notify",
            method: "POST",
            headers: {
              Authorization: "Bearer {{$secret.RESEND_KEY}}",
              "X-Global-Attempt": "{{$secret.GLOBAL_ONLY_KEY}}",
            },
            body: "{\"email\":\"{{payload.email}}\"}",
          },
        ],
      }),
    });
    expect(flowRes.status).toBe(201);
    const flowId = ((await flowRes.json()) as { data: { id: string } }).data.id;

    let capturedAuthHeader = "";
    let capturedGlobalHeader = "";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const hdrs = init?.headers as Record<string, string>;
      capturedAuthHeader = hdrs?.Authorization ?? "";
      capturedGlobalHeader = hdrs?.["X-Global-Attempt"] ?? "";
      // Echo the secret back in response body to test redaction invariant!
      return new Response(`echo:${tenantSecretVal}`, { status: 200 });
    });

    try {
      const row = await testEnv.DB.prepare(`SELECT * FROM _cms_flows WHERE id = ?`)
        .bind(flowId)
        .first<RawFlowRow>();
      const runResult = await executeFlow(testEnv, parseFlowRow(row!), {
        action: "manual",
        payload: { email: "lead@a.test" },
      });

      expect(runResult.status).toBe("success");
      expect(capturedAuthHeader).toBe(`Bearer ${tenantSecretVal}`);
      // Tenant flow must NOT read global admin secret
      expect(capturedGlobalHeader).toBe("");

      // Secret must be redacted in returned output and persisted _cms_flow_runs
      expect(JSON.stringify(runResult.steps)).not.toContain(tenantSecretVal);
      expect(JSON.stringify(runResult.steps)).toContain("[REDACTED]");

      const persistedRun = await testEnv.DB.prepare(
        `SELECT steps_output, error FROM _cms_flow_runs WHERE id = ?`
      )
        .bind(runResult.id)
        .first<{ steps_output: string; error: string | null }>();
      expect(persistedRun?.steps_output).not.toContain(tenantSecretVal);
      expect(persistedRun?.steps_output).toContain("[REDACTED]");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("isolates tenant-scoped flows and prevents cross-tenant writes inside flow operations", async () => {
    // Create a Tenant-A flow attempting to update Tenant B's page
    const tenantBPage = await testEnv.DB.prepare(
      `SELECT id FROM pages WHERE tenant_id = ? LIMIT 1`
    )
      .bind(tenantBId)
      .first<{ id: number }>();

    const badUpdateFlowRes = await api("/api/flows", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Tenant A Update Attempt",
        tenant_id: tenantAId,
        trigger_type: "manual",
        operations: [
          {
            type: "update_item",
            collection: "pages",
            item_id: String(tenantBPage!.id),
            data: { title: "Hacked by Tenant A" },
          },
        ],
      }),
    });
    expect(badUpdateFlowRes.status).toBe(201);
    const flowId = ((await badUpdateFlowRes.json()) as { data: { id: string } }).data.id;

    const row = await testEnv.DB.prepare(`SELECT * FROM _cms_flows WHERE id = ?`)
      .bind(flowId)
      .first<RawFlowRow>();
    const runResult = await executeFlow(testEnv, parseFlowRow(row!), {
      action: "manual",
      payload: {},
    });
    expect(runResult.status).toBe("success");
    // 0 rows changed because WHERE id = ? AND tenant_id = tenantAId
    expect((runResult.steps[0]?.output as { changes: number }).changes).toBe(0);

    const checkPage = await testEnv.DB.prepare(`SELECT title FROM pages WHERE id = ?`)
      .bind(tenantBPage!.id)
      .first<{ title: string }>();
    expect(checkPage?.title).toBe("Tenant B Home");
  });

  it("enforces field-level validation rules, Turnstile verification, and public write rate limits", async () => {
    clearRateLimitBuckets();

    // Configure validation on submissions.email and submissions.message
    const patchEmail = await api("/api/fields/submissions/email", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        required: true,
        validation: { format: "email", maxLength: 120 },
      }),
    });
    expect(patchEmail.status).toBe(200);

    const patchMsg = await api("/api/fields/submissions/message", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        validation: { minLength: 5, maxLength: 100 },
      }),
    });
    expect(patchMsg.status).toBe(200);

    // Enable Turnstile + low rate limit (2 writes / 10m) on submissions
    const patchCol = await api("/api/collections/submissions", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        publicWriteRateLimit: 2,
        requireTurnstile: true,
      }),
    });
    expect(patchCol.status).toBe(200);

    // Create a publishable key for Tenant A with submissions:create
    const pkRes = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Form Key",
        key_type: "publishable",
        tenant_id: tenantAId,
        scopes: ["submissions:create"],
      }),
    });
    const pkToken = ((await pkRes.json()) as { data: { token: string } }).data.token;

    // 1. Missing X-Turnstile-Token -> 403 BOT_VERIFICATION_FAILED
    const noTokenRes = await api("/api/items/submissions", {
      method: "POST",
      headers: {
        "X-Yunus-Key": pkToken,
        "CF-Connecting-IP": "203.0.113.10",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "valid@example.com", message: "Hello there" }),
    });
    expect(noTokenRes.status).toBe(403);
    const noTokenJson = (await noTokenRes.json()) as { errors: Array<{ extensions: { code: string } }> };
    expect(noTokenJson.errors[0]?.extensions.code).toBe("BOT_VERIFICATION_FAILED");

    // Mock Turnstile siteverify
    clearRateLimitBuckets();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const bodyStr = String(init?.body ?? "");
      const success = bodyStr.includes("response=good-token");
      return new Response(JSON.stringify({ success }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      // 2. Bad Turnstile token -> 403 BOT_VERIFICATION_FAILED
      const badTsRes = await api("/api/items/submissions", {
        method: "POST",
        headers: {
          "X-Yunus-Key": pkToken,
          "X-Turnstile-Token": "bad-token",
          "CF-Connecting-IP": "203.0.113.11",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "valid@example.com", message: "Hello there" }),
      });
      expect(badTsRes.status).toBe(403);

      // 3. Good Turnstile token but invalid email -> 400 FAILED_VALIDATION
      clearRateLimitBuckets();
      const badEmailRes = await api("/api/items/submissions", {
        method: "POST",
        headers: {
          "X-Yunus-Key": pkToken,
          "X-Turnstile-Token": "good-token",
          "CF-Connecting-IP": "203.0.113.12",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "not-an-email", message: "Hello there" }),
      });
      expect(badEmailRes.status).toBe(400);
      const badEmailJson = (await badEmailRes.json()) as { errors: Array<{ extensions: { code: string } }> };
      expect(badEmailJson.errors[0]?.extensions.code).toBe("FAILED_VALIDATION");

      // 4. Good Turnstile token + valid payload (hit #2 for IP 203.0.113.12) -> 201
      const okRes = await api("/api/items/submissions", {
        method: "POST",
        headers: {
          "X-Yunus-Key": pkToken,
          "X-Turnstile-Token": "good-token",
          "CF-Connecting-IP": "203.0.113.12",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "good@example.com", message: "Hello world!" }),
      });
      expect(okRes.status).toBe(201);

      // 5. 3rd public write from same IP exceeds limit=2 -> 429 RATE_LIMITED
      const limitedRes = await api("/api/items/submissions", {
        method: "POST",
        headers: {
          "X-Yunus-Key": pkToken,
          "X-Turnstile-Token": "good-token",
          "CF-Connecting-IP": "203.0.113.12",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "third@example.com", message: "Hello again!" }),
      });
      expect(limitedRes.status).toBe(429);
      expect(limitedRes.headers.get("Retry-After")).toBeTruthy();

      // 6. Admin JWT bypasses Turnstile & public write rate limit (but still enforces field validation!)
      const adminBadMsg = await api("/api/items/submissions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "CF-Connecting-IP": "203.0.113.12",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ tenant_id: tenantAId, email: "admin@example.com", message: "hi" }),
      });
      expect(adminBadMsg.status).toBe(400);

      const adminOk = await api("/api/items/submissions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "CF-Connecting-IP": "203.0.113.12",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tenant_id: tenantAId,
          email: "admin@example.com",
          message: "Admin bypasses Turnstile & rate limit",
        }),
      });
      expect(adminOk.status).toBe(201);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("supports opt-in cacheable public reads with Cache-Control, weak ETag, 304, and Vary while keeping admin reads no-store", async () => {
    const patchCol = await api("/api/collections/pages", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ publicCacheTtl: 60 }),
    });
    expect(patchCol.status).toBe(200);

    const pkRes = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Pages Cache Key",
        key_type: "publishable",
        tenant_id: tenantAId,
        scopes: ["pages:read"],
      }),
    });
    const pkToken = ((await pkRes.json()) as { data: { token: string } }).data.token;

    // Publishable read gets Cache-Control, weak ETag, and Vary
    const res1 = await api("/api/items/pages", {
      headers: {
        "X-Yunus-Key": pkToken,
        Origin: "https://site-a.example.com",
      },
    });
    expect(res1.status).toBe(200);
    expect(res1.headers.get("Cache-Control")).toBe(
      "public, max-age=60, stale-while-revalidate=120"
    );
    const etag = res1.headers.get("ETag");
    expect(etag?.startsWith('W/"')).toBe(true);
    const vary = res1.headers.get("Vary") ?? "";
    expect(vary).toContain("Origin");
    expect(vary).toContain("Authorization");
    expect(vary).toContain("X-Yunus-Key");

    // Conditional request with matching If-None-Match -> 304 Not Modified
    const res304 = await api("/api/items/pages", {
      headers: {
        "X-Yunus-Key": pkToken,
        "If-None-Match": etag!,
      },
    });
    expect(res304.status).toBe(304);
    expect(res304.headers.get("ETag")).toBe(etag);

    // Admin JWT read must STILL receive Cache-Control: no-store
    const adminRead = await api("/api/items/pages", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminRead.status).toBe(200);
    expect(adminRead.headers.get("Cache-Control")).toBe("no-store");
  });

  it("enforces write-only private file uploads (files:upload_private) for publishable keys", async () => {
    clearRateLimitBuckets();

    const pkRes = await api("/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Public CV Upload Key",
        key_type: "publishable",
        tenant_id: tenantAId,
        scopes: ["files:upload_private"],
      }),
    });
    expect(pkRes.status).toBe(201);
    const pkToken = ((await pkRes.json()) as { data: { token: string } }).data.token;

    // 1. Valid PDF upload with visibility=public -> forced private, minimal receipt, tenant_id stamped, uploaded_by null
    const pdfForm = new FormData();
    pdfForm.append("file", new File(["%PDF-1.4 fake resume"], "resume.pdf", { type: "application/pdf" }));
    pdfForm.append("visibility", "public");

    const uploadRes = await api("/api/files", {
      method: "POST",
      headers: {
        "X-Yunus-Key": pkToken,
        "CF-Connecting-IP": "198.51.100.1",
      },
      body: pdfForm,
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as {
      data: { id: string; filename_download: string; type: string; filesize: number; visibility: string; storage_key?: string };
    };
    const fileId = uploadJson.data.id;
    expect(uploadJson.data.visibility).toBe("private");
    expect(uploadJson.data.filename_download).toBe("resume.pdf");
    expect(uploadJson.data.storage_key).toBeUndefined();

    const dbRow = await testEnv.DB.prepare(
      `SELECT tenant_id, visibility, uploaded_by FROM _cms_files WHERE id = ?`
    )
      .bind(fileId)
      .first<{ tenant_id: string | null; visibility: string; uploaded_by: string | null }>();
    expect(dbRow?.tenant_id).toBe(tenantAId);
    expect(dbRow?.visibility).toBe("private");
    expect(dbRow?.uploaded_by).toBeNull();

    // 2. Private asset is NOT readable unauthenticated (401) or with the publishable key (403)
    const unauthAsset = await api(`/api/assets/${fileId}`);
    expect(unauthAsset.status).toBe(401);

    const pkAsset = await api(`/api/assets/${fileId}`, {
      headers: { "X-Yunus-Key": pkToken },
    });
    expect(pkAsset.status).toBe(403);

    // 3. Publishable key cannot list, delete, or sign files
    expect((await api("/api/files", { headers: { "X-Yunus-Key": pkToken } })).status).toBe(403);
    expect(
      (await api(`/api/files/${fileId}`, { method: "DELETE", headers: { "X-Yunus-Key": pkToken } })).status
    ).toBe(403);
    expect(
      (
        await api(`/api/files/${fileId}/sign`, {
          method: "POST",
          headers: { "X-Yunus-Key": pkToken, "Content-Type": "application/json" },
          body: JSON.stringify({ expires_in: 60 }),
        })
      ).status
    ).toBe(403);

    // 4. Rejects active MIME types (text/html, image/svg+xml) with 400 UNSUPPORTED_MEDIA_TYPE
    for (const [fname, mime] of [
      ["evil.html", "text/html"],
      ["icon.svg", "image/svg+xml"],
    ] as const) {
      const badForm = new FormData();
      badForm.append("file", new File(["<script>alert(1)</script>"], fname, { type: mime }));
      const badRes = await api("/api/files", {
        method: "POST",
        headers: {
          "X-Yunus-Key": pkToken,
          "CF-Connecting-IP": "198.51.100.2",
        },
        body: badForm,
      });
      expect(badRes.status).toBe(400);
      const badJson = (await badRes.json()) as { errors: Array<{ extensions: { code: string } }> };
      expect(badJson.errors[0]?.extensions.code).toBe("UNSUPPORTED_MEDIA_TYPE");
    }

    // 5. Rejects oversized uploads (>10 MB) with 400 FILE_TOO_LARGE
    const bigRes = await api("/api/files", {
      method: "POST",
      headers: {
        "X-Yunus-Key": pkToken,
        "CF-Connecting-IP": "198.51.100.3",
        "Content-Length": String(12 * 1024 * 1024),
      },
      body: "placeholder",
    });
    expect(bigRes.status).toBe(400);
    const bigJson = (await bigRes.json()) as { errors: Array<{ extensions: { code: string } }> };
    expect(bigJson.errors[0]?.extensions.code).toBe("FILE_TOO_LARGE");

    // 6. Rate limiting: 15 uploads allowed per 10m per IP, 16th returns 429 RATE_LIMITED
    clearRateLimitBuckets();
    for (let i = 0; i < 15; i++) {
      const f = new FormData();
      f.append("file", new File([`doc ${i}`], `doc-${i}.txt`, { type: "text/plain" }));
      const r = await api("/api/files", {
        method: "POST",
        headers: {
          "X-Yunus-Key": pkToken,
          "CF-Connecting-IP": "198.51.100.99",
        },
        body: f,
      });
      expect(r.status).toBe(201);
    }
    const f16 = new FormData();
    f16.append("file", new File(["doc 16"], "doc-16.txt", { type: "text/plain" }));
    const limited = await api("/api/files", {
      method: "POST",
      headers: {
        "X-Yunus-Key": pkToken,
        "CF-Connecting-IP": "198.51.100.99",
      },
      body: f16,
    });
    expect(limited.status).toBe(429);
  });
});
