import type {
  AuthUser,
  CollectionSchema,
  CrudAction,
  FilterRule,
} from "@shared/types";
import { HttpError } from "./db";

export interface EffectivePermission {
  allowed: boolean;
  isAdmin: boolean;
  fields: "*" | string[];
  filter: FilterRule | null;
  validation: FilterRule | null;
  presets: Record<string, unknown> | null;
}

interface RawPermissionRow {
  id: string;
  policy_id: string;
  collection: string;
  action: CrudAction;
  permissions: string | null;
  validation: string | null;
  presets: string | null;
  fields: string | null;
  policy_admin_access: number;
}

function parseJsonField<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function fetchRolePoliciesAndPermissions(
  db: D1Database,
  roleId: string
): Promise<{ hasAdminPolicy: boolean; permissions: RawPermissionRow[] }> {
  const [policyRows, permRows] = await Promise.all([
    db
      .prepare(
        `SELECT p.id, p.admin_access
         FROM _cms_policies p
         JOIN _cms_role_policies rp ON rp.policy_id = p.id
         WHERE rp.role_id = ?`
      )
      .bind(roleId)
      .all<{ id: string; admin_access: number }>(),
    db
      .prepare(
        `SELECT perm.*, p.admin_access AS policy_admin_access
         FROM _cms_permissions perm
         JOIN _cms_policies p ON p.id = perm.policy_id
         JOIN _cms_role_policies rp ON rp.policy_id = p.id
         WHERE rp.role_id = ?`
      )
      .bind(roleId)
      .all<RawPermissionRow>(),
  ]);

  const hasAdminPolicy = (policyRows.results ?? []).some((p) => p.admin_access === 1);
  return {
    hasAdminPolicy,
    permissions: permRows.results ?? [],
  };
}

export async function getEffectivePermission(
  db: D1Database,
  user: AuthUser | null,
  collection: string,
  action: CrudAction
): Promise<EffectivePermission> {
  if (user?.admin_access) {
    return {
      allowed: true,
      isAdmin: true,
      fields: "*",
      filter: null,
      validation: null,
      presets: null,
    };
  }

  const roleId = user ? user.role_id : "public";
  const { hasAdminPolicy, permissions } = await fetchRolePoliciesAndPermissions(db, roleId);

  if (hasAdminPolicy && user !== null) {
    return {
      allowed: true,
      isAdmin: true,
      fields: "*",
      filter: null,
      validation: null,
      presets: null,
    };
  }

  const matching = permissions.filter(
    (p) => p.collection === collection && p.action === action
  );

  if (matching.length === 0) {
    return {
      allowed: false,
      isAdmin: false,
      fields: [],
      filter: null,
      validation: null,
      presets: null,
    };
  }

  // Merge fields
  let fields: "*" | string[] = [];
  const fieldSet = new Set<string>();
  for (const row of matching) {
    const parsedFields = parseJsonField<string[]>(row.fields);
    if (!parsedFields || parsedFields.includes("*")) {
      fields = "*";
      break;
    }
    for (const f of parsedFields) {
      fieldSet.add(f);
    }
  }
  if (fields !== "*") {
    fields = Array.from(fieldSet);
  }

  // Merge row filters: null means unrestricted; multiple filters are OR'd
  let hasUnrestrictedFilter = false;
  const rowFilters: FilterRule[] = [];
  for (const row of matching) {
    const parsed = parseJsonField<FilterRule>(row.permissions);
    if (!parsed || Object.keys(parsed).length === 0) {
      hasUnrestrictedFilter = true;
      break;
    }
    rowFilters.push(parsed);
  }
  const filter: FilterRule | null = hasUnrestrictedFilter
    ? null
    : rowFilters.length === 1
      ? rowFilters[0]!
      : { _or: rowFilters };

  // Merge write validations: AND all non-null validation rules
  const validations: FilterRule[] = [];
  for (const row of matching) {
    const parsed = parseJsonField<FilterRule>(row.validation);
    if (parsed && Object.keys(parsed).length > 0) {
      validations.push(parsed);
    }
  }
  const validation: FilterRule | null =
    validations.length === 0
      ? null
      : validations.length === 1
        ? validations[0]!
        : { _and: validations };

  // Merge presets
  let presets: Record<string, unknown> | null = null;
  for (const row of matching) {
    const parsed = parseJsonField<Record<string, unknown>>(row.presets);
    if (parsed) {
      presets = { ...(presets ?? {}), ...parsed };
    }
  }

  return {
    allowed: true,
    isAdmin: false,
    fields,
    filter,
    validation,
    presets,
  };
}

export async function assertPermission(
  db: D1Database,
  user: AuthUser | null,
  collection: string,
  action: CrudAction
): Promise<EffectivePermission> {
  const perm = await getEffectivePermission(db, user, collection, action);
  if (!perm.allowed) {
    if (!user) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Authentication required.");
    }
    throw new HttpError(
      403,
      "FORBIDDEN",
      `You do not have permission to ${action} "${collection}".`
    );
  }
  return perm;
}

export async function getReadableCollections(
  db: D1Database,
  user: AuthUser | null
): Promise<"*" | Set<string>> {
  if (user?.admin_access) return "*";
  const roleId = user ? user.role_id : "public";
  const { hasAdminPolicy, permissions } = await fetchRolePoliciesAndPermissions(db, roleId);
  if (hasAdminPolicy) return "*";

  return new Set(
    permissions.filter((p) => p.action === "read").map((p) => p.collection)
  );
}

export function mergeFilters(
  a: FilterRule | null | undefined,
  b: FilterRule | null | undefined
): FilterRule | null {
  const hasA = Boolean(a && Object.keys(a).length > 0);
  const hasB = Boolean(b && Object.keys(b).length > 0);
  if (hasA && hasB) return { _and: [a!, b!] };
  if (hasA) return a!;
  if (hasB) return b!;
  return null;
}

export function getAllowedFieldSet(
  collection: CollectionSchema,
  allowedFields: "*" | string[]
): Set<string> {
  if (allowedFields === "*") {
    return new Set(collection.fields.map((f) => f.name));
  }
  const existing = new Set(collection.fields.map((f) => f.name));
  return new Set(allowedFields.filter((f) => existing.has(f)));
}
