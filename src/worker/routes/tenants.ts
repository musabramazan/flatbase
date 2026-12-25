import { Hono } from "hono";
import { z } from "zod";
import type { CmsTenant } from "@shared/types";
import { logActivity } from "../lib/activity";
import { hashPassword } from "../lib/crypto";
import { HttpError, mapSqliteError } from "../lib/db";
import { getSchema, quoteIdent } from "../lib/schema";
import { collectionHasTenantColumn } from "../lib/tenants";
import { requireAdmin, type AppVariables } from "../middleware/auth";

export const tenantRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface RawTenantRow {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended";
  quotas: string;
  metadata: string;
  user_count?: number;
  created_at: string;
  updated_at: string;
}

const slugRegex = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const createTenantSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(slugRegex, "Slug must be lowercase alphanumeric with optional hyphens."),
  status: z.enum(["active", "suspended"]).default("active"),
  quotas: z.record(z.string(), z.unknown()).default({}),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const updateTenantSchema = createTenantSchema.partial();

const provisionTenantSchema = z.object({
  tenant: createTenantSchema,
  owner: z.object({
    email: z.string().trim().email().max(255),
    password: z.string().min(8).max(128),
    first_name: z.string().trim().max(100).nullable().optional(),
    last_name: z.string().trim().max(100).nullable().optional(),
    role_id: z.string().trim().min(1).optional(),
    status: z.enum(["active", "suspended", "invited"]).default("active"),
  }),
});

function safeJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function serializeTenant(row: RawTenantRow): CmsTenant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    quotas: safeJson(row.quotas),
    metadata: safeJson(row.metadata),
    user_count: row.user_count !== undefined ? Number(row.user_count) : undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

tenantRoutes.use("*", requireAdmin);

tenantRoutes.get("/", async (c) => {
  if (c.get("user")?.scoped_tenant) {
    throw new HttpError(403, "FORBIDDEN", "Tenant-scoped keys cannot list all tenants.");
  }
  const rows = await c.env.DB.prepare(
    `SELECT t.*, (SELECT COUNT(*) FROM _cms_users u WHERE u.tenant_id = t.id) AS user_count
     FROM _cms_tenants t
     ORDER BY t.created_at DESC`
  ).all<RawTenantRow>();

  return c.json({ data: (rows.results ?? []).map(serializeTenant) });
});

tenantRoutes.get("/:id/usage", async (c) => {
  const idOrSlug = c.req.param("id");
  const tenant = await c.env.DB.prepare(
    `SELECT id, slug, name FROM _cms_tenants WHERE id = ? OR slug = ?`
  )
    .bind(idOrSlug, idOrSlug)
    .first<{ id: string; slug: string; name: string }>();

  if (!tenant) {
    throw new HttpError(404, "TENANT_NOT_FOUND", `Tenant "${idOrSlug}" not found.`);
  }
  const caller = c.get("user");
  if (caller?.scoped_tenant && caller.tenant_id !== tenant.id) {
    throw new HttpError(403, "FORBIDDEN", "Scoped tenant keys can only read their own tenant usage.");
  }

  const [fileStats, schema] = await Promise.all([
    c.env.DB.prepare(
      `SELECT COUNT(*) AS file_count, COALESCE(SUM(filesize), 0) AS storage_bytes
       FROM _cms_files
       WHERE tenant_id = ?`
    )
      .bind(tenant.id)
      .first<{ file_count: number; storage_bytes: number }>(),
    getSchema(c.env.DB),
  ]);

  const tenantCollections = Object.values(schema.collections).filter(
    (col) => !col.isSystem && col.type === "table" && collectionHasTenantColumn(col)
  );

  const collections: Record<string, number> = {};
  let totalRows = 0;

  if (tenantCollections.length > 0) {
    const countResults = await c.env.DB.batch<{ count: number }>(
      tenantCollections.map((col) =>
        c.env.DB.prepare(
          `SELECT COUNT(*) AS count FROM ${quoteIdent(col.collection)} WHERE "tenant_id" = ?`
        ).bind(tenant.id)
      )
    );
    for (let i = 0; i < tenantCollections.length; i++) {
      const count = Number(countResults[i]?.results?.[0]?.count ?? 0);
      collections[tenantCollections[i]!.collection] = count;
      totalRows += count;
    }
  }

  return c.json({
    data: {
      tenant_id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      storage_bytes: Number(fileStats?.storage_bytes ?? 0),
      file_count: Number(fileStats?.file_count ?? 0),
      total_rows: totalRows,
      collections,
    },
  });
});

/**
 * POST /api/tenants/provision — Atomically create a tenant and its initial owner user
 * in a single D1 DB.batch() transaction so no orphan tenants are left behind on failure.
 */
tenantRoutes.post("/provision", async (c) => {
  if (c.get("user")?.scoped_tenant) {
    throw new HttpError(403, "FORBIDDEN", "Tenant-scoped keys cannot provision new tenants.");
  }
  const body = await c.req.json().catch(() => null);
  const parsed = provisionTenantSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid tenant provisioning payload."
    );
  }

  const { tenant: tenantInput, owner: ownerInput } = parsed.data;
  const email = ownerInput.email.toLowerCase();

  // Resolve target role (default to first non-admin role, or fall back to caller-supplied role_id)
  let roleId = ownerInput.role_id ?? null;
  if (roleId) {
    const roleRow = await c.env.DB.prepare(`SELECT id FROM _cms_roles WHERE id = ?`)
      .bind(roleId)
      .first<{ id: string }>();
    if (!roleRow) {
      throw new HttpError(400, "INVALID_ROLE", `Role "${roleId}" does not exist.`);
    }
  } else {
    const defaultRole = await c.env.DB.prepare(
      `SELECT id FROM _cms_roles ORDER BY admin_access ASC, created_at ASC LIMIT 1`
    ).first<{ id: string }>();
    if (!defaultRole) {
      throw new HttpError(400, "INVALID_ROLE", "No roles exist to assign to the tenant owner.");
    }
    roleId = defaultRole.id;
  }

  // Pre-flight uniqueness checks for clean 409 errors before hashing
  const [dupTenant, dupUser] = await Promise.all([
    c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE slug = ?`)
      .bind(tenantInput.slug)
      .first<{ id: string }>(),
    c.env.DB.prepare(`SELECT id FROM _cms_users WHERE lower(email) = ?`)
      .bind(email)
      .first<{ id: string }>(),
  ]);
  if (dupTenant) {
    throw new HttpError(409, "TENANT_EXISTS", `Tenant slug "${tenantInput.slug}" already exists.`);
  }
  if (dupUser) {
    throw new HttpError(409, "USER_EXISTS", `User with email "${email}" already exists.`);
  }

  const tenantId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const passwordHash = await hashPassword(ownerInput.password);

  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO _cms_tenants (id, slug, name, status, quotas, metadata)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(
        tenantId,
        tenantInput.slug,
        tenantInput.name,
        tenantInput.status,
        JSON.stringify(tenantInput.quotas),
        JSON.stringify(tenantInput.metadata)
      ),
      c.env.DB.prepare(
        `INSERT INTO _cms_users (id, email, password_hash, first_name, last_name, role_id, status, tenant_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        ownerId,
        email,
        passwordHash,
        ownerInput.first_name ?? null,
        ownerInput.last_name ?? null,
        roleId,
        ownerInput.status,
        tenantId
      ),
    ]);
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const [createdTenant, createdOwner] = await Promise.all([
    c.env.DB.prepare(`SELECT * FROM _cms_tenants WHERE id = ?`)
      .bind(tenantId)
      .first<RawTenantRow>(),
    c.env.DB.prepare(
      `SELECT id, email, first_name, last_name, role_id, status, tenant_id, created_at, updated_at
       FROM _cms_users WHERE id = ?`
    )
      .bind(ownerId)
      .first<Record<string, unknown>>(),
  ]);

  await logActivity(c.env.DB, {
    action: "create",
    collection: "_cms_tenants",
    item: tenantId,
    user: c.get("user"),
    comment: `Provisioned tenant "${tenantInput.slug}" with owner "${email}"`,
    payload: { slug: tenantInput.slug, owner_id: ownerId, owner_email: email },
  });

  return c.json(
    {
      data: {
        tenant: createdTenant ? serializeTenant(createdTenant) : null,
        owner: createdOwner ?? null,
      },
    },
    201
  );
});

tenantRoutes.post("/", async (c) => {
  if (c.get("user")?.scoped_tenant) {
    throw new HttpError(403, "FORBIDDEN", "Tenant-scoped keys cannot create tenants.");
  }
  const body = await c.req.json().catch(() => null);
  const parsed = createTenantSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid tenant payload.");
  }

  const existing = await c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE slug = ?`)
    .bind(parsed.data.slug)
    .first<{ id: string }>();
  if (existing) {
    throw new HttpError(409, "TENANT_EXISTS", `Tenant slug "${parsed.data.slug}" already exists.`);
  }

  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO _cms_tenants (id, slug, name, status, quotas, metadata)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      parsed.data.slug,
      parsed.data.name,
      parsed.data.status,
      JSON.stringify(parsed.data.quotas),
      JSON.stringify(parsed.data.metadata)
    )
    .run();

  const created = await c.env.DB.prepare(`SELECT * FROM _cms_tenants WHERE id = ?`)
    .bind(id)
    .first<RawTenantRow>();

  await logActivity(c.env.DB, {
    action: "create",
    collection: "_cms_tenants",
    item: id,
    user: c.get("user"),
    payload: { slug: parsed.data.slug, name: parsed.data.name },
  });

  return c.json({ data: created ? serializeTenant(created) : null }, 201);
});

tenantRoutes.patch("/:id", async (c) => {
  if (c.get("user")?.scoped_tenant) {
    throw new HttpError(403, "FORBIDDEN", "Tenant-scoped keys cannot modify tenants.");
  }
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM _cms_tenants WHERE id = ?`)
    .bind(id)
    .first<RawTenantRow>();
  if (!existing) {
    throw new HttpError(404, "TENANT_NOT_FOUND", "Tenant not found.");
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateTenantSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid tenant update.");
  }

  const nextSlug = parsed.data.slug ?? existing.slug;
  if (nextSlug !== existing.slug) {
    const dup = await c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE slug = ? AND id != ?`)
      .bind(nextSlug, id)
      .first<{ id: string }>();
    if (dup) {
      throw new HttpError(409, "TENANT_EXISTS", `Tenant slug "${nextSlug}" already exists.`);
    }
  }

  await c.env.DB.prepare(
    `UPDATE _cms_tenants
     SET slug = ?, name = ?, status = ?, quotas = ?, metadata = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`
  )
    .bind(
      nextSlug,
      parsed.data.name ?? existing.name,
      parsed.data.status ?? existing.status,
      parsed.data.quotas ? JSON.stringify(parsed.data.quotas) : existing.quotas,
      parsed.data.metadata ? JSON.stringify(parsed.data.metadata) : existing.metadata,
      id
    )
    .run();

  const updated = await c.env.DB.prepare(`SELECT * FROM _cms_tenants WHERE id = ?`)
    .bind(id)
    .first<RawTenantRow>();

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_tenants",
    item: id,
    user: c.get("user"),
    payload: parsed.data,
  });

  return c.json({ data: updated ? serializeTenant(updated) : null });
});

tenantRoutes.delete("/:id", async (c) => {
  if (c.get("user")?.scoped_tenant) {
    throw new HttpError(403, "FORBIDDEN", "Tenant-scoped keys cannot delete tenants.");
  }
  const id = c.req.param("id");
  const res = await c.env.DB.prepare(`DELETE FROM _cms_tenants WHERE id = ?`).bind(id).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "TENANT_NOT_FOUND", "Tenant not found.");
  }

  await logActivity(c.env.DB, {
    action: "delete",
    collection: "_cms_tenants",
    item: id,
    user: c.get("user"),
  });

  return c.body(null, 204);
});
