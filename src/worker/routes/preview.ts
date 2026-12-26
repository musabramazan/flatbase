import { Hono } from "hono";
import { z } from "zod";
import type { VisualEditorSiteConfig } from "@shared/types";
import { logActivity } from "../lib/activity";
import { resolveJwtSecret, signJwt } from "../lib/crypto";
import { HttpError } from "../lib/db";
import { enforceRateLimit } from "../lib/rate-limit";
import { hasMultitenancy } from "../lib/tenants";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const previewRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const PREVIEW_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes

function isExactHttpOrigin(raw: string): boolean {
  if (!raw || raw.includes("*")) return false;
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === raw.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

const originSchema = z
  .string()
  .trim()
  .refine(
    (val) => isExactHttpOrigin(val),
    "Allowed origins must be exact http:// or https:// origins without wildcards."
  )
  .transform((val) => new URL(val).origin);

const urlSchema = z
  .string()
  .trim()
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "Preview URL must be a valid http:// or https:// URL.");

export const visualEditorSiteSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-_]*$/i, "Site ID must be alphanumeric with hyphens or underscores."),
  name: z.string().trim().min(1).max(120),
  previewUrl: urlSchema,
  allowedOrigins: z.array(originSchema).min(1).max(20),
  pages: z
    .object({
      collection: z.string().trim().min(1).max(64),
      pathField: z.string().trim().min(1).max(64),
      titleField: z.string().trim().min(1).max(64).optional(),
      statusField: z.string().trim().min(1).max(64).optional(),
    })
    .optional(),
  quickDrawers: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(64),
        collection: z.string().trim().min(1).max(64),
        item: z.string().trim().min(1).max(128).optional(),
        fields: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
      })
    )
    .max(12)
    .optional(),
  locales: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(16),
        label: z.string().trim().min(1).max(64),
        dir: z.enum(["ltr", "rtl"]).optional(),
        mode: z.enum(["query", "pathPrefix"]).optional(),
        param: z.string().trim().min(1).max(32).optional(),
      })
    )
    .max(20)
    .optional(),
});

const putSitesPayloadSchema = z.object({
  sites: z.array(visualEditorSiteSchema).max(25),
});

const previewTokenPayloadSchema = z
  .object({
    siteId: z.string().trim().min(1).max(64).optional(),
  })
  .optional();

function parseSitesArray(raw: unknown): VisualEditorSiteConfig[] {
  if (!raw) return [];
  try {
    const val = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(val)) return [];
    const out: VisualEditorSiteConfig[] = [];
    for (const item of val) {
      const parsed = visualEditorSiteSchema.safeParse(item);
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  } catch {
    return [];
  }
}

async function hasSettingsSitesColumn(db: D1Database): Promise<boolean> {
  const rows = await db
    .prepare(`PRAGMA table_info(_cms_settings)`)
    .all<{ name: string }>()
    .catch(() => null);
  return Boolean(rows?.results?.some((r) => r.name === "visual_editor_sites"));
}

export async function loadSitesForTenantOrGlobal(
  db: D1Database,
  tenantId: string | null | undefined
): Promise<VisualEditorSiteConfig[]> {
  if (tenantId) {
    const row = await db
      .prepare(`SELECT metadata FROM _cms_tenants WHERE id = ?`)
      .bind(tenantId)
      .first<{ metadata: string | null }>()
      .catch(() => null);
    if (row?.metadata) {
      try {
        const meta = JSON.parse(row.metadata) as Record<string, unknown>;
        return parseSitesArray(meta?.visual_editor_sites);
      } catch {
        return [];
      }
    }
    return [];
  }

  if (!(await hasSettingsSitesColumn(db))) {
    return [];
  }
  const row = await db
    .prepare(`SELECT visual_editor_sites FROM _cms_settings WHERE id = 1`)
    .first<{ visual_editor_sites: string | null }>()
    .catch(() => null);
  return parseSitesArray(row?.visual_editor_sites);
}

// Short-lived cache of all registered preview origins for CORS GET/HEAD checks
let originsCache: { origins: Set<string>; expiresAt: number } | null = null;

export function clearPreviewOriginsCache(): void {
  originsCache = null;
}

export async function getRegisteredPreviewOrigins(db: D1Database): Promise<Set<string>> {
  const now = Date.now();
  if (originsCache && originsCache.expiresAt > now) {
    return originsCache.origins;
  }

  const origins = new Set<string>();
  const globalSites = await loadSitesForTenantOrGlobal(db, null);
  for (const site of globalSites) {
    for (const o of site.allowedOrigins) origins.add(o);
  }

  if (await hasMultitenancy(db)) {
    const tenantRows = await db
      .prepare(`SELECT metadata FROM _cms_tenants WHERE status = 'active'`)
      .all<{ metadata: string | null }>()
      .catch(() => null);
    for (const row of tenantRows?.results ?? []) {
      if (!row.metadata) continue;
      try {
        const meta = JSON.parse(row.metadata) as Record<string, unknown>;
        for (const site of parseSitesArray(meta?.visual_editor_sites)) {
          for (const o of site.allowedOrigins) origins.add(o);
        }
      } catch {
        // ignore invalid metadata JSON
      }
    }
  }

  originsCache = { origins, expiresAt: now + 30_000 };
  return origins;
}

/**
 * GET /api/preview/sites — Returns Visual Editor site configs scoped to the caller's
 * tenant (or global settings for single-tenant / unassigned workspaces).
 */
previewRoutes.get("/preview/sites", requireAuth, async (c) => {
  const user = c.get("user")!;
  const sites = await loadSitesForTenantOrGlobal(c.env.DB, user.tenant_id);
  return c.json({ data: sites });
});

export async function saveSitesForTenantOrGlobal(
  db: D1Database,
  tenantId: string | null | undefined,
  sites: VisualEditorSiteConfig[]
): Promise<VisualEditorSiteConfig[]> {
  const seen = new Set<string>();
  for (const site of sites) {
    if (seen.has(site.id)) {
      throw new HttpError(400, "FAILED_VALIDATION", `Duplicate site ID "${site.id}".`);
    }
    seen.add(site.id);
  }

  if (tenantId) {
    const row = await db
      .prepare(`SELECT metadata FROM _cms_tenants WHERE id = ?`)
      .bind(tenantId)
      .first<{ metadata: string | null }>();
    if (!row) {
      throw new HttpError(404, "TENANT_NOT_FOUND", "Tenant workspace not found.");
    }
    let meta: Record<string, unknown> = {};
    try {
      const parsedMeta = row.metadata ? JSON.parse(row.metadata) : {};
      if (parsedMeta && typeof parsedMeta === "object" && !Array.isArray(parsedMeta)) {
        meta = parsedMeta as Record<string, unknown>;
      }
    } catch {
      meta = {};
    }
    meta.visual_editor_sites = sites;
    await db
      .prepare(
        `UPDATE _cms_tenants
         SET metadata = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      )
      .bind(JSON.stringify(meta), tenantId)
      .run();
  } else {
    if (!(await hasSettingsSitesColumn(db))) {
      await db.prepare(`ALTER TABLE _cms_settings ADD COLUMN visual_editor_sites TEXT`).run();
    }
    await db
      .prepare(
        `UPDATE _cms_settings
         SET visual_editor_sites = ?, updated_at = datetime('now')
         WHERE id = 1`
      )
      .bind(JSON.stringify(sites))
      .run();
  }

  clearPreviewOriginsCache();
  return sites;
}

/**
 * PUT /api/preview/sites — Replaces Visual Editor site configs for the caller's
 * tenant (if tenant-scoped) or global `_cms_settings`. Admin-only.
 */
previewRoutes.put("/preview/sites", requireAuth, requireAdmin, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = putSitesPayloadSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid visual editor site configuration."
    );
  }

  const tenantId = user.tenant_id ?? null;
  await saveSitesForTenantOrGlobal(c.env.DB, tenantId, parsed.data.sites);

  await logActivity(c.env.DB, {
    action: "update",
    collection: tenantId ? "_cms_tenants" : "_cms_settings",
    item: tenantId ?? "1",
    user,
    comment: `Updated Visual Editor sites (${parsed.data.sites.length} configured)`,
  });

  return c.json({ data: parsed.data.sites });
});

/**
 * POST /api/auth/preview-token — Mints a short-lived (15 min) strictly read-only
 * JWT (`typ: "preview"`) for live draft previews over postMessage.
 */
previewRoutes.post("/auth/preview-token", requireAuth, async (c) => {
  const user = c.get("user")!;
  enforceRateLimit(c, {
    namespace: "auth:preview_token",
    max: 30,
    windowMs: 15 * 60_000,
    keySuffix: user.id,
  });

  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = previewTokenPayloadSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", "Invalid preview token request.");
  }

  const siteId = parsed.data?.siteId;
  if (siteId) {
    const sites = await loadSitesForTenantOrGlobal(c.env.DB, user.tenant_id);
    if (!sites.some((s) => s.id === siteId)) {
      throw new HttpError(404, "SITE_NOT_FOUND", `Visual Editor site "${siteId}" not found.`);
    }
  }

  const secret = await resolveJwtSecret(c.env);
  const { token, expiresAt } = await signJwt(
    {
      typ: "preview",
      sub: user.id,
      role: user.role_id,
      tid: user.tenant_id ?? null,
      ...(siteId ? { site: siteId } : {}),
    },
    secret,
    PREVIEW_TOKEN_TTL_SECONDS
  );

  return c.json({
    data: {
      token,
      expires_at: expiresAt,
      expires_in: PREVIEW_TOKEN_TTL_SECONDS,
    },
  });
});
