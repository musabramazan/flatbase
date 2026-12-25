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

describe("Flatbase v1.4.0 — Enums, Atomic Batch Increment/Where, Tenant Provisioning, Auth & Schema Sync", () => {
  let adminToken = "";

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

    for (const mig of [
      "0001_init.sql",
      "0002_baas_primitives.sql",
      "0003_auth_rotation_grace.sql",
      "0004_media_and_password_reset.sql",
      "0005_email_verification.sql",
    ]) {
      await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", mig));
    }

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@v14.test",
        password: "adminpassword123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("creates enum fields without SQLite CHECK constraints, validates at API layer, and evolves choices without table rebuild", async () => {
    const createColRes = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "orders",
        primaryKeyType: "uuid",
        fields: [
          {
            field: "state",
            sqlType: "TEXT",
            nullable: false,
            defaultValue: "draft",
            choices: ["draft", "paid"],
          },
          {
            field: "credits",
            sqlType: "INTEGER",
            nullable: false,
            defaultValue: "0",
          },
        ],
      }),
    });
    expect(createColRes.status).toBe(201);
    const createdCol = (await createColRes.json()) as {
      data: { fields: Array<{ name: string; choices?: Array<{ value: string; text: string }> }> };
      sql: string[];
    };
    // No SQLite CHECK constraint emitted in DDL
    expect(createdCol.sql.join("\n")).not.toContain("CHECK (");
    const stateField = createdCol.data.fields.find((f) => f.name === "state");
    expect(stateField?.choices?.map((c) => c.value)).toEqual(["draft", "paid"]);

    // Rejects invalid enum value with 400 FAILED_VALIDATION
    const badRes = await api("/api/items/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: "shipped", credits: 10 }),
    });
    expect(badRes.status).toBe(400);

    // Accepts valid enum value
    const okRes = await api("/api/items/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: "paid", credits: 10 }),
    });
    expect(okRes.status).toBe(201);

    // Evolve enum choices via PATCH — zero DDL / zero table rebuild!
    const evolveRes = await api("/api/fields/orders/state", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ choices: ["draft", "paid", "shipped"] }),
    });
    expect(evolveRes.status).toBe(200);
    const evolvedJson = (await evolveRes.json()) as {
      data: { choices?: Array<{ value: string; text: string }> };
      sql: string[];
    };
    expect(evolvedJson.sql).toEqual([]);
    expect(evolvedJson.data.choices?.map((c) => c.value)).toEqual(["draft", "paid", "shipped"]);

    // Now "shipped" is accepted
    const ok2Res = await api("/api/items/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: "shipped", credits: 25 }),
    });
    expect(ok2Res.status).toBe(201);
  });

  it("supports atomic increment and conditional where guards in POST /api/batch", async () => {
    const seedRes = await api("/api/items/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: "paid", credits: 100 }),
    });
    expect(seedRes.status).toBe(201);
    const orderId = ((await seedRes.json()) as { data: { id: string } }).data.id;

    // Atomic debit with where guard: credits >= 40
    const batchOk = await api("/api/batch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operations: [
          {
            op: "update",
            collection: "orders",
            id: orderId,
            increment: { credits: -40 },
            where: { credits: { _gte: 40 } },
          },
        ],
      }),
    });
    expect(batchOk.status).toBe(200);
    const batchOkJson = (await batchOk.json()) as {
      data: Array<{ data: { credits: number } }>;
    };
    expect(batchOkJson.data[0]?.data.credits).toBe(60);

    // Failing where guard (credits >= 100 when only 60 left) returns 409 CONDITION_FAILED
    // and does NOT execute earlier ops in the same batch!
    const batchFail = await api("/api/batch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operations: [
          {
            op: "create",
            collection: "orders",
            data: { state: "draft", credits: 999 },
          },
          {
            op: "update",
            collection: "orders",
            id: orderId,
            increment: { credits: -100 },
            where: { credits: { _gte: 100 } },
          },
        ],
      }),
    });
    expect(batchFail.status).toBe(409);
    const failJson = (await batchFail.json()) as {
      errors: Array<{ extensions?: { code?: string } }>;
    };
    expect(failJson.errors[0]?.extensions?.code).toBe("CONDITION_FAILED");

    // Verify neither the create nor the update was applied
    const checkDrafts = await api(
      `/api/items/orders?filter=${encodeURIComponent(JSON.stringify({ credits: { _eq: 999 } }))}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const draftsJson = (await checkDrafts.json()) as { data: unknown[] };
    expect(draftsJson.data.length).toBe(0);

    // Concurrent race: two parallel multi-op batches compete for the remaining 60 credits.
    // Exactly one must commit (creating 1 side-effect row) and the other must roll back completely with 409.
    const makeRaceReq = () =>
      api("/api/batch", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          operations: [
            {
              op: "create",
              collection: "orders",
              data: { state: "draft", credits: 777 },
            },
            {
              op: "update",
              collection: "orders",
              id: orderId,
              increment: { credits: -60 },
              where: { credits: { _gte: 60 } },
            },
          ],
        }),
      });

    const [r1, r2] = await Promise.all([makeRaceReq(), makeRaceReq()]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const raceSideEffects = await api(
      `/api/items/orders?filter=${encodeURIComponent(JSON.stringify({ credits: { _eq: 777 } }))}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    const sideEffectsJson = (await raceSideEffects.json()) as { data: unknown[] };
    expect(sideEffectsJson.data.length).toBe(1);
  });

  it("atomically provisions tenant + owner user via POST /api/tenants/provision without orphan tenants", async () => {
    const provRes = await api("/api/tenants/provision", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tenant: { name: "Acme Studio", slug: "acme-studio" },
        owner: {
          email: "owner@acme.test",
          password: "ownerpassword123",
          first_name: "Ada",
          last_name: "Lovelace",
        },
      }),
    });
    expect(provRes.status).toBe(201);
    const provJson = (await provRes.json()) as {
      data: {
        tenant: { id: string; slug: string };
        owner: { id: string; email: string; tenant_id: string };
      };
    };
    expect(provJson.data.tenant.slug).toBe("acme-studio");
    expect(provJson.data.owner.email).toBe("owner@acme.test");
    expect(provJson.data.owner.tenant_id).toBe(provJson.data.tenant.id);

    // Duplicate owner email fails with 409 and does NOT create an orphan tenant
    const dupRes = await api("/api/tenants/provision", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tenant: { name: "Orphan Co", slug: "orphan-co" },
        owner: {
          email: "owner@acme.test",
          password: "anotherpassword123",
        },
      }),
    });
    expect(dupRes.status).toBe(409);

    const tenantsRes = await api("/api/tenants", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const tenantsJson = (await tenantsRes.json()) as { data: Array<{ slug: string }> };
    expect(tenantsJson.data.some((t) => t.slug === "orphan-co")).toBe(false);
  });

  it("supports self-service password change and email verification flows", async () => {
    // Log in as the provisioned tenant owner
    const loginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "owner@acme.test",
        password: "ownerpassword123",
        mode: "json",
      }),
    });
    expect(loginRes.status).toBe(200);
    const ownerToken = ((await loginRes.json()) as { access_token: string }).access_token;

    // Wrong current password rejected
    const badChange = await api("/api/auth/change-password", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        current_password: "wrongpassword",
        new_password: "newownerpassword456",
      }),
    });
    expect(badChange.status).toBe(401);

    // Valid password change succeeds
    const okChange = await api("/api/auth/change-password", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        current_password: "ownerpassword123",
        new_password: "newownerpassword456",
        revoke_other_sessions: true,
      }),
    });
    expect(okChange.status).toBe(200);

    // Login with new password works
    const reloginRes = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "owner@acme.test",
        password: "newownerpassword456",
      }),
    });
    expect(reloginRes.status).toBe(200);

    // Admin requests email verification token for owner@acme.test
    const reqVerify = await api("/api/auth/email-verify/request", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "owner@acme.test" }),
    });
    expect(reqVerify.status).toBe(200);
    const verifyJson = (await reqVerify.json()) as {
      data: { ok: boolean; verification_token: string };
    };
    expect(verifyJson.data.verification_token.length).toBeGreaterThan(20);

    // Confirm email verification
    const confirmVerify = await api("/api/auth/email-verify/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: verifyJson.data.verification_token }),
    });
    expect(confirmVerify.status).toBe(200);
    const confirmedJson = (await confirmVerify.json()) as {
      data: { ok: boolean; email_verified_at: string };
    };
    expect(confirmedJson.data.ok).toBe(true);
    expect(confirmedJson.data.email_verified_at).toBeTruthy();

    // Replay of same token fails with 400 INVALID_TOKEN
    const replayVerify = await api("/api/auth/email-verify/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: verifyJson.data.verification_token }),
    });
    expect(replayVerify.status).toBe(400);
  });

  it("reconciles raw D1 tables via POST /api/schema/sync and emits updated SDK parity", async () => {
    // Create a raw SQL table directly in D1 (bypassing Flatbase API)
    await testEnv.DB.prepare(
      `CREATE TABLE raw_ledger (id TEXT PRIMARY KEY, amount INTEGER NOT NULL, note TEXT)`
    ).run();

    const sync1 = await api("/api/schema/sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(sync1.status).toBe(200);
    const sync1Json = (await sync1.json()) as {
      data: { syncedCollections: number; syncedFields: number };
    };
    expect(sync1Json.data.syncedCollections).toBeGreaterThanOrEqual(1);
    expect(sync1Json.data.syncedFields).toBeGreaterThanOrEqual(3);

    // Every synced _cms_fields row must have a non-null UUID id
    const syncedFieldRows = await testEnv.DB.prepare(
      `SELECT id, field FROM _cms_fields WHERE collection = 'raw_ledger'`
    ).all<{ id: string | null; field: string }>();
    expect((syncedFieldRows.results ?? []).length).toBe(3);
    for (const row of syncedFieldRows.results ?? []) {
      expect(typeof row.id).toBe("string");
      expect(row.id!.length).toBeGreaterThan(10);
    }

    // Second sync is idempotent (0 new rows)
    const sync2 = await api("/api/schema/sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(sync2.status).toBe(200);
    const sync2Json = (await sync2.json()) as {
      data: { syncedCollections: number; syncedFields: number };
    };
    expect(sync2Json.data.syncedCollections).toBe(0);
    expect(sync2Json.data.syncedFields).toBe(0);

    // Generated SDK includes v1.4.0 primitives
    const sdkRes = await api("/api/schema/sdk.ts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(sdkRes.status).toBe(200);
    const sdkCode = await sdkRes.text();
    expect(sdkCode).toContain("binding?: { fetch: typeof fetch }");
    expect(sdkCode).toContain("files:");
    expect(sdkCode).toContain("get(fileId: string)");
    expect(sdkCode).toContain("aggregate(");
    expect(sdkCode).toContain("provision(");
    expect(sdkCode).toContain("changePassword(");
    expect(sdkCode).toContain("requestEmailVerification(");
    expect(sdkCode).toContain("confirmEmailVerification(");
    expect(sdkCode).toContain("increment?: Record<string, number>");
  });
});
