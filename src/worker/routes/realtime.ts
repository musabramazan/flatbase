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
});

type RealtimeTicketClaims = {
  typ?: string;
  sub?: string;
  col?: string;
  tid?: string;
  [key: string]: unknown;
};

/**
 * Issues a short-lived (30s) WebSocket connection ticket scoped to a single collection.
 * Keeps long-lived access tokens and static API keys out of WebSocket URLs.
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
  await assertPermission(c.env.DB, user, collection.collection, "read");

  const secret = await resolveJwtSecret(c.env);
  const tenantScope = user.admin_access ? "global" : (user.tenant_id ?? "global");
  const { token: ticket } = await signJwt(
    {
      typ: "rt",
      sub: user.id,
      col: collection.collection,
      tid: tenantScope,
    },
    secret,
    30
  );

  return c.json({
    data: {
      ticket,
      collection: collection.collection,
      tenant_scope: tenantScope,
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

  const tenantScope = user && !user.admin_access ? (user.tenant_id ?? "global") : "global";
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
    const expectedScope = user.admin_access ? "global" : (user.tenant_id ?? "global");
    if (claims.tid && claims.tid !== expectedScope) {
      throw new HttpError(403, "FORBIDDEN", "Realtime ticket tenant scope mismatch.");
    }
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

  const roomScope = user && !user.admin_access ? (user.tenant_id ?? "global") : "global";
  const stub = hub.getByName(realtimeRoomName(collection.collection, roomScope));
  return stub.fetch(c.req.raw);
});
