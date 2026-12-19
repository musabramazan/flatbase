import { Hono } from "hono";
import { z } from "zod";
import type { CmsWebhookDelivery } from "@shared/types";
import { HttpError } from "../lib/db";
import { getSchema } from "../lib/schema";
import {
  assertValidWebhookUrl,
  deliverWebhook,
  type RawWebhookRow,
  serializeWebhookRow,
} from "../lib/webhooks";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const webhookRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

webhookRoutes.use("*", requireAuth, requireAdmin);

const actionEnum = z.enum(["create", "update", "delete", "upload", "ddl"]);

const createWebhookSchema = z.object({
  name: z.string().trim().min(1, "Webhook name is required.").max(120),
  url: z.string().trim().min(1, "Target URL is required."),
  method: z.enum(["POST", "PUT", "PATCH"]).default("POST"),
  status: z.enum(["active", "inactive"]).default("active"),
  collections: z.array(z.string().trim().min(1)).min(1, "Select at least one collection."),
  actions: z.array(actionEnum).min(1, "Select at least one action."),
  headers: z.record(z.string(), z.string()).optional(),
  secret: z.string().max(256).nullable().optional(),
});

const updateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  url: z.string().trim().min(1).optional(),
  method: z.enum(["POST", "PUT", "PATCH"]).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  collections: z.array(z.string().trim().min(1)).min(1).optional(),
  actions: z.array(actionEnum).min(1).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  secret: z.string().max(256).nullable().optional(),
});

interface RawDeliveryRow {
  id: string;
  webhook_id: string;
  event: string;
  collection: string;
  item: string | null;
  request_url: string;
  response_status: number | null;
  duration_ms: number;
  success: number;
  error: string | null;
  response_body: string | null;
  created_at: string;
}

function serializeDelivery(row: RawDeliveryRow): CmsWebhookDelivery {
  return {
    id: row.id,
    webhook_id: row.webhook_id,
    event: row.event,
    collection: row.collection,
    item: row.item,
    request_url: row.request_url,
    response_status: row.response_status,
    duration_ms: row.duration_ms,
    success: Boolean(row.success),
    error: row.error,
    response_body: row.response_body,
    created_at: row.created_at,
  };
}

webhookRoutes.get("/", async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT w.*,
            (SELECT d.success FROM _cms_webhook_deliveries d WHERE d.webhook_id = w.id ORDER BY d.created_at DESC LIMIT 1) AS last_success,
            (SELECT d.error FROM _cms_webhook_deliveries d WHERE d.webhook_id = w.id ORDER BY d.created_at DESC LIMIT 1) AS last_error
     FROM _cms_webhooks w
     ORDER BY w.created_at DESC, w.name ASC`
  ).all<RawWebhookRow & { last_success: number | null; last_error: string | null }>();
  const rows = res.results ?? [];
  return c.json({
    data: rows.map((row) => ({
      ...serializeWebhookRow(row),
      last_success: row.last_success === null || row.last_success === undefined ? null : Boolean(row.last_success),
      last_error: row.last_error ?? null,
    })),
  });
});

webhookRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createWebhookSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid webhook payload."
    );
  }

  const allowPrivate =
    (c.env as unknown as Record<string, string | undefined>).ALLOW_PRIVATE_WEBHOOKS === "true";
  const validUrl = assertValidWebhookUrl(parsed.data.url, { allowPrivate });
  const id = crypto.randomUUID();
  const secretValue =
    parsed.data.secret && parsed.data.secret.trim() ? parsed.data.secret.trim() : null;

  await c.env.DB.prepare(
    `INSERT INTO _cms_webhooks
       (id, name, url, method, status, collections, actions, headers, secret)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      parsed.data.name,
      validUrl,
      parsed.data.method,
      parsed.data.status,
      JSON.stringify(parsed.data.collections),
      JSON.stringify(parsed.data.actions),
      JSON.stringify(parsed.data.headers ?? {}),
      secretValue
    )
    .run();

  const created = await c.env.DB.prepare("SELECT * FROM _cms_webhooks WHERE id = ?")
    .bind(id)
    .first<RawWebhookRow>();

  return c.json({ data: serializeWebhookRow(created!) }, 201);
});

webhookRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM _cms_webhooks WHERE id = ?")
    .bind(id)
    .first<RawWebhookRow>();
  if (!existing) {
    throw new HttpError(404, "NOT_FOUND", `Webhook "${id}" not found.`);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateWebhookSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid webhook update payload."
    );
  }

  const allowPrivate =
    (c.env as unknown as Record<string, string | undefined>).ALLOW_PRIVATE_WEBHOOKS === "true";
  const nextUrl =
    parsed.data.url !== undefined
      ? assertValidWebhookUrl(parsed.data.url, { allowPrivate })
      : existing.url;
  const nextName = parsed.data.name ?? existing.name;
  const nextMethod = parsed.data.method ?? existing.method;
  const nextStatus = parsed.data.status ?? existing.status;
  const nextCollections =
    parsed.data.collections !== undefined
      ? JSON.stringify(parsed.data.collections)
      : existing.collections;
  const nextActions =
    parsed.data.actions !== undefined ? JSON.stringify(parsed.data.actions) : existing.actions;
  const nextHeaders =
    parsed.data.headers !== undefined ? JSON.stringify(parsed.data.headers) : existing.headers;

  let nextSecret = existing.secret;
  if (parsed.data.secret === null) {
    nextSecret = null;
  } else if (typeof parsed.data.secret === "string" && parsed.data.secret.trim().length > 0) {
    nextSecret = parsed.data.secret.trim();
  }

  await c.env.DB.prepare(
    `UPDATE _cms_webhooks
     SET name = ?, url = ?, method = ?, status = ?, collections = ?, actions = ?, headers = ?, secret = ?, updated_at = datetime('now')
     WHERE id = ?`
  )
    .bind(
      nextName,
      nextUrl,
      nextMethod,
      nextStatus,
      nextCollections,
      nextActions,
      nextHeaders,
      nextSecret,
      id
    )
    .run();

  const updated = await c.env.DB.prepare("SELECT * FROM _cms_webhooks WHERE id = ?")
    .bind(id)
    .first<RawWebhookRow>();

  return c.json({ data: serializeWebhookRow(updated!) });
});

webhookRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const result = await c.env.DB.prepare("DELETE FROM _cms_webhooks WHERE id = ?").bind(id).run();
  if ((result.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "NOT_FOUND", `Webhook "${id}" not found.`);
  }
  return c.json({ data: { id, deleted: true } });
});

webhookRoutes.get("/:id/deliveries", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT id FROM _cms_webhooks WHERE id = ?")
    .bind(id)
    .first<{ id: string }>();
  if (!existing) {
    throw new HttpError(404, "NOT_FOUND", `Webhook "${id}" not found.`);
  }

  const res = await c.env.DB.prepare(
    `SELECT * FROM _cms_webhook_deliveries
     WHERE webhook_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 50`
  )
    .bind(id)
    .all<RawDeliveryRow>();

  return c.json({ data: (res.results ?? []).map(serializeDelivery) });
});

webhookRoutes.post("/:id/test", async (c) => {
  const id = c.req.param("id");
  const hook = await c.env.DB.prepare("SELECT * FROM _cms_webhooks WHERE id = ?")
    .bind(id)
    .first<RawWebhookRow>();
  if (!hook) {
    throw new HttpError(404, "NOT_FOUND", `Webhook "${id}" not found.`);
  }

  const serialized = serializeWebhookRow(hook);
  let targetCollection = serialized.collections.find((col) => col !== "*");
  if (!targetCollection) {
    const schema = await getSchema(c.env.DB);
    const firstUser = Object.values(schema.collections).find((col) => !col.isSystem);
    targetCollection = firstUser?.collection ?? "posts";
  }

  const delivery = await deliverWebhook(c.env.DB, hook, {
    action: "create",
    collection: targetCollection,
    item: "test-ping",
    user: c.get("user"),
    payload: {
      test: true,
      message: "Yunus webhook test delivery",
    },
  });

  return c.json({ data: delivery });
});
