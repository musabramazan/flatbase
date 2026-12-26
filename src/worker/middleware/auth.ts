import type { Context, MiddlewareHandler } from "hono";
import type { ApiKeyType, AuthUser } from "@shared/types";
import { resolveJwtSecret, sha256Hex, verifyJwt } from "../lib/crypto";
import { HttpError } from "../lib/db";
import { hasMultitenancy } from "../lib/tenants";

export type AppVariables = {
  user: AuthUser | null;
  apiKeyScopes: string[] | null;
  apiKeyType: ApiKeyType | null;
  isPreviewToken: boolean;
};

export type AppContext = Context<{ Bindings: Env; Variables: AppVariables }>;

const COLLECTION_SCOPE_RE = /^([a-zA-Z_][a-zA-Z0-9_]*):(read|create|update|delete|\*)$/;
const FORBIDDEN_SCOPE_COLLECTIONS = new Set(["_cms_secrets", "_cms_sessions", "_cms_env_secrets"]);

export function isValidApiKeyScope(scope: string): boolean {
  if (scope === "*" || scope === "read" || scope === "write" || scope === "files:upload_private") {
    return true;
  }
  const match = COLLECTION_SCOPE_RE.exec(scope);
  if (!match) return false;
  return !FORBIDDEN_SCOPE_COLLECTIONS.has(match[1]!);
}

export function hasCollectionScope(
  scopes: string[] | null,
  collection: string,
  action: "read" | "create" | "update" | "delete"
): boolean {
  if (!scopes) return true;
  if (scopes.includes("*")) return true;
  if (action === "read" && (scopes.includes("read") || scopes.includes("write"))) return true;
  if (action !== "read" && scopes.includes("write")) return true;
  if (scopes.includes(`${collection}:*`) || scopes.includes(`${collection}:${action}`)) return true;
  return false;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

const baasApiKeyColumnsCache = new WeakMap<D1Database, boolean>();

export async function hasBaasApiKeyColumns(db: D1Database): Promise<boolean> {
  const cached = baasApiKeyColumnsCache.get(db);
  if (cached !== undefined) return cached;
  const rows = await db
    .prepare(`PRAGMA table_info(_cms_api_keys)`)
    .all<{ name: string }>()
    .catch(() => null);
  const cols = new Set((rows?.results ?? []).map((r) => r.name));
  const enabled = cols.has("key_type") && cols.has("tenant_id") && cols.has("allowed_origins");
  if (enabled) baasApiKeyColumnsCache.set(db, true);
  return enabled;
}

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
  const publishableHeader =
    c.req.header("X-Flatbase-Key")?.trim() || c.req.header("X-Yunus-Key")?.trim();
  let user: AuthUser | null = null;
  let apiKeyScopes: string[] | null = null;
  let apiKeyType: ApiKeyType | null = null;
  let isPreviewToken = false;

  const isPublishablePrefix = (val: string) =>
    val.startsWith("flt_pk_") || val.startsWith("yun_pk_");
  const isSecretKeyPrefix = (val: string) =>
    val.startsWith("flt_k_") || val.startsWith("yun_k_");

  let token: string | null = null;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) token = bearer;
  } else if (publishableHeader && isPublishablePrefix(publishableHeader)) {
    token = publishableHeader;
  }

  if (token) {
    if (isPublishablePrefix(token)) {
      const hasBaasCols = await hasBaasApiKeyColumns(c.env.DB);
      if (hasBaasCols) {
        const tokenHash = await sha256Hex(token);
        const mt = await hasMultitenancy(c.env.DB);
        const pkSql = mt
          ? `SELECT k.id AS key_id, k.scopes, k.tenant_id, k.allowed_origins, k.expires_at, k.revoked_at,
                    t.id AS resolved_tenant_id, t.slug AS tenant_slug, t.status AS tenant_status
             FROM _cms_api_keys k
             LEFT JOIN _cms_tenants t ON t.id = k.tenant_id
             WHERE k.key_hash = ? AND k.key_type = 'publishable'`
          : `SELECT k.id AS key_id, k.scopes, k.tenant_id, k.allowed_origins, k.expires_at, k.revoked_at
             FROM _cms_api_keys k
             WHERE k.key_hash = ? AND k.key_type = 'publishable'`;

        const keyRow = await c.env.DB.prepare(pkSql)
          .bind(tokenHash)
          .first<{
            key_id: string;
            scopes: string;
            tenant_id: string | null;
            allowed_origins: string | null;
            expires_at: string | null;
            revoked_at: string | null;
            resolved_tenant_id?: string | null;
            tenant_slug?: string | null;
            tenant_status?: "active" | "suspended" | null;
          }>();

        const notRevoked = Boolean(keyRow && !keyRow.revoked_at);
        const notExpired = Boolean(
          keyRow && (!keyRow.expires_at || new Date(keyRow.expires_at).getTime() > Date.now())
        );
        const tenantValid = !keyRow?.tenant_id || !mt || Boolean(keyRow.resolved_tenant_id);

        if (keyRow && notRevoked && notExpired && tenantValid) {
          if (keyRow.tenant_status === "suspended") {
            throw new HttpError(
              403,
              "TENANT_SUSPENDED",
              "This tenant workspace is currently suspended."
            );
          }

          const allowedOrigins = parseJsonStringArray(keyRow.allowed_origins);
          const reqOrigin = c.req.header("Origin")?.trim();
          if (allowedOrigins.length > 0 && reqOrigin && !allowedOrigins.includes(reqOrigin)) {
            throw new HttpError(
              403,
              "ORIGIN_NOT_ALLOWED",
              "Request origin is not permitted for this publishable key."
            );
          }

          user = {
            id: `pk:${keyRow.key_id}`,
            email: "",
            first_name: null,
            last_name: null,
            role_id: "public",
            role_name: "Public",
            admin_access: false,
            status: "active",
            tenant_id: keyRow.tenant_id ?? null,
            tenant_slug: keyRow.tenant_slug ?? null,
            tenant_status: keyRow.tenant_status ?? null,
          };
          apiKeyScopes = parseJsonStringArray(keyRow.scopes);
          apiKeyType = "publishable";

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
      }
    } else {
      const secret = await resolveJwtSecret(c.env);
      const claims = await verifyJwt<{ sub?: string; typ?: string; tid?: string | null }>(
        token,
        secret
      );
      if (claims?.sub && claims.typ === "preview") {
        const baseUser = await loadUserById(c.env.DB, claims.sub);
        if (baseUser) {
          isPreviewToken = true;
          const pinnedTenantId =
            typeof claims.tid === "string" && claims.tid.trim()
              ? claims.tid.trim()
              : baseUser.tenant_id ?? null;
          user = {
            ...baseUser,
            // Preview tokens are strictly read-only and NEVER hold admin_access.
            admin_access: false,
            tenant_id: pinnedTenantId,
            scoped_tenant: Boolean(pinnedTenantId),
          };
        }
      } else if (claims?.sub && (claims.typ === undefined || claims.typ === "access")) {
        user = await loadUserById(c.env.DB, claims.sub);
      } else if (isSecretKeyPrefix(token)) {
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
          apiKeyType = "secret";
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

  // Optional X-Flatbase-Tenant / X-Flatbase-Actor (and legacy X-Yunus-*) scoped impersonation for admin/server keys
  const impersonatedTenantHeader =
    c.req.header("X-Flatbase-Tenant")?.trim() || c.req.header("X-Yunus-Tenant")?.trim();
  const impersonatedActorHeader =
    c.req.header("X-Flatbase-Actor")?.trim() || c.req.header("X-Yunus-Actor")?.trim();
  if (impersonatedTenantHeader || impersonatedActorHeader) {
    if (!user || !user.admin_access) {
      throw new HttpError(
        403,
        "FORBIDDEN",
        "X-Flatbase-Tenant and X-Flatbase-Actor headers require an admin token or admin API key."
      );
    }

    if (impersonatedTenantHeader) {
      const mt = await hasMultitenancy(c.env.DB);
      if (mt) {
        const tRow = await c.env.DB.prepare(
          `SELECT id, slug, status FROM _cms_tenants WHERE id = ? OR slug = ?`
        )
          .bind(impersonatedTenantHeader, impersonatedTenantHeader)
          .first<{ id: string; slug: string; status: "active" | "suspended" }>();
        if (!tRow) {
          throw new HttpError(
            404,
            "TENANT_NOT_FOUND",
            `Scoped tenant "${impersonatedTenantHeader}" does not exist.`
          );
        }
        if (tRow.status === "suspended") {
          throw new HttpError(
            403,
            "TENANT_SUSPENDED",
            "This tenant workspace is currently suspended."
          );
        }
        user = {
          ...user,
          tenant_id: tRow.id,
          tenant_slug: tRow.slug,
          tenant_status: tRow.status,
          scoped_tenant: true,
        };
      } else {
        user = {
          ...user,
          tenant_id: impersonatedTenantHeader,
          scoped_tenant: true,
        };
      }
    }

    if (impersonatedActorHeader) {
      const actorRow = await c.env.DB.prepare(
        `SELECT id, email, first_name, last_name FROM _cms_users WHERE id = ?`
      )
        .bind(impersonatedActorHeader)
        .first<{ id: string; email: string; first_name: string | null; last_name: string | null }>();
      if (!actorRow) {
        throw new HttpError(
          400,
          "INVALID_ACTOR",
          `X-Flatbase-Actor "${impersonatedActorHeader}" does not match an existing user.`
        );
      }
      user = {
        ...user,
        id: actorRow.id,
        email: actorRow.email,
        first_name: actorRow.first_name,
        last_name: actorRow.last_name,
      };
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
  c.set("apiKeyType", apiKeyType);
  c.set("isPreviewToken", isPreviewToken);

  // Preview tokens are strictly read-only, allowlisted to items/assets/health,
  // and cannot use tenant or actor impersonation headers.
  if (isPreviewToken) {
    if (
      c.req.header("X-Flatbase-Tenant") ||
      c.req.header("X-Yunus-Tenant") ||
      c.req.header("X-Flatbase-Actor") ||
      c.req.header("X-Yunus-Actor")
    ) {
      throw new HttpError(
        403,
        "FORBIDDEN",
        "Preview tokens cannot use tenant or actor impersonation headers."
      );
    }
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    const isReadMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
    const isAllowedPreviewPath =
      path.startsWith("/api/items/") ||
      path.startsWith("/api/assets/") ||
      path === "/api/health";
    if (!isReadMethod || !isAllowedPreviewPath) {
      throw new HttpError(
        403,
        "INSUFFICIENT_SCOPE",
        "Preview tokens are strictly read-only and limited to items and assets."
      );
    }
  }

  // Publishable keys are restricted strictly to public data/asset/realtime endpoints
  // (plus POST /api/files when explicitly granted files:upload_private)
  if (apiKeyType === "publishable") {
    const path = c.req.path;
    const method = c.req.method.toUpperCase();
    const isPrivateFileUpload =
      method === "POST" &&
      path === "/api/files" &&
      Boolean(apiKeyScopes?.includes("files:upload_private"));
    const isAllowedPublishablePath =
      isPrivateFileUpload ||
      path.startsWith("/api/items/") ||
      path.startsWith("/api/assets/") ||
      path.startsWith("/api/realtime/") ||
      path === "/api/health";
    if (!isAllowedPublishablePath) {
      throw new HttpError(
        403,
        "INSUFFICIENT_SCOPE",
        "Publishable keys can only access permitted items, assets, realtime, or private upload endpoints."
      );
    }
  }

  // Enforce scoped API key restrictions before route handlers execute
  if (apiKeyScopes && !apiKeyScopes.includes("*")) {
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    const isReadMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
    const isRealtimeTicket = method === "POST" && path === "/api/realtime/ticket";
    const isMcpRpc = method === "POST" && path === "/api/mcp";

    if (path.startsWith("/api/items/")) {
      const rawCollection = path.slice("/api/items/".length).split("/")[0] ?? "";
      const collection = decodeURIComponent(rawCollection);
      const action: "read" | "create" | "update" | "delete" =
        method === "GET" || method === "HEAD" || method === "OPTIONS"
          ? "read"
          : method === "POST"
            ? "create"
            : method === "DELETE"
              ? "delete"
              : "update";
      if (!collection || !hasCollectionScope(apiKeyScopes, collection, action)) {
        throw new HttpError(
          403,
          "INSUFFICIENT_SCOPE",
          `This API key does not have "${collection}:${action}" scope.`
        );
      }
    } else if (!isRealtimeTicket && !isMcpRpc) {
      if (isReadMethod) {
        const canGlobalRead = apiKeyScopes.includes("read") || apiKeyScopes.includes("write");
        const isPublicHealthOrAsset = path === "/api/health" || path.startsWith("/api/assets/");
        if (!canGlobalRead && !isPublicHealthOrAsset) {
          throw new HttpError(
            403,
            "INSUFFICIENT_SCOPE",
            "This API key does not have permission for this read endpoint."
          );
        }
      } else {
        const isPrivateUploadAllowed =
          method === "POST" &&
          path === "/api/files" &&
          apiKeyScopes.includes("files:upload_private");
        const canWrite = apiKeyScopes.includes("write");
        const isDataWritePath =
          path.startsWith("/api/files") || path.startsWith("/api/bookmarks");
        if (!isPrivateUploadAllowed && (!canWrite || !isDataWritePath)) {
          throw new HttpError(
            403,
            "INSUFFICIENT_SCOPE",
            "This API key does not have permission for this operation."
          );
        }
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
  if (c.get("isPreviewToken")) {
    throw new HttpError(
      403,
      "INSUFFICIENT_SCOPE",
      "Preview tokens cannot access authenticated user endpoints."
    );
  }
  if (c.get("apiKeyType") === "publishable") {
    throw new HttpError(
      403,
      "INSUFFICIENT_SCOPE",
      "Publishable keys cannot access authenticated user endpoints."
    );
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
  if (c.get("isPreviewToken") || !user.admin_access) {
    throw new HttpError(403, "FORBIDDEN", "Administrator access is required.");
  }
  await next();
};
