import type { Context, MiddlewareHandler } from "hono";
import type { AuthUser } from "@shared/types";
import { resolveJwtSecret, sha256Hex, verifyJwt } from "../lib/crypto";
import { HttpError } from "../lib/db";
import { hasMultitenancy } from "../lib/tenants";

export type AppVariables = {
  user: AuthUser | null;
  apiKeyScopes: string[] | null;
};

export type AppContext = Context<{ Bindings: Env; Variables: AppVariables }>;

interface DbUserRow {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role_id: string;
  role_name: string;
  admin_access: number;
  status: "active" | "suspended" | "invited";
  tenant_id?: string | null;
  tenant_slug?: string | null;
  tenant_status?: "active" | "suspended" | null;
}

function toAuthUser(row: DbUserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    first_name: row.first_name,
    last_name: row.last_name,
    role_id: row.role_id,
    role_name: row.role_name,
    admin_access: row.admin_access === 1,
    status: row.status,
    tenant_id: row.tenant_id ?? null,
    tenant_slug: row.tenant_slug ?? null,
    tenant_status: row.tenant_status ?? null,
  };
}

export async function loadUserById(db: D1Database, userId: string): Promise<AuthUser | null> {
  const mt = await hasMultitenancy(db);
  const sql = mt
    ? `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status, u.tenant_id,
              r.name AS role_name, r.admin_access,
              t.slug AS tenant_slug, t.status AS tenant_status
       FROM _cms_users u
       JOIN _cms_roles r ON r.id = u.role_id
       LEFT JOIN _cms_tenants t ON t.id = u.tenant_id
       WHERE u.id = ?`
    : `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status,
              r.name AS role_name, r.admin_access
       FROM _cms_users u
       JOIN _cms_roles r ON r.id = u.role_id
       WHERE u.id = ?`;

  const row = await db.prepare(sql).bind(userId).first<DbUserRow>();

  if (!row || row.status !== "active") {
    return null;
  }
  return toAuthUser(row);
}

export const attachAuth: MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> = async (
  c,
  next
) => {
  const authHeader = c.req.header("Authorization");
  let user: AuthUser | null = null;
  let apiKeyScopes: string[] | null = null;

  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) {
      const secret = await resolveJwtSecret(c.env);
      const claims = await verifyJwt<{ sub?: string }>(token, secret);
      if (claims?.sub) {
        user = await loadUserById(c.env.DB, claims.sub);
      } else if (token.startsWith("yun_k_")) {
        const tokenHash = await sha256Hex(token);
        const mt = await hasMultitenancy(c.env.DB);
        const keySql = mt
          ? `SELECT k.id AS key_id, k.scopes, k.expires_at, k.revoked_at,
                    u.id, u.email, u.first_name, u.last_name, u.role_id, u.status, u.tenant_id,
                    r.name AS role_name, r.admin_access,
                    t.slug AS tenant_slug, t.status AS tenant_status
             FROM _cms_api_keys k
             JOIN _cms_users u ON u.id = k.user_id
             JOIN _cms_roles r ON r.id = u.role_id
             LEFT JOIN _cms_tenants t ON t.id = u.tenant_id
             WHERE k.key_hash = ?`
          : `SELECT k.id AS key_id, k.scopes, k.expires_at, k.revoked_at,
                    u.id, u.email, u.first_name, u.last_name, u.role_id, u.status,
                    r.name AS role_name, r.admin_access
             FROM _cms_api_keys k
             JOIN _cms_users u ON u.id = k.user_id
             JOIN _cms_roles r ON r.id = u.role_id
             WHERE k.key_hash = ?`;
        const keyRow = await c.env.DB.prepare(keySql)
          .bind(tokenHash)
          .first<
            DbUserRow & {
              key_id: string;
              scopes: string;
              expires_at: string | null;
              revoked_at: string | null;
            }
          >();

        const notRevoked = Boolean(keyRow && !keyRow.revoked_at);
        const notExpired = Boolean(
          keyRow && (!keyRow.expires_at || new Date(keyRow.expires_at).getTime() > Date.now())
        );

        if (keyRow && notRevoked && notExpired && keyRow.status === "active") {
          user = toAuthUser(keyRow);
          try {
            const parsed = JSON.parse(keyRow.scopes);
            apiKeyScopes = Array.isArray(parsed)
              ? parsed.filter((s): s is string => typeof s === "string")
              : ["*"];
          } catch {
            apiKeyScopes = ["*"];
          }

          const touchTask = c.env.DB.prepare(
            `UPDATE _cms_api_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
          )
            .bind(keyRow.key_id)
            .run()
            .catch(() => {});
          try {
            c.executionCtx.waitUntil(touchTask);
          } catch {
            void touchTask;
          }
        }
      } else if (token.startsWith("yun_")) {
        const tokenHash = await sha256Hex(token);
        const mt = await hasMultitenancy(c.env.DB);
        const staticSql = mt
          ? `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status, u.tenant_id,
                    r.name AS role_name, r.admin_access,
                    t.slug AS tenant_slug, t.status AS tenant_status
             FROM _cms_users u
             JOIN _cms_roles r ON r.id = u.role_id
             LEFT JOIN _cms_tenants t ON t.id = u.tenant_id
             WHERE u.token_hash = ?`
          : `SELECT u.id, u.email, u.first_name, u.last_name, u.role_id, u.status,
                    r.name AS role_name, r.admin_access
             FROM _cms_users u
             JOIN _cms_roles r ON r.id = u.role_id
             WHERE u.token_hash = ?`;
        const row = await c.env.DB.prepare(staticSql)
          .bind(tokenHash)
          .first<DbUserRow>();

        if (row && row.status === "active") {
          user = toAuthUser(row);
        }
      }
    }
  }

  // Enforce tenant suspension before any route executes
  if (user && !user.admin_access && user.tenant_status === "suspended") {
    throw new HttpError(
      403,
      "TENANT_SUSPENDED",
      "This tenant workspace is currently suspended."
    );
  }

  c.set("user", user);
  c.set("apiKeyScopes", apiKeyScopes);

  // Enforce scoped API key restrictions before route handlers execute
  if (apiKeyScopes && !apiKeyScopes.includes("*")) {
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    const isReadMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
    const isRealtimeTicket = method === "POST" && path === "/api/realtime/ticket";
    const isMcpRpc = method === "POST" && path === "/api/mcp";

    if (!isReadMethod && !isRealtimeTicket && !isMcpRpc) {
      const canWrite = apiKeyScopes.includes("write");
      const isDataWritePath =
        path.startsWith("/api/items/") ||
        path.startsWith("/api/files") ||
        path.startsWith("/api/bookmarks");
      if (!canWrite || !isDataWritePath) {
        throw new HttpError(
          403,
          "INSUFFICIENT_SCOPE",
          "This API key does not have permission for this operation."
        );
      }
    }
  }

  await next();
};

export const requireAuth: MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> = async (
  c,
  next
) => {
  if (!c.get("user")) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Authentication required.");
  }
  await next();
};

export const requireAdmin: MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> = async (
  c,
  next
) => {
  const user = c.get("user");
  if (!user) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Authentication required.");
  }
  if (!user.admin_access) {
    throw new HttpError(403, "FORBIDDEN", "Administrator access is required.");
  }
  await next();
};
