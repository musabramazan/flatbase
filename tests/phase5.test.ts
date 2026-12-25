import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { app } from "../src/worker/index";
import { clearSchemaCache } from "../src/worker/lib/schema";
import { signWebhookPayload } from "../src/worker/lib/webhooks";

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

describe("Phase 5: Event Webhooks, OpenAPI 3.1 & Project Settings", () => {
  let adminToken = "";
  let memberToken = "";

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

    const roleRes = await api("/api/roles", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Member", admin_access: false }),
    });
    const memberRole = ((await roleRes.json()) as { data: { id: string } }).data;

    await api("/api/users", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "member@yunus.dev",
        password: "member-password-123",
        role_id: memberRole.id,
      }),
    });

    const memberLogin = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "member@yunus.dev",
        password: "member-password-123",
      }),
    });
    memberToken = ((await memberLogin.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("manages webhooks, validates URLs, delivers HMAC-signed payloads, logs deliveries, and dispatches on item writes", async () => {
    // Reject non-http/https schemes
    const badRes = await api("/api/webhooks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Invalid Hook",
        url: "ftp://hooks.example.test/invalid",
        collections: ["tags"],
        actions: ["create"],
      }),
    });
    expect(badRes.status).toBe(400);

    // Create signed webhook
    const secret = "yunus_whsec_test_secret_123456";
    const createRes = await api("/api/webhooks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Tag Sync Hook",
        url: "https://hooks.example.test/events",
        method: "POST",
        collections: ["tags"],
        actions: ["create", "update"],
        headers: { "X-Custom-Header": "yunus-edge" },
        secret,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as {
      data: { id: string; has_secret: boolean; secret?: string };
    }).data;
    expect(created.has_secret).toBe(true);
    expect(created.secret).toBeUndefined();

    // List omits raw secret
    const listRes = await api("/api/webhooks", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: Array<{ id: string; has_secret: boolean; secret?: string }>;
    };
    expect(listBody.data.length).toBe(1);
    expect(listBody.data[0]?.has_secret).toBe(true);
    expect(listBody.data[0]?.secret).toBeUndefined();

    // Scoped globalThis.fetch spy (only intercept hooks.example.test)
    const originalFetch = globalThis.fetch;
    const captured: Array<{
      url: string;
      headers: Headers;
      body: string;
    }> = [];
    let notifyDispatch: (() => void) | null = null;
    const waitForDispatch = new Promise<void>((resolve) => {
      notifyDispatch = resolve;
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const targetUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (targetUrl.startsWith("https://hooks.example.test")) {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        const headers = new Headers(init?.headers);
        captured.push({ url: targetUrl, headers, body: bodyText });
        if (captured.length >= 2 && notifyDispatch) {
          notifyDispatch();
        }
        return new Response(JSON.stringify({ received: true }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      // 1) Synchronous test ping
      const pingRes = await api(`/api/webhooks/${created.id}/test`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(pingRes.status).toBe(200);
      const pingBody = (await pingRes.json()) as {
        data: { success: boolean; response_status: number; event: string };
      };
      expect(pingBody.data.success).toBe(true);
      expect(pingBody.data.response_status).toBe(202);
      expect(pingBody.data.event).toBe("tags.create");

      const firstCall = captured[0]!;
      expect(firstCall.headers.get("X-Flatbase-Event")).toBe("tags.create");
      expect(firstCall.headers.get("X-Custom-Header")).toBe("yunus-edge");
      const expectedSig = await signWebhookPayload(secret, firstCall.body);
      expect(firstCall.headers.get("X-Flatbase-Signature")).toBe(expectedSig);

      // 2) Automatic background dispatch on item write
      const createTagRes = await api("/api/items/tags", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Webhooks", slug: "webhooks", color: "#d9580e" }),
      });
      expect(createTagRes.status).toBe(201);

      await Promise.race([
        waitForDispatch,
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
      expect(captured.length).toBeGreaterThanOrEqual(2);
      const autoPayload = JSON.parse(captured[1]!.body) as {
        event: string;
        collection: string;
        payload: { slug: string };
      };
      expect(autoPayload.event).toBe("tags.create");
      expect(autoPayload.collection).toBe("tags");
      expect(autoPayload.payload.slug).toBe("webhooks");

      // Delivery logs persisted
      const deliveriesRes = await api(`/api/webhooks/${created.id}/deliveries`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(deliveriesRes.status).toBe(200);
      const deliveriesBody = (await deliveriesRes.json()) as {
        data: Array<{ success: boolean; response_status: number }>;
      };
      expect(deliveriesBody.data.length).toBeGreaterThanOrEqual(1);
      expect(deliveriesBody.data[0]?.success).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Patch & Delete
    const patchRes = await api(`/api/webhooks/${created.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "inactive", secret: null }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { data: { status: string; has_secret: boolean } })
      .data;
    expect(patched.status).toBe("inactive");
    expect(patched.has_secret).toBe(false);

    const deleteRes = await api(`/api/webhooks/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(deleteRes.status).toBe(200);
  });

  it("generates live OpenAPI 3.1 schema and updates project settings cleanly", async () => {
    // OpenAPI spec (scoped to caller's readable collections)
    const openapiRes = await api("/api/openapi.json", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(openapiRes.status).toBe(200);
    const spec = (await openapiRes.json()) as {
      openapi: string;
      info: { title: string; version: string };
      components: { schemas: Record<string, unknown> };
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.components.schemas.PostsRow).toBeDefined();
    expect(spec.components.schemas.AuthorsRow).toBeDefined();
    expect(spec.paths["/api/items/posts"]).toBeDefined();
    expect(spec.paths["/api/items/posts/{id}"]).toBeDefined();

    // Non-admin blocked from updating settings
    const forbiddenRes = await api("/api/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${memberToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project_name: "Hacked" }),
    });
    expect(forbiddenRes.status).toBe(403);

    // Admin updates project name
    const updateRes = await api("/api/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ project_name: "Yunus Edge CMS" }),
    });
    expect(updateRes.status).toBe(200);

    const statusRes = await api("/api/auth/status");
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { projectName: string };
    expect(statusBody.projectName).toBe("Yunus Edge CMS");

    const updatedOpenApi = (
      await (
        await api("/api/openapi.json", {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()
    ) as {
      info: { title: string };
    };
    expect(updatedOpenApi.info.title).toBe("Yunus Edge CMS API");
  });
});
