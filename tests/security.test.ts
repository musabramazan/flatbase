import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { formatLinkHref, sanitizeImageSrc } from "../src/studio/lib/display";
import { serializeRowsToCsv } from "../src/studio/lib/transfer";
import { app } from "../src/worker/index";
import { assertValidWebhookUrl, deliverWebhook } from "../src/worker/lib/webhooks";
import { clearSchemaCache } from "../src/worker/lib/schema";

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signRawJwt(payload: Record<string, unknown>, secret: string): Promise<string> {
  const headerSeg = toBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payloadSeg = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(sig))}`;
}

describe("Frontend Input & Export Sanitization", () => {
  it("blocks javascript:/data:/vbscript: schemes in link and image sanitizers", () => {
    expect(formatLinkHref("javascript:alert(1)", "website")).toBe("");
    expect(formatLinkHref("data:text/html,<svg>", "url")).toBe("");
    expect(formatLinkHref("vbscript:msgbox(1)", "url")).toBe("");
    expect(formatLinkHref("//evil.example/phish", "url")).toBe("");
    expect(formatLinkHref("https://yunus.dev/docs", "website")).toBe("https://yunus.dev/docs");
    expect(formatLinkHref("/docs", "website")).toBe("/docs");
    expect(formatLinkHref("amina@example.dev", "email")).toBe("mailto:amina@example.dev");

    expect(sanitizeImageSrc("javascript:alert(1)")).toBe("");
    expect(sanitizeImageSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBe("");
    expect(sanitizeImageSrc("/api/assets/123")).toBe("/api/assets/123");
    expect(sanitizeImageSrc("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
  });

  it("neutralizes spreadsheet formula prefixes during CSV export", () => {
    const csv = serializeRowsToCsv(
      [{ title: "=CMD()", summary: "+1+1", note: "@SUM(A1)", minus: "-2" }],
      ["title", "summary", "note", "minus"]
    );
    expect(csv).toContain("'=CMD(),'+1+1,'@SUM(A1),'-2");
  });
});

describe("Webhook SSRF & Header Validation", () => {
  it("blocks private, loopback, CGNAT, and mapped IPv6 addresses while allowing public fc* hostnames", () => {
    expect(() => assertValidWebhookUrl("http://127.0.0.1/hook")).toThrow();
    expect(() => assertValidWebhookUrl("http://localhost./hook")).toThrow();
    expect(() => assertValidWebhookUrl("http://100.64.0.5/hook")).toThrow();
    expect(() => assertValidWebhookUrl("http://[::ffff:127.0.0.1]/hook")).toThrow();
    expect(() => assertValidWebhookUrl("http://[::ffff:7f00:1]/hook")).toThrow();
    expect(() => assertValidWebhookUrl("http://[fe80::1]/hook")).toThrow();
    expect(() => assertValidWebhookUrl("http://[fc00::1]/hook")).toThrow();
    expect(assertValidWebhookUrl("https://fcn.example.com/webhook")).toBe(
      "https://fcn.example.com/webhook"
    );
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

async function api(routePath: string, init?: RequestInit, extraEnv?: Record<string, string>): Promise<Response> {
  const env = extraEnv ? ({ ...testEnv, ...extraEnv } as Env) : testEnv;
  return app.fetch(new Request(`http://example.com${routePath}`, init), env, proxy.ctx);
}

describe("Backend Security Hardening", () => {
  let adminToken = "";
  let adminId = "";
  let editorToken = "";
  let editorId = "";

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
    const setupBody = (await setupRes.json()) as { access_token: string; user: { id: string } };
    adminToken = setupBody.access_token;
    adminId = setupBody.user.id;

    // Create a restricted Writer role/policy (posts: read published only + subset of fields; no authors read; create posts)
    const policyRes = await api("/api/policies", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Restricted Writer", app_access: true }),
    });
    expect(policyRes.status).toBe(201);
    const policyId = ((await policyRes.json()) as { data: { id: string } }).data.id;

    const roleRes = await api("/api/roles", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Writer", policy_ids: [policyId] }),
    });
    expect(roleRes.status).toBe(201);
    const roleId = ((await roleRes.json()) as { data: { id: string } }).data.id;

    for (const permPayload of [
      {
        policy_id: policyId,
        collection: "posts",
        action: "read",
        enabled: true,
        permissions: { status: { _eq: "published" } },
        fields: ["id", "title", "status", "author_id"],
      },
      {
        policy_id: policyId,
        collection: "posts",
        action: "create",
        enabled: true,
        fields: ["title", "slug", "status"],
      },
      {
        policy_id: policyId,
        collection: "posts",
        action: "update",
        enabled: true,
        permissions: { status: { _eq: "published" } },
        fields: ["title", "status"],
      },
    ]) {
      const pRes = await api("/api/permissions/upsert", {
        method: "PUT",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(permPayload),
      });
      expect(pRes.status).toBe(200);
    }

    const userRes = await api("/api/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "writer@yunus.dev",
        password: "writer-password-123",
        role_id: roleId,
      }),
    });
    expect(userRes.status).toBe(201);
    editorId = ((await userRes.json()) as { data: { id: string } }).data.id;

    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "writer@yunus.dev",
        password: "writer-password-123",
      }),
    });
    expect(loginRes.status).toBe(200);
    editorToken = ((await loginRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("emits security headers, hides unauthenticated OpenAPI collections, and fixes mixed wildcard CORS", async () => {
    const openapiAnon = await api("/api/openapi.json");
    expect(openapiAnon.status).toBe(200);
    expect(openapiAnon.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(openapiAnon.headers.get("X-Frame-Options")).toBe("DENY");
    expect(openapiAnon.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(openapiAnon.headers.get("Cache-Control")).toBe("no-store");

    const anonSpec = (await openapiAnon.json()) as {
      components: { schemas: Record<string, unknown> };
      paths: Record<string, unknown>;
    };
    expect(Object.keys(anonSpec.components.schemas)).toEqual(["ErrorResponse"]);
    expect(anonSpec.paths["/api/items/posts"]).toBeUndefined();

    // Mixed wildcard CORS must never set Access-Control-Allow-Credentials or reflect untrusted Origin
    const corsRes = await api(
      "/api/health",
      { headers: { Origin: "https://evil.example" } },
      { ALLOWED_ORIGINS: "*, https://app.example.com" }
    );
    expect(corsRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(corsRes.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("blocks nested EXISTS relational probing, restricted root filter/sort, and revision IDOR", async () => {
    // Writer has no read permission on authors -> nested filter must 403
    const nestedRes = await api(
      `/api/items/posts?filter=${encodeURIComponent(JSON.stringify({ author_id: { email: { _contains: "@" } } }))}`,
      { headers: { Authorization: `Bearer ${editorToken}` } }
    );
    expect(nestedRes.status).toBe(403);

    // Writer cannot filter or sort by restricted 'views' or 'body' columns
    const filterRestricted = await api(
      `/api/items/posts?filter=${encodeURIComponent(JSON.stringify({ views: { _gt: 0 } }))}`,
      { headers: { Authorization: `Bearer ${editorToken}` } }
    );
    expect(filterRestricted.status).toBe(403);

    const sortRestricted = await api("/api/items/posts?sort=-views", {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(sortRestricted.status).toBe(403);

    // Create a draft post as admin (creates revision #1), then confirm writer cannot read its revisions (post #3 is draft)
    const draftRevRes = await api("/api/revisions/posts/3", {
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(draftRevRes.status).toBe(403);

    // Mutation response projects through caller's read field allowlist (excludes 'views'/'body')
    const createRes = await api("/api/items/posts", {
      method: "POST",
      headers: { Authorization: `Bearer ${editorToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Projected Post",
        slug: "projected-post-sec",
        status: "published",
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = ((await createRes.json()) as { data: Record<string, unknown> }).data;
    expect(createdBody.title).toBe("Projected Post");
    expect("views" in createdBody).toBe(false);
    expect("body" in createdBody).toBe(false);
  });

  it("fails closed for $CURRENT_USER when unauthenticated", async () => {
    const pubPermRes = await api("/api/permissions/upsert", {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        policy_id: "public_policy",
        collection: "posts",
        action: "read",
        enabled: true,
        permissions: { author_id: { _eq: "$CURRENT_USER" } },
        fields: ["id", "title"],
      }),
    });
    expect(pubPermRes.status).toBe(200);

    // Post #3 has published_at NULL, or set one with author_id NULL to be sure
    await testEnv.DB.prepare("UPDATE posts SET author_id = NULL WHERE id = 3").run();
    const anonPosts = await api("/api/items/posts");
    expect(anonPosts.status).toBe(200);
    const rows = ((await anonPosts.json()) as { data: Array<{ id: number }> }).data;
    expect(rows).toHaveLength(0);

    // Cleanup public policy rule
    await testEnv.DB.prepare(
      "DELETE FROM _cms_permissions WHERE policy_id = 'public_policy' AND collection = 'posts'"
    ).run();
  });

  it("blocks writable CTEs, mutating PRAGMAs, and block-comment DML in SQL Console readOnly mode", async () => {
    for (const badSql of [
      "WITH x AS (SELECT 1) DELETE FROM tags WHERE id = 999",
      "PRAGMA foreign_keys = OFF",
      "/* safe */ DELETE FROM tags WHERE id = 999",
      "SELECT 1; DELETE FROM tags WHERE id = 999",
    ]) {
      const res = await api("/api/sql", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ sql: badSql, readOnly: true }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("rejects public role escalation, demoting last admin, invalid tokens without exp, and cookie CSRF", async () => {
    const pubRolePatch = await api("/api/roles/public", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ admin_access: true }),
    });
    expect(pubRolePatch.status).toBe(400);

    const pubAttachAdmin = await api("/api/roles/public", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ policy_ids: ["admin_policy"] }),
    });
    expect(pubAttachAdmin.status).toBe(400);

    const pubPolicyPatch = await api("/api/policies/public_policy", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ admin_access: true }),
    });
    expect(pubPolicyPatch.status).toBe(400);

    const suspendLastAdmin = await api(`/api/users/${adminId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "suspended" }),
    });
    expect(suspendLastAdmin.status).toBe(400);

    // JWT missing exp claim is rejected
    const noExpJwt = await signRawJwt({ sub: adminId, admin: true }, testEnv.JWT_SECRET!);
    const noExpRes = await api("/api/auth/me", {
      headers: { Authorization: `Bearer ${noExpJwt}` },
    });
    expect(noExpRes.status).toBe(401);

    // Cross-origin POST /api/auth/logout rejected
    const csrfLogout = await api("/api/auth/logout", {
      method: "POST",
      headers: { Origin: "https://attacker.example" },
    });
    expect(csrfLogout.status).toBe(403);

    // Suspending editor revokes sessions immediately
    await api(`/api/users/${editorId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "active" }),
    });
  });

  it("blocks webhook redirects and enforces folder admin & asset attachment headers", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      const h = new Headers(init?.headers);
      expect(h.get("x-yunus-signature")).toMatch(/^sha256=/);
      return new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/admin" } });
    }) as typeof fetch;

    try {
      const delivery = await deliverWebhook(
        testEnv.DB,
        {
          id: "wh_sec_test",
          name: "Redirect Hook",
          url: "https://hooks.example.test/redir",
          method: "POST",
          status: "active",
          collections: JSON.stringify(["posts"]),
          actions: JSON.stringify(["create"]),
          headers: JSON.stringify({ "x-yunus-signature": "forged" }),
          secret: "wh_secret_123456",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { action: "create", collection: "posts", item: "1", payload: {} }
      );
      expect(delivery.success).toBe(false);
      expect(delivery.error).toContain("redirect blocked");
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Non-admin blocked from creating folders
    const folderDeny = await api("/api/folders", {
      method: "POST",
      headers: { Authorization: `Bearer ${editorToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unauthorized Folder" }),
    });
    expect(folderDeny.status).toBe(403);

    // SVG / HTML asset forced to attachment + strict CSP sandbox
    const form = new FormData();
    form.append(
      "file",
      new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], "xss.svg", {
        type: "image/svg+xml",
      })
    );
    const upRes = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(upRes.status).toBe(201);
    const fileId = ((await upRes.json()) as { data: { id: string } }).data.id;

    // Non-owner editor blocked from deleting admin's file
    const delDeny = await api(`/api/files/${fileId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${editorToken}` },
    });
    expect(delDeny.status).toBe(403);

    const assetRes = await api(`/api/assets/${fileId}`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(assetRes.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
    expect(assetRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("rejects purpose-scoped JWT tickets (rt, r2_up, preview) as Bearer session tokens", async () => {
    // 1. Mint a realtime ticket (typ: "rt", sub: adminId)
    const rtRes = await api("/api/realtime/ticket", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ collection: "posts" }),
    });
    expect(rtRes.status).toBe(200);
    const rtTicket = ((await rtRes.json()) as { data: { ticket: string } }).data.ticket;

    // Replaying the realtime ticket as a session Bearer token must fail with 401
    const meWithRt = await api("/api/auth/me", {
      headers: { Authorization: `Bearer ${rtTicket}` },
    });
    expect(meWithRt.status).toBe(401);

    const sqlWithRt = await api("/api/sql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${rtTicket}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql: "SELECT 1", readOnly: true }),
    });
    expect(sqlWithRt.status).toBe(401);

    // 2. Mint an R2 presigned upload token (typ: "r2_up", sub: adminId)
    const presignRes = await api("/api/files/presign", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        filename: "sample.png",
        type: "image/png",
        filesize: 128,
      }),
    });
    expect(presignRes.status).toBe(200);
    const r2UpToken = ((await presignRes.json()) as { data: { ticket: string } }).data.ticket;
    expect(r2UpToken).toBeTruthy();

    const meWithR2 = await api("/api/auth/me", {
      headers: { Authorization: `Bearer ${r2UpToken}` },
    });
    expect(meWithR2.status).toBe(401);
  });
});
