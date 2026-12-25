import { Hono } from "hono";
import { z } from "zod";
import type { ApiKeyType } from "@shared/types";
import { generateSecureToken, sha256Hex } from "../lib/crypto";
import { HttpError } from "../lib/db";
import { hasMultitenancy } from "../lib/tenants";
import {
  hasBaasApiKeyColumns,
  isValidApiKeyScope,
  requireAuth,
  type AppVariables,
} from "../middleware/auth";

export const apiKeyRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

function isValidOriginUrl(entry: string): boolean {
  try {
    const parsed = new URL(entry);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === entry;
  } catch {
    return false;
  }
}

const scopeSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(isValidApiKeyScope, "Invalid scope. Use '*', 'read', 'write', or '<collection>:<action>'.");

const createKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  key_type: z.enum(["secret", "publishable"]).default("secret"),
  scopes: z.array(scopeSchema).min(1).default(["*"]),
  tenant_id: z.string().trim().min(1).max(120).nullable().optional(),
  allowed_origins: z.array(z.string().trim().min(1).max(256)).max(20).nullable().optional(),
  expires_in_days: z.number().int().min(1).max(3650).nullable().optional(),
});

interface ApiKeyRow {
  id: string;
  user_id: string;
  user_email?: string;
  name: string;
  key_prefix: string;
  key_type?: ApiKeyType;
  tenant_id?: string | null;
  allowed_origins?: string | null;
  scopes: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function formatKey(row: ApiKeyRow) {
  let scopes: string[] = ["*"];
  try {
    const parsed = JSON.parse(row.scopes);
    if (Array.isArray(parsed)) scopes = parsed.filter((s): s is string => typeof s === "string");
  } catch {
    scopes = ["*"];
  }
  let allowedOrigins: string[] = [];
  if (row.allowed_origins) {
    try {
      const parsed = JSON.parse(row.allowed_origins);
      if (Array.isArray(parsed)) {
        allowedOrigins = parsed.filter((s): s is string => typeof s === "string");
      }
    } catch {
      allowedOrigins = [];
    }
  }
  const now = Date.now();
  const isExpired = Boolean(row.expires_at && new Date(row.expires_at).getTime() <= now);
  const status: "active" | "revoked" | "expired" = row.revoked_at
    ? "revoked"
    : isExpired
      ? "expired"
      : "active";

  return {
    id: row.id,
    user_id: row.user_id,
    user_email: row.user_email ?? null,
    name: row.name,
    key_prefix: row.key_prefix,
    key_type: row.key_type ?? "secret",
    tenant_id: row.tenant_id ?? null,
    allowed_origins: allowedOrigins,
    scopes,
    status,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
    created_at: row.created_at,
  };
}

apiKeyRoutes.use("*", requireAuth);

apiKeyRoutes.get("/", async (c) => {
  const user = c.get("user")!;
  const includeAll = c.req.query("all") === "1" && user.admin_access;
  const hasBaasCols = await hasBaasApiKeyColumns(c.env.DB);
  const extraCols = hasBaasCols ? ", k.key_type, k.tenant_id, k.allowed_origins" : "";

  const query = includeAll
    ? c.env.DB.prepare(
        `SELECT k.id, k.user_id, u.email AS user_email, k.name, k.key_prefix, k.scopes,
                k.expires_at, k.last_used_at, k.revoked_at, k.created_at${extraCols}
         FROM _cms_api_keys k
         JOIN _cms_users u ON u.id = k.user_id
         ORDER BY k.created_at DESC`
      )
    : c.env.DB.prepare(
        `SELECT k.id, k.user_id, u.email AS user_email, k.name, k.key_prefix, k.scopes,
                k.expires_at, k.last_used_at, k.revoked_at, k.created_at${extraCols}
         FROM _cms_api_keys k
         JOIN _cms_users u ON u.id = k.user_id
         WHERE k.user_id = ?
         ORDER BY k.created_at DESC`
      ).bind(user.id);

  const rows = await query.all<ApiKeyRow>();
  return c.json({ data: (rows.results ?? []).map(formatKey) });
});

apiKeyRoutes.post("/", async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = createKeySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid API key payload.");
  }

  const keyType: ApiKeyType = parsed.data.key_type;
  const uniqueScopes = Array.from(new Set(parsed.data.scopes));

  if (keyType === "publishable" && uniqueScopes.includes("*")) {
    throw new HttpError(
      400,
      "INVALID_PAYLOAD",
      "Publishable keys cannot use '*' scope. Specify explicit scopes such as 'read' or '<collection>:<action>'."
    );
  }

  const normalizedOrigins = parsed.data.allowed_origins
    ? Array.from(new Set(parsed.data.allowed_origins.map((o) => o.replace(/\/+$/, ""))))
    : null;
  if (normalizedOrigins) {
    for (const origin of normalizedOrigins) {
      if (!isValidOriginUrl(origin)) {
        throw new HttpError(
          400,
          "INVALID_PAYLOAD",
          `Invalid allowed_origins entry "${origin}". Expected http(s)://host[:port].`
        );
      }
    }
  }

  let resolvedTenantId: string | null = null;
  if (user.admin_access) {
    resolvedTenantId = parsed.data.tenant_id ?? null;
  } else {
    if (parsed.data.tenant_id && parsed.data.tenant_id !== user.tenant_id) {
      throw new HttpError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cannot create an API key bound to a different tenant."
      );
    }
    resolvedTenantId = user.tenant_id ?? null;
  }

  if (resolvedTenantId && (await hasMultitenancy(c.env.DB))) {
    const tenantExists = await c.env.DB.prepare(`SELECT id FROM _cms_tenants WHERE id = ?`)
      .bind(resolvedTenantId)
      .first<{ id: string }>();
    if (!tenantExists) {
      throw new HttpError(404, "TENANT_NOT_FOUND", `Tenant "${resolvedTenantId}" not found.`);
    }
  }

  const hasBaasCols = await hasBaasApiKeyColumns(c.env.DB);
  const id = crypto.randomUUID();
  const prefix = keyType === "publishable" ? "flt_pk_" : "flt_k_";
  const plaintext = `${prefix}${generateSecureToken(24)}`;
  const keyPrefix = plaintext.slice(0, 14);
  const keyHash = await sha256Hex(plaintext);
  const expiresAt =
    parsed.data.expires_in_days != null
      ? new Date(Date.now() + parsed.data.expires_in_days * 86_400_000).toISOString()
      : null;

  if (hasBaasCols) {
    await c.env.DB.prepare(
      `INSERT INTO _cms_api_keys
         (id, user_id, name, key_prefix, key_hash, key_type, tenant_id, allowed_origins, scopes, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        user.id,
        parsed.data.name,
        keyPrefix,
        keyHash,
        keyType,
        resolvedTenantId,
        normalizedOrigins ? JSON.stringify(normalizedOrigins) : null,
        JSON.stringify(uniqueScopes),
        expiresAt
      )
      .run();
  } else {
    if (keyType === "publishable") {
      throw new HttpError(500, "MIGRATION_REQUIRED", "Run migration 0002_baas_primitives.sql to use publishable keys.");
    }
    await c.env.DB.prepare(
      `INSERT INTO _cms_api_keys (id, user_id, name, key_prefix, key_hash, scopes, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, user.id, parsed.data.name, keyPrefix, keyHash, JSON.stringify(uniqueScopes), expiresAt)
      .run();
  }

  const extraCols = hasBaasCols ? ", k.key_type, k.tenant_id, k.allowed_origins" : "";
  const created = await c.env.DB.prepare(
    `SELECT k.id, k.user_id, u.email AS user_email, k.name, k.key_prefix, k.scopes,
            k.expires_at, k.last_used_at, k.revoked_at, k.created_at${extraCols}
     FROM _cms_api_keys k
     JOIN _cms_users u ON u.id = k.user_id
     WHERE k.id = ?`
  )
    .bind(id)
    .first<ApiKeyRow>();

  return c.json(
    {
      data: {
        ...(created ? formatKey(created) : { id, name: parsed.data.name, key_prefix: keyPrefix, key_type: keyType }),
        token: plaintext,
      },
    },
    201
  );
});

apiKeyRoutes.delete("/:id", async (c) => {
  const user = c.get("user")!;
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare(
    `SELECT id, user_id, revoked_at FROM _cms_api_keys WHERE id = ?`
  )
    .bind(id)
    .first<{ id: string; user_id: string; revoked_at: string | null }>();

  if (!existing) {
    throw new HttpError(404, "KEY_NOT_FOUND", "API key not found.");
  }
  if (existing.user_id !== user.id && !user.admin_access) {
    throw new HttpError(403, "FORBIDDEN", "You can only revoke your own API keys.");
  }

  await c.env.DB.prepare(
    `UPDATE _cms_api_keys SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
  )
    .bind(id)
    .run();

  return c.body(null, 204);
});
