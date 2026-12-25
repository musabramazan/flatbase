import { Hono } from "hono";
import { z } from "zod";
import { resolveJwtSecret, signJwt, verifyJwt } from "../lib/crypto";
import { assertCollection, HttpError } from "../lib/db";
import { assertPermission } from "../lib/rbac";
import { realtimeRoomName } from "../lib/realtime";
import { getSchema } from "../lib/schema";
import { loadUserById, requireAuth, type AppVariables } from "../middleware/auth";

export const realtimeRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const ticketSchema = z.object({
  collection: z.string().min(1),
  tenant_id: z.string().trim().min(1).max(120).optional(),
  filter: z
    .record(z.string().min(1).max(64), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

type RealtimeTicketClaims = {
  typ?: string;
  sub?: string;
  col?: string;
  tid?: string;
  flt?: Record<string, string | number | boolean>;
  [key: string]: unknown;
};

/**
 * Issues a short-lived (30s) WebSocket connection ticket scoped to a single collection,
 * optional tenant scope, and optional server-side field filter.
 */
realtimeRoutes.post("/ticket", requireAuth, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = ticketSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Field 'collection' is required.");
  }

  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, parsed.data.collection);
  const user = c.get("user")!;
  const perm = await assertPermission(c.env.DB, user, collection.collection, "read");

  // Validate filter fields exist and are readable under RBAC (max 5 keys)
  let validatedFilter: Record<string, string | number | boolean> | undefined;
  if (parsed.data.filter && Object.keys(parsed.data.filter).length > 0) {
    const entries = Object.entries(parsed.data.filter);
    if (entries.length > 5) {
      throw new HttpError(400, "INVALID_PAYLOAD", "Realtime channel filter supports at most 5 fields.");
    }
    const colFieldSet = new Set(collection.fields.map((f) => f.name));
    const allowedSet = perm.fields === "*" ? null : new Set(perm.fields);
    validatedFilter = {};
    for (const [k, v] of entries) {
      if (!colFieldSet.has(k)) {
        throw new HttpError(400, "INVALID_FIELD", `Field "${k}" does not exist on "${collection.collection}".`);
      }
      if (allowedSet && !allowedSet.has(k)) {
        throw new HttpError(403, "FORBIDDEN", `You do not have read access to filter by "${k}".`);
      }
      validatedFilter[k] = v;
    }
  }

  const secret = await resolveJwtSecret(c.env);
  let tenantScope: string;
  if (user.admin_access && !user.scoped_tenant) {
    tenantScope = parsed.data.tenant_id ?? "global";
  } else {
    tenantScope = user.tenant_id ?? "global";
    if (parsed.data.tenant_id && parsed.data.tenant_id !== tenantScope) {
      throw new HttpError(403, "FORBIDDEN", "Cannot request realtime ticket for another tenant.");
    }
  }

  const { token: ticket } = await signJwt(
    {
      typ: "rt",
      sub: user.id,
      col: collection.collection,
      tid: tenantScope,
      ...(validatedFilter ? { flt: validatedFilter } : {}),
    },
    secret,
    30
  );

  return c.json({
    data: {
      ticket,
      collection: collection.collection,
      tenant_scope: tenantScope,
      ...(validatedFilter ? { filter: validatedFilter } : {}),
      expires_in: 30,
    },
  });
});

realtimeRoutes.get("/:collection/status", async (c) => {
  const collectionName = c.req.param("collection");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);
  const user = c.get("user");
  await assertPermission(c.env.DB, user, collection.collection, "read");

  const hub = c.env.REALTIME_HUB;
  if (!hub) {
    return c.json({
      data: {
        collection: collection.collection,
        enabled: false,
        connections: 0,
      },
    });
  }

  const tenantScope =
    user && (!user.admin_access || user.scoped_tenant) ? (user.tenant_id ?? "global") : "global";
  const stub = hub.getByName(realtimeRoomName(collection.collection, tenantScope));
  const stats = await stub.getStats();

  return c.json({
    data: {
      collection: collection.collection,
      tenant_scope: tenantScope,
      enabled: true,
      connections: stats.connections,
    },
  });
});

realtimeRoutes.get("/:collection", async (c) => {
  const collectionName = c.req.param("collection");
  const schema = await getSchema(c.env.DB);
  const collection = assertCollection(schema, collectionName);

  let user = c.get("user");
  let ticketFilter: Record<string, string | number | boolean> | undefined;
  let ticketTenantScope: string | undefined;
  const ticket = c.req.query("ticket");
  if (!user && ticket) {
    const secret = await resolveJwtSecret(c.env);
    const claims = await verifyJwt<RealtimeTicketClaims>(ticket, secret);
    if (
      !claims ||
      claims.typ !== "rt" ||
      !claims.sub ||
      claims.col !== collection.collection
    ) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid or expired realtime ticket.");
    }
    user = await loadUserById(c.env.DB, claims.sub);
    if (!user) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "User account is not active.");
    }
    if (!user.admin_access && user.tenant_status === "suspended") {
      throw new HttpError(403, "TENANT_SUSPENDED", "This tenant workspace is currently suspended.");
    }
    if (!user.admin_access) {
      const expectedScope = user.tenant_id ?? "global";
      if (claims.tid && claims.tid !== expectedScope) {
        throw new HttpError(403, "FORBIDDEN", "Realtime ticket tenant scope mismatch.");
      }
    }
    ticketTenantScope = claims.tid;
    ticketFilter = claims.flt;
  }

  await assertPermission(c.env.DB, user, collection.collection, "read");

  const upgradeHeader = c.req.header("Upgrade");
  if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
    throw new HttpError(426, "UPGRADE_REQUIRED", "Expected Upgrade: websocket header.");
  }

  const hub = c.env.REALTIME_HUB;
  if (!hub) {
    throw new HttpError(503, "REALTIME_UNAVAILABLE", "Realtime Durable Object is not configured.");
  }

  const roomScope =
    user && !user.admin_access
      ? (user.tenant_id ?? "global")
      : (ticketTenantScope ?? (user?.scoped_tenant && user.tenant_id ? user.tenant_id : "global"));
  const stub = hub.getByName(realtimeRoomName(collection.collection, roomScope));

  const headers = new Headers(c.req.raw.headers);
  headers.delete("X-Flatbase-Realtime-Filter");
  headers.delete("X-Yunus-Realtime-Filter");
  if (ticketFilter && Object.keys(ticketFilter).length > 0) {
    headers.set("X-Flatbase-Realtime-Filter", JSON.stringify(ticketFilter));
  }
  return stub.fetch(new Request(c.req.raw, { headers }));
});
