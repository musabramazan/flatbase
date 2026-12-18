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

describe("Phase 4: Cloudflare R2 Files & Activity Audit Log", () => {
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

    // Sign in so a 'login' activity event is recorded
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

    // Create a non-admin role + user to test RBAC boundaries on /api/activity
    const roleRes = await api("/api/roles", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Viewer",
        admin_access: false,
      }),
    });
    expect(roleRes.status).toBe(201);
    const viewerRole = ((await roleRes.json()) as { data: { id: string } }).data;

    const userRes = await api("/api/users", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "viewer@yunus.dev",
        password: "viewer-password-123",
        role_id: viewerRole.id,
      }),
    });
    expect(userRes.status).toBe(201);

    const viewerLogin = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "viewer@yunus.dev",
        password: "viewer-password-123",
      }),
    });
    expect(viewerLogin.status).toBe(200);
    memberToken = ((await viewerLogin.json()) as { access_token: string }).access_token;
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it("infers file-image interface for image URL columns and manages folders, R2 uploads, asset streaming, and deletion", async () => {
    const schemaRes = await api("/api/collections/authors", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(schemaRes.status).toBe(200);
    const authorsCol = ((await schemaRes.json()) as {
      data: { fields: Array<{ name: string; interface: string }> };
    }).data;
    const avatarField = authorsCol.fields.find((f) => f.name === "avatar_url");
    expect(avatarField?.interface).toBe("file-image");

    // Folder lifecycle
    const folderCreate = await api("/api/folders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Covers" }),
    });
    expect(folderCreate.status).toBe(201);
    const folder = ((await folderCreate.json()) as { data: { id: string; name: string } }).data;

    const folderList = await api("/api/folders", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(folderList.status).toBe(200);
    expect(((await folderList.json()) as { data: unknown[] }).data.length).toBe(1);

    // Multipart upload to R2
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1]);
    const formData = new FormData();
    formData.append("file", new File([pngBytes], "hero-banner.png", { type: "image/png" }));
    formData.append("folder", folder.id);
    formData.append("title", "Hero Banner");
    formData.append("tags", "hero,homepage");

    const uploadRes = await api("/api/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = ((await uploadRes.json()) as {
      data: {
        id: string;
        title: string;
        type: string;
        filesize: number;
        folder: string | null;
        tags: string[];
        url: string;
      };
    }).data;
    expect(uploaded.type).toBe("image/png");
    expect(uploaded.filesize).toBe(pngBytes.byteLength);
    expect(uploaded.folder).toBe(folder.id);
    expect(uploaded.tags).toEqual(["hero", "homepage"]);
    expect(uploaded.url).toBe(`/api/assets/${uploaded.id}`);

    // List & filter files
    const listFiltered = await api(`/api/files?type=image&folder=${folder.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listFiltered.status).toBe(200);
    const listPayload = (await listFiltered.json()) as {
      data: Array<{ id: string }>;
      meta: { total_count: number };
    };
    expect(listPayload.meta.total_count).toBe(1);
    expect(listPayload.data[0]?.id).toBe(uploaded.id);

    // Patch file metadata
    const patchRes = await api(`/api/files/${uploaded.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Updated Hero Banner",
        description: "Landing page hero art",
        tags: ["hero", "v2"],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as {
      data: { title: string; description: string; tags: string[] };
    }).data;
    expect(patched.title).toBe("Updated Hero Banner");
    expect(patched.description).toBe("Landing page hero art");
    expect(patched.tags).toEqual(["hero", "v2"]);

    // Public asset streaming + security headers + ETag 304 + attachment download
    const assetRes = await api(`/api/assets/${uploaded.id}`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("Content-Type")).toBe("image/png");
    expect(assetRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(assetRes.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
    expect(assetRes.headers.get("Content-Disposition")).toContain("inline");
    const etag = assetRes.headers.get("ETag");
    expect(etag).toBeTruthy();
    const streamedBytes = new Uint8Array(await assetRes.arrayBuffer());
    expect(Array.from(streamedBytes)).toEqual(Array.from(pngBytes));

    const notModifiedRes = await api(`/api/assets/${uploaded.id}`, {
      headers: { "If-None-Match": etag! },
    });
    expect(notModifiedRes.status).toBe(304);

    const downloadRes = await api(`/api/assets/${uploaded.id}?download=1`);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("Content-Disposition")).toContain("attachment");

    // Delete file and verify R2 + DB removal
    const deleteFileRes = await api(`/api/files/${uploaded.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(deleteFileRes.status).toBe(200);

    const goneAssetRes = await api(`/api/assets/${uploaded.id}`);
    expect(goneAssetRes.status).toBe(404);

    // Delete folder
    const folderDelete = await api(`/api/folders/${folder.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(folderDelete.status).toBe(200);
  });

  it("enforces admin-only activity audit log and records login, CRUD, upload, and DDL actions", async () => {
    // Unauthenticated -> 401
    const unauthRes = await api("/api/activity");
    expect(unauthRes.status).toBe(401);

    // Non-admin -> 403
    const forbiddenRes = await api("/api/activity", {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(forbiddenRes.status).toBe(403);

    // Perform item create -> update -> delete on tags
    const createTag = await api("/api/items/tags", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "R2 Media",
        slug: "r2-media",
        color: "#d9580e",
      }),
    });
    expect(createTag.status).toBe(201);
    const createdTag = ((await createTag.json()) as { data: { id: number } }).data;

    const patchTag = await api(`/api/items/tags/${createdTag.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "R2 Storage" }),
    });
    expect(patchTag.status).toBe(200);

    const deleteTag = await api(`/api/items/tags/${createdTag.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(deleteTag.status).toBe(204);

    // Perform DDL action
    const ddlCreate = await api("/api/collections", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        collection: "galleries",
        primaryKeyType: "autoincrement",
      }),
    });
    expect(ddlCreate.status).toBe(201);

    // Inspect full activity log
    const allRes = await api("/api/activity?limit=50", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      data: Array<{ action: string; collection: string; item: string | null }>;
      meta: { total_count: number };
    };
    const actions = new Set(allBody.data.map((e) => e.action));
    expect(actions.has("login")).toBe(true);
    expect(actions.has("upload")).toBe(true);
    expect(actions.has("create")).toBe(true);
    expect(actions.has("update")).toBe(true);
    expect(actions.has("delete")).toBe(true);
    expect(actions.has("ddl")).toBe(true);

    // Filter by action & collection
    const filteredRes = await api("/api/activity?action=ddl&collection=galleries", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as {
      data: Array<{ action: string; collection: string }>;
    };
    expect(filteredBody.data.length).toBeGreaterThanOrEqual(1);
    expect(filteredBody.data.every((e) => e.action === "ddl" && e.collection === "galleries")).toBe(
      true
    );
  });
});
