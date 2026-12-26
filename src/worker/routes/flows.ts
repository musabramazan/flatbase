import { Hono } from "hono";
import { z } from "zod";
import { HttpError } from "../lib/db";
import {
  executeFlow,
  parseFlowRow,
  type FlowOperation,
  type RawFlowRow,
} from "../lib/flows";
import { assertValidWebhookUrl } from "../lib/webhooks";
import { hasMultitenancy } from "../lib/tenants";
import { requireAdmin, type AppVariables } from "../middleware/auth";

export const flowRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const flowTenantColCache = new WeakMap<D1Database, boolean>();
async function hasFlowTenantColumn(db: D1Database): Promise<boolean> {
  const cached = flowTenantColCache.get(db);
  if (cached !== undefined) return cached;
  const rows = await db
    .prepare(`PRAGMA table_info(_cms_flows)`)
    .all<{ name: string }>()
    .catch(() => null);
  const enabled = (rows?.results ?? []).some((r) => r.name === "tenant_id");
  if (enabled) flowTenantColCache.set(db, true);
  return enabled;
}

const operationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("http_request"),
    name: z.string().max(80).optional(),
    url: z.string().min(1).max(1000),
    method: z.enum(["GET", "POST", "PUT", "PATCH"]).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().max(16_000).optional(),
  }),
  z.object({
    type: z.literal("update_item"),
    name: z.string().max(80).optional(),
    collection: z.string().max(120).optional(),
    item_id: z.string().max(120).optional(),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("create_item"),
    name: z.string().max(80).optional(),
    collection: z.string().min(1).max(120),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("log"),
    name: z.string().max(80).optional(),
    message: z.string().min(1).max(1000),
  }),
  z.object({
    type: z.literal("backup_d1"),
    name: z.string().max(80).optional(),
    retain_count: z.number().int().min(1).max(90).optional(),
  }),
]);

const triggerConfigSchema = z.object({
  collections: z.array(z.string().min(1)).optional(),
  actions: z.array(z.enum(["create", "update", "delete"])).optional(),
  condition: z
    .object({
      field: z.string().min(1),
      equals: z.union([z.string(), z.number(), z.boolean()]),
    })
    .nullable()
    .optional(),
  cron: z.string().max(64).optional(),
});

const createFlowSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(300).nullable().optional(),
  tenant_id: z.string().trim().min(1).max(120).nullable().optional(),
  status: z.enum(["active", "inactive"]).default("active"),
  trigger_type: z.enum(["event", "schedule", "manual"]),
  trigger_config: triggerConfigSchema.default({}),
  operations: z.array(operationSchema).min(1).max(10),
});

const updateFlowSchema = createFlowSchema.partial();

function validateOperations(ops: FlowOperation[], tenantId?: string | null) {
  for (const op of ops) {
    if (op.type === "http_request" && !op.url.includes("{{")) {
      assertValidWebhookUrl(op.url);
    }
    if (op.type === "backup_d1" && tenantId) {
      throw new HttpError(
        403,
        "FORBIDDEN",
        "Tenant-scoped flows cannot include workspace-wide backup_d1 operations."
      );
    }
  }
}

flowRoutes.use("*", requireAdmin);

flowRoutes.get("/", async (c) => {
  const tenantFilter = c.req.query("tenant_id");
  const hasTenantCol = await hasFlowTenantColumn(c.env.DB);
  let stmt;
  if (hasTenantCol && tenantFilter === "__global__") {
    stmt = c.env.DB.prepare(
      `SELECT f.*,
              (SELECT COUNT(*) FROM _cms_flow_runs r WHERE r.flow_id = f.id) AS run_count,
              (SELECT status FROM _cms_flow_runs r WHERE r.flow_id = f.id ORDER BY r.created_at DESC LIMIT 1) AS last_status
       FROM _cms_flows f
       WHERE f.tenant_id IS NULL
       ORDER BY f.created_at DESC`
    );
  } else if (hasTenantCol && tenantFilter) {
    stmt = c.env.DB.prepare(
      `SELECT f.*,
              (SELECT COUNT(*) FROM _cms_flow_runs r WHERE r.flow_id = f.id) AS run_count,
              (SELECT status FROM _cms_flow_runs r WHERE r.flow_id = f.id ORDER BY r.created_at DESC LIMIT 1) AS last_status
       FROM _cms_flows f
       WHERE f.tenant_id = ?
       ORDER BY f.created_at DESC`
    ).bind(tenantFilter);
  } else {
    stmt = c.env.DB.prepare(
      `SELECT f.*,
              (SELECT COUNT(*) FROM _cms_flow_runs r WHERE r.flow_id = f.id) AS run_count,
              (SELECT status FROM _cms_flow_runs r WHERE r.flow_id = f.id ORDER BY r.created_at DESC LIMIT 1) AS last_status
       FROM _cms_flows f
       ORDER BY f.created_at DESC`
    );
  }
  const rows = await stmt.all<RawFlowRow & { run_count: number; last_status: string | null }>();

  return c.json({
    data: (rows.results ?? []).map((row) => ({
      ...parseFlowRow(row),
      run_count: Number(row.run_count ?? 0),
      last_status: row.last_status ?? null,
    })),
  });
});

flowRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createFlowSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid flow payload.");
  }

  const tenantId = parsed.data.tenant_id ?? c.get("user")?.tenant_id ?? null;
  validateOperations(parsed.data.operations, tenantId);
  if (tenantId && (await hasMultitenancy(c.env.DB))) {
    const exists = await c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE id = ?`)
      .bind(tenantId)
      .first<{ id: string }>();
    if (!exists) {
      throw new HttpError(404, "TENANT_NOT_FOUND", `Tenant "${tenantId}" not found.`);
    }
  }

  const id = crypto.randomUUID();
  const hasTenantCol = await hasFlowTenantColumn(c.env.DB);
  if (hasTenantCol) {
    await c.env.DB.prepare(
      `INSERT INTO _cms_flows (id, tenant_id, name, description, status, trigger_type, trigger_config, operations)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        tenantId,
        parsed.data.name,
        parsed.data.description ?? null,
        parsed.data.status,
        parsed.data.trigger_type,
        JSON.stringify(parsed.data.trigger_config),
        JSON.stringify(parsed.data.operations)
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO _cms_flows (id, name, description, status, trigger_type, trigger_config, operations)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        parsed.data.name,
        parsed.data.description ?? null,
        parsed.data.status,
        parsed.data.trigger_type,
        JSON.stringify(parsed.data.trigger_config),
        JSON.stringify(parsed.data.operations)
      )
      .run();
  }

  const created = await c.env.DB.prepare(`SELECT * FROM _cms_flows WHERE id = ?`)
    .bind(id)
    .first<RawFlowRow>();

  return c.json({ data: created ? parseFlowRow(created) : null }, 201);
});

flowRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM _cms_flows WHERE id = ?`)
    .bind(id)
    .first<RawFlowRow>();
  if (!existing) {
    throw new HttpError(404, "FLOW_NOT_FOUND", "Flow not found.");
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateFlowSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid flow update.");
  }

  const current = parseFlowRow(existing);
  const nextTenantId =
    parsed.data.tenant_id !== undefined ? parsed.data.tenant_id : current.tenant_id;
  if (parsed.data.operations || parsed.data.tenant_id !== undefined) {
    validateOperations(parsed.data.operations ?? current.operations, nextTenantId);
  }
  const nextName = parsed.data.name ?? current.name;
  const nextDesc =
    parsed.data.description !== undefined ? parsed.data.description : current.description;
  const nextStatus = parsed.data.status ?? current.status;
  const nextTriggerType = parsed.data.trigger_type ?? current.trigger_type;
  const nextTriggerConfig = parsed.data.trigger_config ?? current.trigger_config;
  const nextOps = parsed.data.operations ?? current.operations;

  if (nextTenantId && (await hasMultitenancy(c.env.DB))) {
    const exists = await c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE id = ?`)
      .bind(nextTenantId)
      .first<{ id: string }>();
    if (!exists) {
      throw new HttpError(404, "TENANT_NOT_FOUND", `Tenant "${nextTenantId}" not found.`);
    }
  }

  const hasTenantCol = await hasFlowTenantColumn(c.env.DB);
  if (hasTenantCol) {
    await c.env.DB.prepare(
      `UPDATE _cms_flows
       SET tenant_id = ?, name = ?, description = ?, status = ?, trigger_type = ?, trigger_config = ?, operations = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    )
      .bind(
        nextTenantId ?? null,
        nextName,
        nextDesc,
        nextStatus,
        nextTriggerType,
        JSON.stringify(nextTriggerConfig),
        JSON.stringify(nextOps),
        id
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `UPDATE _cms_flows
       SET name = ?, description = ?, status = ?, trigger_type = ?, trigger_config = ?, operations = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    )
      .bind(
        nextName,
        nextDesc,
        nextStatus,
        nextTriggerType,
        JSON.stringify(nextTriggerConfig),
        JSON.stringify(nextOps),
        id
      )
      .run();
  }

  const updated = await c.env.DB.prepare(`SELECT * FROM _cms_flows WHERE id = ?`)
    .bind(id)
    .first<RawFlowRow>();

  return c.json({ data: updated ? parseFlowRow(updated) : null });
});

flowRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const res = await c.env.DB.prepare(`DELETE FROM _cms_flows WHERE id = ?`).bind(id).run();
  if ((res.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "FLOW_NOT_FOUND", "Flow not found.");
  }
  return c.body(null, 204);
});

flowRoutes.post("/:id/trigger", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare(`SELECT * FROM _cms_flows WHERE id = ?`)
    .bind(id)
    .first<RawFlowRow>();
  if (!row) {
    throw new HttpError(404, "FLOW_NOT_FOUND", "Flow not found.");
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    collection?: string;
    item?: string | number;
    payload?: Record<string, unknown>;
  };

  const result = await executeFlow(c.env, parseFlowRow(row), {
    action: "manual",
    collection: body?.collection,
    item: body?.item,
    payload: body?.payload ?? {},
    user: c.get("user"),
  });

  return c.json({ data: result });
});

flowRoutes.get("/:id/runs", async (c) => {
  const id = c.req.param("id");
  const rows = await c.env.DB.prepare(
    `SELECT * FROM _cms_flow_runs WHERE flow_id = ? ORDER BY created_at DESC LIMIT 30`
  )
    .bind(id)
    .all<{
      id: string;
      flow_id: string;
      status: string;
      trigger_payload: string | null;
      steps_output: string;
      error: string | null;
      duration_ms: number;
      created_at: string;
    }>();

  return c.json({
    data: (rows.results ?? []).map((r) => ({
      ...r,
      trigger_payload: r.trigger_payload ? JSON.parse(r.trigger_payload) : null,
      steps_output: r.steps_output ? JSON.parse(r.steps_output) : [],
    })),
  });
});
