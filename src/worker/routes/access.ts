import { Hono } from "hono";
import { z } from "zod";
import type { CmsPermission, CmsPolicy, CmsRole, CmsUserRecord, CrudAction } from "@shared/types";
import { hashPassword } from "../lib/crypto";
import { HttpError, mapSqliteError } from "../lib/db";
import { hasMultitenancy } from "../lib/tenants";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const accessRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

for (const prefix of [
  "/roles",
  "/roles/*",
  "/policies",
  "/policies/*",
  "/permissions",
  "/permissions/*",
  "/users",
  "/users/*",
]) {
  accessRoutes.use(prefix, requireAuth, requireAdmin);
}

const createRoleSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9_-]+$/i).optional(),
  name: z.string().trim().min(1).max(100),
  icon: z.string().trim().max(50).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  admin_access: z.boolean().optional(),
  policy_ids: z.array(z.string().trim().min(1)).optional(),
});

const updateRoleSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  icon: z.string().trim().max(50).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  admin_access: z.boolean().optional(),
  policy_ids: z.array(z.string().trim().min(1)).optional(),
});

const createPolicySchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9_-]+$/i).optional(),
  name: z.string().trim().min(1).max(100),
  admin_access: z.boolean().optional(),
  app_access: z.boolean().optional(),
  description: z.string().trim().max(500).nullable().optional(),
});

const updatePolicySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  admin_access: z.boolean().optional(),
  app_access: z.boolean().optional(),
  description: z.string().trim().max(500).nullable().optional(),
});

const upsertPermissionSchema = z.object({
  policy_id: z.string().trim().min(1),
  collection: z.string().trim().min(1),
  action: z.enum(["create", "read", "update", "delete"]),
  enabled: z.boolean(),
  fields: z.array(z.string()).nullable().optional(),
  permissions: z.record(z.string(), z.unknown()).nullable().optional(),
  validation: z.record(z.string(), z.unknown()).nullable().optional(),
  presets: z.record(z.string(), z.unknown()).nullable().optional(),
});

const createUserSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  first_name: z.string().trim().max(100).nullable().optional(),
  last_name: z.string().trim().max(100).nullable().optional(),
  role_id: z.string().trim().min(1),
  status: z.enum(["active", "suspended", "invited"]).optional(),
  tenant_id: z.string().trim().min(1).nullable().optional(),
});

const updateUserSchema = z.object({
  email: z.string().trim().email().max(255).optional(),
  password: z.string().min(8).max(128).optional(),
  first_name: z.string().trim().max(100).nullable().optional(),
  last_name: z.string().trim().max(100).nullable().optional(),
  role_id: z.string().trim().min(1).optional(),
  status: z.enum(["active", "suspended", "invited"]).optional(),
  tenant_id: z.string().trim().min(1).nullable().optional(),
});

function slugifyId(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || crypto.randomUUID()
  );
}

function parseJsonOrNull<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// ---------- ROLES ----------

accessRoutes.get("/roles", async (c) => {
  const [rolesRes, rpRes, userCountsRes] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM _cms_roles ORDER BY admin_access DESC, name ASC").all<{
      id: string;
      name: string;
      icon: string | null;
      description: string | null;
      admin_access: number;
      created_at: string;
    }>(),
    c.env.DB.prepare("SELECT role_id, policy_id FROM _cms_role_policies ORDER BY sort ASC").all<{
      role_id: string;
      policy_id: string;
    }>(),
    c.env.DB.prepare("SELECT role_id, COUNT(*) AS count FROM _cms_users GROUP BY role_id").all<{
      role_id: string;
      count: number;
    }>(),
  ]);

  const policiesByRole = new Map<string, string[]>();
  for (const row of rpRes.results ?? []) {
    const arr = policiesByRole.get(row.role_id) ?? [];
    arr.push(row.policy_id);
    policiesByRole.set(row.role_id, arr);
  }

  const userCounts = new Map((userCountsRes.results ?? []).map((r) => [r.role_id, r.count]));

  const data: CmsRole[] = (rolesRes.results ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    icon: r.icon,
    description: r.description,
    admin_access: r.admin_access === 1,
    policy_ids: policiesByRole.get(r.id) ?? [],
    user_count: userCounts.get(r.id) ?? 0,
    created_at: r.created_at,
  }));

  return c.json({ data });
});

accessRoutes.post("/roles", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createRoleSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "Invalid role.");
  }

  const id = parsed.data.id ?? slugifyId(parsed.data.name);
  const adminAccess = parsed.data.admin_access ? 1 : 0;

  try {
    await c.env.DB.prepare(
      `INSERT INTO _cms_roles (id, name, icon, description, admin_access)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, parsed.data.name, parsed.data.icon ?? null, parsed.data.description ?? null, adminAccess)
      .run();

    if (parsed.data.policy_ids && parsed.data.policy_ids.length > 0) {
      const stmts = parsed.data.policy_ids.map((policyId, idx) =>
        c.env.DB.prepare(
          `INSERT INTO _cms_role_policies (id, role_id, policy_id, sort) VALUES (?, ?, ?, ?)`
        ).bind(crypto.randomUUID(), id, policyId, idx)
      );
      await c.env.DB.batch(stmts);
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const role: CmsRole = {
    id,
    name: parsed.data.name,
    icon: parsed.data.icon ?? null,
    description: parsed.data.description ?? null,
    admin_access: adminAccess === 1,
    policy_ids: parsed.data.policy_ids ?? [],
    user_count: 0,
    created_at: new Date().toISOString(),
  };

  return c.json({ data: role }, 201);
});

accessRoutes.patch("/roles/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = updateRoleSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "Invalid role update.");
  }

  const existing = await c.env.DB.prepare("SELECT * FROM _cms_roles WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      name: string;
      icon: string | null;
      description: string | null;
      admin_access: number;
      created_at: string;
    }>();

  if (!existing) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Role "${id}" not found.`);
  }

  if (id === "public" && parsed.data.admin_access === true) {
    throw new HttpError(400, "FORBIDDEN", 'Built-in "public" role cannot be granted admin access.');
  }

  if (id === "public" && parsed.data.policy_ids && parsed.data.policy_ids.length > 0) {
    const placeholders = parsed.data.policy_ids.map(() => "?").join(", ");
    const adminPolicyRows = await c.env.DB.prepare(
      `SELECT id FROM _cms_policies WHERE id IN (${placeholders}) AND (id = 'admin_policy' OR admin_access = 1)`
    )
      .bind(...parsed.data.policy_ids)
      .all<{ id: string }>();
    if ((adminPolicyRows.results ?? []).length > 0) {
      throw new HttpError(
        400,
        "FORBIDDEN",
        'Admin policies cannot be attached to the built-in "public" role.'
      );
    }
  }

  const nextName = parsed.data.name ?? existing.name;
  const nextIcon = parsed.data.icon !== undefined ? parsed.data.icon : existing.icon;
  const nextDesc = parsed.data.description !== undefined ? parsed.data.description : existing.description;
  const nextAdmin =
    id === "admin"
      ? 1
      : id === "public"
        ? 0
        : parsed.data.admin_access !== undefined
          ? parsed.data.admin_access
            ? 1
            : 0
          : existing.admin_access;

  try {
    await c.env.DB.prepare(
      `UPDATE _cms_roles SET name = ?, icon = ?, description = ?, admin_access = ? WHERE id = ?`
    )
      .bind(nextName, nextIcon, nextDesc, nextAdmin, id)
      .run();

    if (parsed.data.policy_ids !== undefined) {
      const stmts = [
        c.env.DB.prepare("DELETE FROM _cms_role_policies WHERE role_id = ?").bind(id),
        ...parsed.data.policy_ids.map((policyId, idx) =>
          c.env.DB.prepare(
            `INSERT INTO _cms_role_policies (id, role_id, policy_id, sort) VALUES (?, ?, ?, ?)`
          ).bind(crypto.randomUUID(), id, policyId, idx)
        ),
      ];
      await c.env.DB.batch(stmts);
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const rpRows = await c.env.DB.prepare(
    "SELECT policy_id FROM _cms_role_policies WHERE role_id = ? ORDER BY sort ASC"
  )
    .bind(id)
    .all<{ policy_id: string }>();

  return c.json({
    data: {
      id,
      name: nextName,
      icon: nextIcon,
      description: nextDesc,
      admin_access: nextAdmin === 1,
      policy_ids: (rpRows.results ?? []).map((r) => r.policy_id),
      created_at: existing.created_at,
    },
  });
});

accessRoutes.delete("/roles/:id", async (c) => {
  const id = c.req.param("id");
  if (id === "admin" || id === "public") {
    throw new HttpError(400, "FORBIDDEN", `Built-in role "${id}" cannot be deleted.`);
  }
  const res = await c.env.DB.prepare("DELETE FROM _cms_roles WHERE id = ?").bind(id).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Role "${id}" not found.`);
  }
  return c.body(null, 204);
});

// ---------- POLICIES ----------

accessRoutes.get("/policies", async (c) => {
  const res = await c.env.DB.prepare(
    "SELECT * FROM _cms_policies ORDER BY admin_access DESC, name ASC"
  ).all<{
    id: string;
    name: string;
    admin_access: number;
    app_access: number;
    description: string | null;
    created_at: string;
  }>();

  const data: CmsPolicy[] = (res.results ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    admin_access: p.admin_access === 1,
    app_access: p.app_access === 1,
    description: p.description,
    created_at: p.created_at,
  }));

  return c.json({ data });
});

accessRoutes.post("/policies", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createPolicySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "Invalid policy.");
  }

  const id = parsed.data.id ?? slugifyId(parsed.data.name);
  const adminAccess = parsed.data.admin_access ? 1 : 0;
  const appAccess = parsed.data.app_access ? 1 : 0;

  try {
    await c.env.DB.prepare(
      `INSERT INTO _cms_policies (id, name, admin_access, app_access, description)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, parsed.data.name, adminAccess, appAccess, parsed.data.description ?? null)
      .run();
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  return c.json(
    {
      data: {
        id,
        name: parsed.data.name,
        admin_access: adminAccess === 1,
        app_access: appAccess === 1,
        description: parsed.data.description ?? null,
        created_at: new Date().toISOString(),
      },
    },
    201
  );
});

accessRoutes.patch("/policies/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = updatePolicySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "Invalid policy.");
  }

  const existing = await c.env.DB.prepare("SELECT * FROM _cms_policies WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      name: string;
      admin_access: number;
      app_access: number;
      description: string | null;
      created_at: string;
    }>();

  if (!existing) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Policy "${id}" not found.`);
  }

  if (id === "public_policy" && parsed.data.admin_access === true) {
    throw new HttpError(
      400,
      "FORBIDDEN",
      'Built-in "public_policy" cannot be granted admin access.'
    );
  }
  if (parsed.data.admin_access === true) {
    const attachedToPublic = await c.env.DB.prepare(
      "SELECT 1 FROM _cms_role_policies WHERE role_id = 'public' AND policy_id = ?"
    )
      .bind(id)
      .first();
    if (attachedToPublic) {
      throw new HttpError(
        400,
        "FORBIDDEN",
        'A policy attached to the "public" role cannot be granted admin access.'
      );
    }
  }

  const nextName = parsed.data.name ?? existing.name;
  const nextAdmin =
    id === "admin_policy"
      ? 1
      : id === "public_policy"
        ? 0
        : parsed.data.admin_access !== undefined
          ? parsed.data.admin_access
            ? 1
            : 0
          : existing.admin_access;
  const nextApp =
    parsed.data.app_access !== undefined
      ? parsed.data.app_access
        ? 1
        : 0
      : existing.app_access;
  const nextDesc =
    parsed.data.description !== undefined ? parsed.data.description : existing.description;

  await c.env.DB.prepare(
    `UPDATE _cms_policies SET name = ?, admin_access = ?, app_access = ?, description = ? WHERE id = ?`
  )
    .bind(nextName, nextAdmin, nextApp, nextDesc, id)
    .run();

  return c.json({
    data: {
      id,
      name: nextName,
      admin_access: nextAdmin === 1,
      app_access: nextApp === 1,
      description: nextDesc,
      created_at: existing.created_at,
    },
  });
});

accessRoutes.delete("/policies/:id", async (c) => {
  const id = c.req.param("id");
  if (id === "admin_policy" || id === "public_policy") {
    throw new HttpError(400, "FORBIDDEN", `Built-in policy "${id}" cannot be deleted.`);
  }
  const res = await c.env.DB.prepare("DELETE FROM _cms_policies WHERE id = ?").bind(id).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Policy "${id}" not found.`);
  }
  return c.body(null, 204);
});

// ---------- PERMISSIONS ----------

accessRoutes.get("/permissions", async (c) => {
  const policyId = c.req.query("policy_id")?.trim();
  const stmt = policyId
    ? c.env.DB.prepare(
        "SELECT * FROM _cms_permissions WHERE policy_id = ? ORDER BY collection ASC, action ASC"
      ).bind(policyId)
    : c.env.DB.prepare("SELECT * FROM _cms_permissions ORDER BY policy_id ASC, collection ASC");

  const res = await stmt.all<{
    id: string;
    policy_id: string;
    collection: string;
    action: CrudAction;
    permissions: string | null;
    validation: string | null;
    presets: string | null;
    fields: string | null;
  }>();

  const data: CmsPermission[] = (res.results ?? []).map((row) => ({
    id: row.id,
    policy_id: row.policy_id,
    collection: row.collection,
    action: row.action,
    permissions: parseJsonOrNull(row.permissions),
    validation: parseJsonOrNull(row.validation),
    presets: parseJsonOrNull(row.presets),
    fields: parseJsonOrNull(row.fields),
  }));

  return c.json({ data });
});

accessRoutes.put("/permissions/upsert", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = upsertPermissionSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid permission payload."
    );
  }

  const { policy_id, collection, action, enabled, fields, permissions, validation, presets } =
    parsed.data;

  if (!enabled) {
    await c.env.DB.prepare(
      "DELETE FROM _cms_permissions WHERE policy_id = ? AND collection = ? AND action = ?"
    )
      .bind(policy_id, collection, action)
      .run();
    return c.json({ data: null });
  }

  const existing = await c.env.DB.prepare(
    "SELECT id FROM _cms_permissions WHERE policy_id = ? AND collection = ? AND action = ?"
  )
    .bind(policy_id, collection, action)
    .first<{ id: string }>();

  const id = existing?.id ?? crypto.randomUUID();
  const fieldsJson = fields && !fields.includes("*") ? JSON.stringify(fields) : JSON.stringify(["*"]);
  const permJson = permissions && Object.keys(permissions).length > 0 ? JSON.stringify(permissions) : null;
  const valJson = validation && Object.keys(validation).length > 0 ? JSON.stringify(validation) : null;
  const presetsJson = presets && Object.keys(presets).length > 0 ? JSON.stringify(presets) : null;

  try {
    if (existing) {
      await c.env.DB.prepare(
        `UPDATE _cms_permissions
         SET permissions = ?, validation = ?, presets = ?, fields = ?
         WHERE id = ?`
      )
        .bind(permJson, valJson, presetsJson, fieldsJson, id)
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO _cms_permissions (id, policy_id, collection, action, permissions, validation, presets, fields)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(id, policy_id, collection, action, permJson, valJson, presetsJson, fieldsJson)
        .run();
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const saved: CmsPermission = {
    id,
    policy_id,
    collection,
    action,
    permissions: permissions ?? null,
    validation: validation ?? null,
    presets: presets ?? null,
    fields: fields ?? ["*"],
  };

  return c.json({ data: saved });
});

const batchPermissionsSchema = z.union([
  z.object({
    permissions: z.array(upsertPermissionSchema).min(1).max(200),
  }),
  z.array(upsertPermissionSchema).min(1).max(200),
]);

accessRoutes.put("/permissions/batch", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = batchPermissionsSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Expected an array of 1–200 permission rules."
    );
  }

  const items = Array.isArray(parsed.data) ? parsed.data : parsed.data.permissions;

  // Fetch existing permission IDs so updates preserve IDs cleanly
  const existingRes = await c.env.DB.prepare(
    "SELECT id, policy_id, collection, action FROM _cms_permissions"
  ).all<{ id: string; policy_id: string; collection: string; action: string }>();
  const existingMap = new Map(
    (existingRes.results ?? []).map((r) => [`${r.policy_id}::${r.collection}::${r.action}`, r.id])
  );

  const stmts: D1PreparedStatement[] = [];
  const saved: CmsPermission[] = [];

  for (const item of items) {
    const { policy_id, collection, action, enabled, fields, permissions, validation, presets } = item;
    const key = `${policy_id}::${collection}::${action}`;
    const existingId = existingMap.get(key);

    if (!enabled) {
      stmts.push(
        c.env.DB.prepare(
          "DELETE FROM _cms_permissions WHERE policy_id = ? AND collection = ? AND action = ?"
        ).bind(policy_id, collection, action)
      );
      existingMap.delete(key);
      continue;
    }

    const id = existingId ?? crypto.randomUUID();
    const fieldsJson =
      fields && !fields.includes("*") ? JSON.stringify(fields) : JSON.stringify(["*"]);
    const permJson =
      permissions && Object.keys(permissions).length > 0 ? JSON.stringify(permissions) : null;
    const valJson =
      validation && Object.keys(validation).length > 0 ? JSON.stringify(validation) : null;
    const presetsJson =
      presets && Object.keys(presets).length > 0 ? JSON.stringify(presets) : null;

    if (existingId) {
      stmts.push(
        c.env.DB.prepare(
          `UPDATE _cms_permissions
           SET permissions = ?, validation = ?, presets = ?, fields = ?
           WHERE id = ?`
        ).bind(permJson, valJson, presetsJson, fieldsJson, id)
      );
    } else {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO _cms_permissions (id, policy_id, collection, action, permissions, validation, presets, fields)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, policy_id, collection, action, permJson, valJson, presetsJson, fieldsJson)
      );
      existingMap.set(key, id);
    }

    saved.push({
      id,
      policy_id,
      collection,
      action,
      permissions: permissions ?? null,
      validation: validation ?? null,
      presets: presets ?? null,
      fields: fields ?? ["*"],
    });
  }

  try {
    if (stmts.length > 0) {
      await c.env.DB.batch(stmts);
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  return c.json({
    data: saved,
    meta: { applied: items.length, enabled: saved.length },
  });
});

accessRoutes.delete("/permissions/:id", async (c) => {
  const id = c.req.param("id");
  const res = await c.env.DB.prepare("DELETE FROM _cms_permissions WHERE id = ?").bind(id).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Permission "${id}" not found.`);
  }
  return c.body(null, 204);
});

// ---------- USERS ----------

accessRoutes.get("/users", async (c) => {
  const mt = await hasMultitenancy(c.env.DB);
  const sql = mt
    ? `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status, u.tenant_id,
              u.token_hash, u.last_access, u.created_at,
              r.name AS role_name, r.admin_access, t.name AS tenant_name
       FROM _cms_users u
       JOIN _cms_roles r ON r.id = u.role_id
       LEFT JOIN _cms_tenants t ON t.id = u.tenant_id
       ORDER BY u.created_at ASC`
    : `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status,
              u.token_hash, u.last_access, u.created_at,
              r.name AS role_name, r.admin_access
       FROM _cms_users u
       JOIN _cms_roles r ON r.id = u.role_id
       ORDER BY u.created_at ASC`;

  const res = await c.env.DB.prepare(sql).all<{
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    role_id: string;
    status: "active" | "suspended" | "invited";
    tenant_id?: string | null;
    tenant_name?: string | null;
    token_hash: string | null;
    last_access: string | null;
    created_at: string;
    role_name: string;
    admin_access: number;
  }>();

  const data: CmsUserRecord[] = (res.results ?? []).map((u) => ({
    id: u.id,
    email: u.email,
    first_name: u.first_name,
    last_name: u.last_name,
    role_id: u.role_id,
    role_name: u.role_name,
    admin_access: u.admin_access === 1,
    status: u.status,
    tenant_id: u.tenant_id ?? null,
    tenant_name: u.tenant_name ?? null,
    has_token: Boolean(u.token_hash),
    last_access: u.last_access,
    created_at: u.created_at,
  }));

  return c.json({ data });
});

accessRoutes.post("/users", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "Invalid user.");
  }
  if (parsed.data.role_id === "public") {
    throw new HttpError(400, "FAILED_VALIDATION", 'Users cannot be assigned to the "public" role.');
  }

  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(parsed.data.password);
  const email = parsed.data.email.toLowerCase();

  const mt = await hasMultitenancy(c.env.DB);
  try {
    if (mt) {
      await c.env.DB.prepare(
        `INSERT INTO _cms_users (id, email, password_hash, first_name, last_name, role_id, status, tenant_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          userId,
          email,
          passwordHash,
          parsed.data.first_name ?? null,
          parsed.data.last_name ?? null,
          parsed.data.role_id,
          parsed.data.status ?? "active",
          parsed.data.tenant_id ?? null
        )
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO _cms_users (id, email, password_hash, first_name, last_name, role_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          userId,
          email,
          passwordHash,
          parsed.data.first_name ?? null,
          parsed.data.last_name ?? null,
          parsed.data.role_id,
          parsed.data.status ?? "active"
        )
        .run();
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const created = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status,
            u.token_hash, u.last_access, u.created_at,
            r.name AS role_name, r.admin_access
     FROM _cms_users u
     JOIN _cms_roles r ON r.id = u.role_id
     WHERE u.id = ?`
  )
    .bind(userId)
    .first<{
      id: string;
      email: string;
      first_name: string | null;
      last_name: string | null;
      role_id: string;
      status: "active" | "suspended" | "invited";
      token_hash: string | null;
      last_access: string | null;
      created_at: string;
      role_name: string;
      admin_access: number;
    }>();

  return c.json(
    {
      data: created
        ? {
            id: created.id,
            email: created.email,
            first_name: created.first_name,
            last_name: created.last_name,
            role_id: created.role_id,
            role_name: created.role_name,
            admin_access: created.admin_access === 1,
            status: created.status,
            has_token: Boolean(created.token_hash),
            last_access: created.last_access,
            created_at: created.created_at,
          }
        : null,
    },
    201
  );
});

accessRoutes.patch("/users/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "Invalid user update.");
  }

  const existing = await c.env.DB.prepare("SELECT * FROM _cms_users WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      email: string;
      password_hash: string;
      first_name: string | null;
      last_name: string | null;
      role_id: string;
      status: "active" | "suspended" | "invited";
    }>();

  if (!existing) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `User "${id}" not found.`);
  }

  const nextEmail = parsed.data.email ? parsed.data.email.toLowerCase() : existing.email;
  const nextPasswordHash = parsed.data.password
    ? await hashPassword(parsed.data.password)
    : existing.password_hash;
  const nextFirst =
    parsed.data.first_name !== undefined ? parsed.data.first_name : existing.first_name;
  const nextLast =
    parsed.data.last_name !== undefined ? parsed.data.last_name : existing.last_name;
  const nextRole = parsed.data.role_id ?? existing.role_id;
  const nextStatus = parsed.data.status ?? existing.status;

  if (nextRole === "public") {
    throw new HttpError(400, "FAILED_VALIDATION", 'Users cannot be assigned to the "public" role.');
  }

  const [existingRoleRow, nextRoleRow] = await Promise.all([
    c.env.DB.prepare("SELECT admin_access FROM _cms_roles WHERE id = ?")
      .bind(existing.role_id)
      .first<{ admin_access: number }>(),
    c.env.DB.prepare("SELECT admin_access FROM _cms_roles WHERE id = ?")
      .bind(nextRole)
      .first<{ admin_access: number }>(),
  ]);

  if (!nextRoleRow) {
    throw new HttpError(400, "FAILED_VALIDATION", `Role "${nextRole}" does not exist.`);
  }

  const wasActiveAdmin = existing.status === "active" && existingRoleRow?.admin_access === 1;
  const staysActiveAdmin = nextStatus === "active" && nextRoleRow.admin_access === 1;
  if (wasActiveAdmin && !staysActiveAdmin) {
    const otherAdmins = await c.env.DB.prepare(
      `SELECT COUNT(*) AS count
       FROM _cms_users u
       JOIN _cms_roles r ON r.id = u.role_id
       WHERE r.admin_access = 1 AND u.status = 'active' AND u.id != ?`
    )
      .bind(id)
      .first<{ count: number }>();
    if ((otherAdmins?.count ?? 0) === 0) {
      throw new HttpError(
        400,
        "FORBIDDEN",
        "Cannot demote or suspend the last active administrator."
      );
    }
  }

  const mt = await hasMultitenancy(c.env.DB);
  try {
    if (mt && parsed.data.tenant_id !== undefined) {
      await c.env.DB.prepare(
        `UPDATE _cms_users
         SET email = ?, password_hash = ?, first_name = ?, last_name = ?, role_id = ?, status = ?, tenant_id = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
        .bind(
          nextEmail,
          nextPasswordHash,
          nextFirst,
          nextLast,
          nextRole,
          nextStatus,
          parsed.data.tenant_id,
          id
        )
        .run();
    } else {
      await c.env.DB.prepare(
        `UPDATE _cms_users
         SET email = ?, password_hash = ?, first_name = ?, last_name = ?, role_id = ?, status = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
        .bind(nextEmail, nextPasswordHash, nextFirst, nextLast, nextRole, nextStatus, id)
        .run();
    }

    if (
      parsed.data.password !== undefined ||
      nextStatus !== "active" ||
      nextRole !== existing.role_id
    ) {
      await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE user_id = ?").bind(id).run();
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const updated = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status,
            u.token_hash, u.last_access, u.created_at,
            r.name AS role_name, r.admin_access
     FROM _cms_users u
     JOIN _cms_roles r ON r.id = u.role_id
     WHERE u.id = ?`
  )
    .bind(id)
    .first<{
      id: string;
      email: string;
      first_name: string | null;
      last_name: string | null;
      role_id: string;
      status: "active" | "suspended" | "invited";
      token_hash: string | null;
      last_access: string | null;
      created_at: string;
      role_name: string;
      admin_access: number;
    }>();

  return c.json({
    data: updated
      ? {
          id: updated.id,
          email: updated.email,
          first_name: updated.first_name,
          last_name: updated.last_name,
          role_id: updated.role_id,
          role_name: updated.role_name,
          admin_access: updated.admin_access === 1,
          status: updated.status,
          has_token: Boolean(updated.token_hash),
          last_access: updated.last_access,
          created_at: updated.created_at,
        }
      : null,
  });
});

accessRoutes.delete("/users/:id", async (c) => {
  const id = c.req.param("id");
  const currentUser = c.get("user");
  if (currentUser?.id === id) {
    throw new HttpError(400, "FORBIDDEN", "You cannot delete your own active user account.");
  }
  const res = await c.env.DB.prepare("DELETE FROM _cms_users WHERE id = ?").bind(id).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `User "${id}" not found.`);
  }
  return c.body(null, 204);
});
