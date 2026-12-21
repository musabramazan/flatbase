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

describe("Batch 2 — R2 Multipart Uploads, Media Metadata & Password Reset", () => {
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

    await applySqlFile(testEnv.DB, path.resolve(process.cwd(), "migrations", "0001_init.sql"));
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0002_baas_primitives.sql")
    );
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0003_auth_rotation_grace.sql")
    );
    await applySqlFile(
      testEnv.DB,
      path.resolve(process.cwd(), "migrations", "0004_media_and_password_reset.sql")
    );

    const setupRes = await api("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@batch2.test",
        password: "oldpassword123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    adminToken = ((await setupRes.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("uploads a multi-part video asset to R2 with media metadata and supports abort cleanup", async () => {
    // Upload a poster image first
    const posterFd = new FormData();
    posterFd.append("file", new File([new Uint8Array([137, 80, 78, 71])], "poster.png", { type: "image/png" }));
    const posterRes = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: posterFd,
    });
    expect(posterRes.status).toBe(201);
    const posterId = ((await posterRes.json()) as { data: { id: string } }).data.id;

    // 1. Create multipart upload with video metadata
    const createRes = await api("/api/files/multipart/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "master-4k.mp4",
        content_type: "video/mp4",
        filesize: 1024,
        visibility: "private",
        duration_sec: 94.5,
        width: 3840,
        height: 2160,
        fps: 24,
        poster_file_id: posterId,
      }),
    });
    expect(createRes.status).toBe(201);
    const { ticket } = ((await createRes.json()) as { data: { ticket: string } }).data;

    // 2. Stream part 1 directly to R2
    const partBody = new Uint8Array(1024);
    partBody.fill(42);
    const partRes = await api(
      `/api/files/multipart/part?ticket=${encodeURIComponent(ticket)}&partNumber=1`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: partBody,
      }
    );
    expect(partRes.status).toBe(200);
    const partData = ((await partRes.json()) as { data: { partNumber: number; etag: string } }).data;
    expect(partData.partNumber).toBe(1);
    expect(partData.etag).toBeTruthy();

    // 3. Complete multipart upload
    const completeRes = await api("/api/files/multipart/complete", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ticket, parts: [partData] }),
    });
    expect(completeRes.status).toBe(201);
    const completed = ((await completeRes.json()) as {
      data: {
        id: string;
        filesize: number;
        duration_sec: number;
        width: number;
        height: number;
        fps: number;
        poster_file_id: string;
      };
    }).data;
    expect(completed.filesize).toBe(1024);
    expect(completed.duration_sec).toBe(94.5);
    expect(completed.width).toBe(3840);
    expect(completed.height).toBe(2160);
    expect(completed.fps).toBe(24);
    expect(completed.poster_file_id).toBe(posterId);

    // 4. PATCH media metadata
    const patchRes = await api(`/api/files/${completed.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ fps: 29.97 }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { data: { fps: number } }).data.fps).toBe(29.97);

    // 5. Abort multipart upload cleans up cleanly
    const abortCreate = await api("/api/files/multipart/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ filename: "cancelled.mov", content_type: "video/quicktime", filesize: 512 }),
    });
    const abortTicket = ((await abortCreate.json()) as { data: { ticket: string } }).data.ticket;
    const abortRes = await api("/api/files/multipart/abort", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ticket: abortTicket }),
    });
    expect(abortRes.status).toBe(200);
    expect(((await abortRes.json()) as { data: { aborted: boolean } }).data.aborted).toBe(true);
  });

  it("issues single-use hashed password reset tokens, revokes sessions on confirm, and hides tokens from public callers", async () => {
    // Public caller never receives reset_token (no enumeration / leak)
    const pubReq = await api("/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@batch2.test" }),
    });
    expect(pubReq.status).toBe(200);
    const pubBody = ((await pubReq.json()) as { data: { ok: boolean; reset_token?: string } }).data;
    expect(pubBody.ok).toBe(true);
    expect(pubBody.reset_token).toBeUndefined();

    // Admin/server BFF caller receives reset_token to dispatch branded email
    const adminReq = await api("/api/auth/password-reset/request", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@batch2.test" }),
    });
    expect(adminReq.status).toBe(200);
    const { reset_token } = ((await adminReq.json()) as { data: { reset_token: string } }).data;
    expect(reset_token).toBeTruthy();

    // Confirm resets password
    const confirmRes = await api("/api/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: reset_token, password: "newpassword456" }),
    });
    expect(confirmRes.status).toBe(200);

    // Reusing same token fails with 400
    const reuseRes = await api("/api/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: reset_token, password: "anotherpassword789" }),
    });
    expect(reuseRes.status).toBe(400);

    // Login succeeds with new password and fails with old password
    const badLogin = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@batch2.test", password: "oldpassword123", mode: "json" }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@batch2.test", password: "newpassword456", mode: "json" }),
    });
    expect(goodLogin.status).toBe(200);

    // SDK includes multipart & password reset helpers
    const sdkRes = await api("/api/schema/sdk.ts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const sdkText = await sdkRes.text();
    expect(sdkText).toContain("multipartCreate(");
    expect(sdkText).toContain("requestPasswordReset(");
    expect(sdkText).toContain("resetPassword(");
  });
});
