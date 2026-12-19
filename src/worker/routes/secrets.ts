import { Hono } from "hono";
import { z } from "zod";
import type { CmsEnvSecret } from "@shared/types";
import { encryptSecretValue } from "../lib/crypto";
import { HttpError } from "../lib/db";
import { hasMultitenancy } from "../lib/tenants";
import { requireAdmin, requireAuth, type AppVariables } from "../middleware/auth";

export const secretRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const upsertSecretSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(SECRET_NAME_RE, "Secret name must start with a letter or underscore and use only letters, digits, and underscores."),
  value: z.string().min(1, "Secret value is required.").max(8192),
  tenant_id: z.string().trim().min(1).max(120).nullable().optional(),
});

secretRoutes.use("*", requireAuth, requireAdmin);

secretRoutes.get("/", async (c) => {
  const tenantFilter = c.req.query("tenant_id");
  let rows;
  if (tenantFilter === "__global__") {
    rows = await c.env.DB.prepare(
      `SELECT id, tenant_id, name, created_by, created_at, updated_at
       FROM _cms_env_secrets
       WHERE tenant_id IS NULL
       ORDER BY name ASC`
    ).all<CmsEnvSecret>();
  } else if (tenantFilter) {
    rows = await c.env.DB.prepare(
      `SELECT id, tenant_id, name, created_by, created_at, updated_at
       FROM _cms_env_secrets
       WHERE tenant_id = ?
       ORDER BY name ASC`
    )
      .bind(tenantFilter)
      .all<CmsEnvSecret>();
  } else {
    rows = await c.env.DB.prepare(
      `SELECT id, tenant_id, name, created_by, created_at, updated_at
       FROM _cms_env_secrets
       ORDER BY tenant_id IS NOT NULL, tenant_id ASC, name ASC`
    ).all<CmsEnvSecret>();
  }

  return c.json({ data: rows.results ?? [] });
});

secretRoutes.post("/", async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = upsertSecretSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid secret payload."
    );
  }

  const tenantId = parsed.data.tenant_id ?? null;
  if (tenantId && (await hasMultitenancy(c.env.DB))) {
    const exists = await c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE id = ?`)
      .bind(tenantId)
      .first<{ id: string }>();
    if (!exists) {
      throw new HttpError(404, "TENANT_NOT_FOUND", `Tenant "${tenantId}" not found.`);
    }
  }

  const { ciphertext, iv } = await encryptSecretValue(c.env, parsed.data.value);

  const existing = tenantId
    ? await c.env.DB.prepare(
        `SELECT id FROM _cms_env_secrets WHERE tenant_id = ? AND name = ?`
      )
        .bind(tenantId, parsed.data.name)
        .first<{ id: string }>()
    : await c.env.DB.prepare(
        `SELECT id FROM _cms_env_secrets WHERE tenant_id IS NULL AND name = ?`
      )
        .bind(parsed.data.name)
        .first<{ id: string }>();

  const id = existing?.id ?? crypto.randomUUID();

  if (existing) {
    await c.env.DB.prepare(
      `UPDATE _cms_env_secrets
       SET ciphertext = ?, iv = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    )
      .bind(ciphertext, iv, id)
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO _cms_env_secrets (id, tenant_id, name, ciphertext, iv, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(id, tenantId, parsed.data.name, ciphertext, iv, user.id)
      .run();
  }

  const saved = await c.env.DB.prepare(
    `SELECT id, tenant_id, name, created_by, created_at, updated_at
     FROM _cms_env_secrets
     WHERE id = ?`
  )
    .bind(id)
    .first<CmsEnvSecret>();

  return c.json({ data: saved }, existing ? 200 : 201);
});

secretRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT id FROM _cms_env_secrets WHERE id = ?`)
    .bind(id)
    .first<{ id: string }>();
  if (!existing) {
    throw new HttpError(404, "NOT_FOUND", "Secret not found.");
  }

  await c.env.DB.prepare(`DELETE FROM _cms_env_secrets WHERE id = ?`).bind(id).run();
  return c.body(null, 204);
});
