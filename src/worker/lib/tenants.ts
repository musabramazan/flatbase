import type { AuthUser, CollectionSchema, FilterRule } from "@shared/types";
import { HttpError } from "./db";
import { mergeFilters } from "./rbac";

const multitenancyCache = new WeakMap<D1Database, boolean>();

/**
 * Checks once per D1Database instance whether migration 0011_multitenancy.sql
 * has been applied (keeps backwards compatibility with pre-0011 test DBs).
 */
export async function hasMultitenancy(db: D1Database): Promise<boolean> {
  const cached = multitenancyCache.get(db);
  if (cached !== undefined) return cached;
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = '_cms_tenants'`)
    .first<{ ok: number }>()
    .catch(() => null);
  const enabled = Boolean(row?.ok);
  multitenancyCache.set(db, enabled);
  return enabled;
}

export function clearMultitenancyCache(db: D1Database): void {
  multitenancyCache.delete(db);
}

export function collectionHasTenantColumn(collection: CollectionSchema): boolean {
  return collection.fields.some((f) => f.name === "tenant_id");
}

/**
 * Automatically AND-merges `{ tenant_id: { _eq: "$CURRENT_TENANT" } }` for non-admin
 * users assigned to a tenant whenever the target collection has a `tenant_id` column.
 */
export function applyAutoTenantFilter(
  collection: CollectionSchema,
  user: AuthUser | null,
  existingFilter: FilterRule | null
): FilterRule | null {
  if (!user) return existingFilter;
  if (user.admin_access && !user.scoped_tenant) return existingFilter;
  if (!user.tenant_id) return existingFilter;
  if (!collectionHasTenantColumn(collection)) return existingFilter;
  return mergeFilters(existingFilter, { tenant_id: { _eq: "$CURRENT_TENANT" } });
}

/**
 * For non-admin tenant users:
 * - On create: stamps `tenant_id = user.tenant_id` (and rejects attempts to spoof another tenant).
 * - On update: rejects attempts to change `tenant_id` to a different tenant.
 */
export function enforceTenantPayload(
  collection: CollectionSchema,
  user: AuthUser | null,
  body: Record<string, unknown>,
  mode: "create" | "update"
): Record<string, unknown> {
  if (!user) return body;
  if (user.admin_access && !user.scoped_tenant) return body;
  if (!user.tenant_id) return body;
  if (!collectionHasTenantColumn(collection)) return body;

  if ("tenant_id" in body && body.tenant_id !== undefined) {
    if (body.tenant_id === null) {
      if (mode === "update") {
        throw new HttpError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Cannot detach a record from its tenant."
        );
      }
    } else if (String(body.tenant_id) !== user.tenant_id) {
      throw new HttpError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cannot assign a record to a different tenant."
      );
    }
  }

  if (mode === "create") {
    return { ...body, tenant_id: user.tenant_id };
  }
  return body;
}
