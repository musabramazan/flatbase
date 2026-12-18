import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { parseMarkdownBlocks } from "../src/studio/lib/markdown";
import { resolveJwtSecret } from "../src/worker/lib/crypto";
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

describe("Phase 7.2 & 7.3: Markdown Sanitization, Bookmarks, Scoped API Keys & Invites", () => {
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
        email: "admin@yunus.test",
        password: "password123",
        first_name: "Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as { access_token: string };
    adminToken = setupBody.access_token;
  });

  afterAll(async () => {
    await proxy.dispose();
  });

  it("parses Markdown into safe AST tokens and blocks javascript:/data: URLs", () => {
    const blocks = parseMarkdownBlocks(
      [
        "# Hello **World**",
        "[bad](javascript:alert(1)) and [good](https://example.com)",
        "![evil](data:text/html,<script>alert(1)</script>) ![ok](/api/assets/123)",
      ].join("\n\n")
    );

    expect(blocks[0]?.type).toBe("heading");
    const linkParagraph = blocks[1];
    expect(linkParagraph?.type).toBe("paragraph");
    if (linkParagraph?.type === "paragraph") {
      // javascript: link downgraded to plain text, https link preserved
      expect(linkParagraph.tokens.some((t) => t.type === "link" && t.href.startsWith("javascript:"))).toBe(false);
      expect(linkParagraph.tokens.some((t) => t.type === "link" && t.href === "https://example.com")).toBe(true);
    }

    const imgParagraph = blocks[2];
    expect(imgParagraph?.type).toBe("paragraph");
    if (imgParagraph?.type === "paragraph") {
      // data: image blocked, /api/assets/ image preserved
      expect(imgParagraph.tokens.some((t) => t.type === "image" && t.src.startsWith("data:"))).toBe(false);
      expect(imgParagraph.tokens.some((t) => t.type === "image" && t.src === "/api/assets/123")).toBe(true);
    }
  });

  it("creates, lists, and deletes saved filter bookmarks with ownership checks", async () => {
    const createRes = await api("/api/bookmarks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        collection: "posts",
        name: "Published Posts",
        is_shared: true,
        query: { status: "published", sortField: "created_at", sortDir: "desc" },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; name: string; is_shared: boolean; query: { status: string } };
    };
    expect(created.data.name).toBe("Published Posts");
    expect(created.data.is_shared).toBe(true);
    expect(created.data.query.status).toBe("published");

    const listRes = await api("/api/bookmarks?collection=posts", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: Array<{ id: string }> };
    expect(listBody.data.some((b) => b.id === created.data.id)).toBe(true);

    const delRes = await api(`/api/bookmarks/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(204);
  });

  it("enforces read-only scope and revocation on scoped API keys", async () => {
    const createRes = await api("/api/keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Read-Only CI Key",
        scopes: ["read"],
        expires_in_days: 30,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; token: string; scopes: string[]; status: string };
    };
    expect(created.data.token.startsWith("yun_k_")).toBe(true);
    expect(created.data.scopes).toEqual(["read"]);
    expect(created.data.status).toBe("active");

    const readRes = await api("/api/items/posts", {
      headers: { Authorization: `Bearer ${created.data.token}` },
    });
    expect(readRes.status).toBe(200);

    const writeRes = await api("/api/items/posts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${created.data.token}`,
      },
      body: JSON.stringify({ title: "Blocked", slug: "blocked", body: "x", status: "draft" }),
    });
    expect(writeRes.status).toBe(403);

    const revokeRes = await api(`/api/keys/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(revokeRes.status).toBe(204);

    const afterRevoke = await api("/api/items/posts", {
      headers: { Authorization: `Bearer ${created.data.token}` },
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("creates, verifies, and accepts single-use user invites", async () => {
    const createRes = await api("/api/invites", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: "new.editor@yunus.test",
        role_id: "admin",
        expires_in_days: 7,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; invite_token: string; invite_url: string };
    };
    expect(created.data.invite_token.startsWith("yun_inv_")).toBe(true);
    expect(created.data.invite_url).toContain("/invite?token=");

    const verifyRes = await api(
      `/api/invites/verify?token=${encodeURIComponent(created.data.invite_token)}`
    );
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as { data: { email: string; role_name: string } };
    expect(verified.data.email).toBe("new.editor@yunus.test");

    const acceptRes = await api("/api/invites/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: created.data.invite_token,
        password: "strongpassword123",
        first_name: "New",
        last_name: "Editor",
      }),
    });
    expect(acceptRes.status).toBe(201);
    const accepted = (await acceptRes.json()) as {
      data: { access_token: string; user: { email: string } };
    };
    expect(accepted.data.user.email).toBe("new.editor@yunus.test");
    expect(accepted.data.access_token.split(".").length).toBe(3);

    const reuseRes = await api("/api/invites/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: created.data.invite_token,
        password: "anotherpassword123",
      }),
    });
    expect(reuseRes.status).toBe(400);
  });

  it("auto-bootstraps and persists JWT_SECRET in D1 when env.JWT_SECRET is unset", async () => {
    const envWithoutSecret = { ...testEnv, JWT_SECRET: "" } as Env;
    const first = await resolveJwtSecret(envWithoutSecret);
    const second = await resolveJwtSecret(envWithoutSecret);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(second).toBe(first);

    // Explicit env.JWT_SECRET still takes precedence
    const explicit = await resolveJwtSecret(testEnv);
    expect(explicit).toBe(testEnv.JWT_SECRET);
  });
});
