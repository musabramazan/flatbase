import type {
  CollectionSchema,
  FieldMeta,
  FilterRule,
  SchemaSnapshot,
} from "@shared/types";
import {
  assertFields,
  coerceFieldValue,
  HttpError,
  hydrateFieldValue,
  mapSqliteError,
} from "./db";
import {
  compileFilter,
  compileUserFilterWithRbac,
  evaluateFilterRule,
  findRelationForKey,
  type QueryContext,
  resolveDynamicValue,
} from "./query";
import {
  assertPermission,
  getAllowedFieldSet,
  getEffectivePermission,
  mergeFilters,
} from "./rbac";
import { quoteIdent } from "./schema";
import { applyAutoTenantFilter, enforceTenantPayload } from "./tenants";

export interface FieldTree {
  includeAllScalars: boolean;
  scalars: Set<string>;
  relations: Record<string, FieldTree>;
}

const MAX_HYDRATION_DEPTH = 4;
const SQLITE_IN_CHUNK = 80;

function createEmptyTree(): FieldTree {
  return {
    includeAllScalars: false,
    scalars: new Set<string>(),
    relations: {},
  };
}

export function parseFieldsParam(rawFields: string | undefined): FieldTree {
  const root = createEmptyTree();
  if (!rawFields || rawFields.trim() === "") {
    root.includeAllScalars = true;
    return root;
  }

  const paths = rawFields
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (paths.length === 0) {
    root.includeAllScalars = true;
    return root;
  }

  for (const path of paths) {
    const segments = path.split(".").map((s) => s.trim()).filter(Boolean);
    if (segments.length === 0) continue;

    let current = root;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const isLast = i === segments.length - 1;
      if (seg === "*") {
        current.includeAllScalars = true;
        break;
      }
      if (isLast) {
        current.scalars.add(seg);
      } else {
        if (!current.relations[seg]) {
          current.relations[seg] = createEmptyTree();
        }
        current = current.relations[seg]!;
      }
    }
  }

  return root;
}

function resolveTreeAgainstCollection(
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  tree: FieldTree,
  allowedFields: "*" | string[]
): {
  selectCols: string[];
  outputCols: Set<string>;
  normalizedRelations: Record<string, FieldTree>;
} {
  const colNames = new Set(collection.fields.map((f) => f.name));
  const allowedSet = getAllowedFieldSet(collection, allowedFields);

  const normalizedRelations: Record<string, FieldTree> = { ...tree.relations };
  const outputCols = new Set<string>();

  if (tree.includeAllScalars) {
    for (const field of collection.fields) {
      if (allowedSet.has(field.name)) {
        outputCols.add(field.name);
      }
    }
  }

  for (const scalar of tree.scalars) {
    if (colNames.has(scalar)) {
      if (allowedSet.has(scalar)) {
        outputCols.add(scalar);
      }
    } else {
      const rel = findRelationForKey(schema, collection, scalar);
      if (rel) {
        if (!normalizedRelations[scalar]) {
          normalizedRelations[scalar] = {
            includeAllScalars: true,
            scalars: new Set(),
            relations: {},
          };
        }
      } else {
        throw new HttpError(
          400,
          "INVALID_FIELD",
          `Field "${scalar}" does not exist on collection "${collection.collection}".`
        );
      }
    }
  }

  const selectSet = new Set<string>(outputCols);

  for (const relKey of Object.keys(normalizedRelations)) {
    const relInfo = findRelationForKey(schema, collection, relKey);
    if (!relInfo) {
      throw new HttpError(
        400,
        "INVALID_FIELD",
        `Relation "${relKey}" does not exist on collection "${collection.collection}".`
      );
    }
    if (relInfo.kind === "m2o") {
      if (allowedSet.has(relInfo.relation.manyField)) {
        selectSet.add(relInfo.relation.manyField);
      }
    } else if (collection.primaryKey) {
      selectSet.add(collection.primaryKey);
    }
  }

  if (selectSet.size === 0 && collection.primaryKey && allowedSet.has(collection.primaryKey)) {
    selectSet.add(collection.primaryKey);
  }

  return {
    selectCols: Array.from(selectSet),
    outputCols,
    normalizedRelations,
  };
}

export function buildSelectClause(
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  tree: FieldTree,
  allowedFields: "*" | string[],
  tableAlias = "t0"
): {
  selectSql: string;
  outputCols: Set<string>;
  normalizedRelations: Record<string, FieldTree>;
} {
  const { selectCols, outputCols, normalizedRelations } = resolveTreeAgainstCollection(
    schema,
    collection,
    tree,
    allowedFields
  );

  const selectSql =
    selectCols.length > 0
      ? selectCols.map((c) => `${quoteIdent(tableAlias)}.${quoteIdent(c)}`).join(", ")
      : "1 AS _empty";

  return { selectSql, outputCols, normalizedRelations };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export async function hydrateRows(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  rows: Record<string, unknown>[],
  tree: FieldTree,
  allowedFields: "*" | string[],
  ctx: QueryContext,
  depth = 0
): Promise<Record<string, unknown>[]> {
  if (rows.length === 0) return [];

  const { outputCols, normalizedRelations } = resolveTreeAgainstCollection(
    schema,
    collection,
    tree,
    allowedFields
  );

  // Start with permitted output scalar columns, hydrating booleans & JSON
  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));
  const hydrated: Record<string, unknown>[] = rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of outputCols) {
      out[col] = hydrateFieldValue(fieldMap.get(col), row[col]);
    }
    return out;
  });

  if (depth >= MAX_HYDRATION_DEPTH) {
    return hydrated;
  }

  for (const [relKey, subTree] of Object.entries(normalizedRelations)) {
    const relInfo = findRelationForKey(schema, collection, relKey);
    if (!relInfo) continue;

    const targetCollection = relInfo.targetCollection;
    const targetPerm = await getEffectivePermission(
      db,
      ctx.user,
      targetCollection.collection,
      "read"
    );

    if (!targetPerm.allowed) {
      for (const out of hydrated) {
        out[relKey] = relInfo.kind === "m2o" ? null : [];
      }
      continue;
    }

    const targetSelect = buildSelectClause(
      schema,
      targetCollection,
      subTree,
      targetPerm.fields,
      "t0"
    );

    if (relInfo.kind === "m2o") {
      const fkCol = relInfo.relation.manyField;
      const targetPk = relInfo.relation.onePrimaryKey;

      // Ensure targetPk is fetched for matching even if caller didn't request it
      const selectColsSet = new Set<string>(
        resolveTreeAgainstCollection(schema, targetCollection, subTree, targetPerm.fields).selectCols
      );
      selectColsSet.add(targetPk);
      const selectList = Array.from(selectColsSet)
        .map((c) => `${quoteIdent("t0")}.${quoteIdent(c)}`)
        .join(", ");

      const fkValues = Array.from(
        new Set(
          rows
            .map((r) => r[fkCol])
            .filter((v) => v !== null && v !== undefined)
        )
      );

      const lookup = new Map<string, Record<string, unknown>>();
      if (fkValues.length > 0) {
        const effectiveTargetFilter = applyAutoTenantFilter(targetCollection, ctx.user, targetPerm.filter);
        const rbacWhere = compileFilter(schema, targetCollection, effectiveTargetFilter, ctx, "t0");
        const targetRowsRaw: Record<string, unknown>[] = [];

        for (const chunk of chunkArray(fkValues, SQLITE_IN_CHUNK)) {
          const placeholders = chunk.map(() => "?").join(", ");
          const whereSql = rbacWhere.sql
            ? `${quoteIdent("t0")}.${quoteIdent(targetPk)} IN (${placeholders}) AND (${rbacWhere.sql})`
            : `${quoteIdent("t0")}.${quoteIdent(targetPk)} IN (${placeholders})`;

          const res = await db
            .prepare(
              `SELECT ${selectList} FROM ${quoteIdent(targetCollection.collection)} AS "t0" WHERE ${whereSql}`
            )
            .bind(...chunk, ...rbacWhere.bindings)
            .all<Record<string, unknown>>();
          targetRowsRaw.push(...(res.results ?? []));
        }

        const hydratedTargets = await hydrateRows(
          db,
          schema,
          targetCollection,
          targetRowsRaw,
          subTree,
          targetPerm.fields,
          ctx,
          depth + 1
        );

        targetRowsRaw.forEach((rawRow, idx) => {
          const key = rawRow[targetPk];
          if (key !== null && key !== undefined) {
            lookup.set(String(key), hydratedTargets[idx]!);
          }
        });
      }

      rows.forEach((rawRow, idx) => {
        const fkVal = rawRow[fkCol];
        hydrated[idx]![relKey] =
          fkVal !== null && fkVal !== undefined ? lookup.get(String(fkVal)) ?? null : null;
      });
    } else {
      // O2M
      const parentPk = relInfo.relation.onePrimaryKey;
      const childFk = relInfo.relation.manyField;
      const targetAllowed = getAllowedFieldSet(targetCollection, targetPerm.fields);

      if (!targetAllowed.has(childFk)) {
        for (const out of hydrated) {
          out[relKey] = [];
        }
        continue;
      }

      const selectColsSet = new Set<string>(
        resolveTreeAgainstCollection(schema, targetCollection, subTree, targetPerm.fields).selectCols
      );
      selectColsSet.add(childFk);
      const selectList = Array.from(selectColsSet)
        .map((c) => `${quoteIdent("t0")}.${quoteIdent(c)}`)
        .join(", ");

      const parentIds = Array.from(
        new Set(
          rows
            .map((r) => r[parentPk])
            .filter((v) => v !== null && v !== undefined)
        )
      );

      const grouped = new Map<string, Record<string, unknown>[]>();
      if (parentIds.length > 0) {
        const effectiveTargetFilter = applyAutoTenantFilter(targetCollection, ctx.user, targetPerm.filter);
        const rbacWhere = compileFilter(schema, targetCollection, effectiveTargetFilter, ctx, "t0");
        const childRowsRaw: Record<string, unknown>[] = [];

        for (const chunk of chunkArray(parentIds, SQLITE_IN_CHUNK)) {
          const placeholders = chunk.map(() => "?").join(", ");
          const whereSql = rbacWhere.sql
            ? `${quoteIdent("t0")}.${quoteIdent(childFk)} IN (${placeholders}) AND (${rbacWhere.sql})`
            : `${quoteIdent("t0")}.${quoteIdent(childFk)} IN (${placeholders})`;

          const res = await db
            .prepare(
              `SELECT ${selectList} FROM ${quoteIdent(targetCollection.collection)} AS "t0" WHERE ${whereSql}`
            )
            .bind(...chunk, ...rbacWhere.bindings)
            .all<Record<string, unknown>>();
          childRowsRaw.push(...(res.results ?? []));
        }

        const hydratedChildren = await hydrateRows(
          db,
          schema,
          targetCollection,
          childRowsRaw,
          subTree,
          targetPerm.fields,
          ctx,
          depth + 1
        );

        childRowsRaw.forEach((rawRow, idx) => {
          const fkVal = rawRow[childFk];
          if (fkVal !== null && fkVal !== undefined) {
            const key = String(fkVal);
            const list = grouped.get(key) ?? [];
            list.push(hydratedChildren[idx]!);
            grouped.set(key, list);
          }
        });
      }

      rows.forEach((rawRow, idx) => {
        const pkVal = rawRow[parentPk];
        hydrated[idx]![relKey] =
          pkVal !== null && pkVal !== undefined ? grouped.get(String(pkVal)) ?? [] : [];
      });
    }

    // Keep reference to targetSelect so TS doesn't complain about unused local
    void targetSelect;
  }

  return hydrated;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateFieldsForWrite(
  collection: CollectionSchema,
  payload: Record<string, unknown>,
  mode: "create" | "update"
): void {
  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));

  if (mode === "create") {
    for (const field of collection.fields) {
      if (!field.required || field.isAutoIncrement || field.defaultValue !== null) continue;
      const val = payload[field.name];
      if (val === undefined || val === null) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" is required on "${collection.collection}".`
        );
      }
    }
  }

  for (const [key, rawVal] of Object.entries(payload)) {
    const field = fieldMap.get(key);
    const rules = field?.validation;
    if (!field || !rules || rawVal === undefined || rawVal === null) continue;

    if (rules.enum && rules.enum.length > 0) {
      if (!rules.enum.includes(rawVal as string | number)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be one of: ${rules.enum.join(", ")}.`
        );
      }
    }

    if (typeof rawVal === "string") {
      if (rules.format === "email" && !EMAIL_RE.test(rawVal)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be a valid email address.`
        );
      }
      if (rules.format === "uuid" && !UUID_RE.test(rawVal)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be a valid UUID.`
        );
      }
      if (rules.format === "url") {
        let ok = false;
        try {
          const parsed = new URL(rawVal);
          ok = parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          ok = false;
        }
        if (!ok) {
          throw new HttpError(
            400,
            "FAILED_VALIDATION",
            `Field "${field.name}" must be a valid http(s) URL.`
          );
        }
      }
      if (rules.minLength !== undefined && rawVal.length < rules.minLength) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be at least ${rules.minLength} characters.`
        );
      }
      if (rules.maxLength !== undefined && rawVal.length > rules.maxLength) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be at most ${rules.maxLength} characters.`
        );
      }
      if (rules.pattern !== undefined && rules.pattern.length <= 200) {
        let re: RegExp;
        try {
          re = new RegExp(rules.pattern);
        } catch {
          throw new HttpError(
            400,
            "FAILED_VALIDATION",
            `Field "${field.name}" has an invalid validation pattern.`
          );
        }
        if (!re.test(rawVal)) {
          throw new HttpError(
            400,
            "FAILED_VALIDATION",
            `Field "${field.name}" does not match the required pattern.`
          );
        }
      }
    }

    if (rules.min !== undefined || rules.max !== undefined) {
      const num = typeof rawVal === "number" ? rawVal : Number(rawVal);
      if (!Number.isFinite(num)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be a valid number.`
        );
      }
      if (rules.min !== undefined && num < rules.min) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be >= ${rules.min}.`
        );
      }
      if (rules.max !== undefined && num > rules.max) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${field.name}" must be <= ${rules.max}.`
        );
      }
    }
  }
}

export async function insertItemWithRbac(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  rawBody: Record<string, unknown>,
  ctx: QueryContext
): Promise<Record<string, unknown>> {
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collection.collection}" is read-only.`);
  }

  const perm = await assertPermission(db, ctx.user, collection.collection, "create");
  const allowedSet = getAllowedFieldSet(collection, perm.fields);

  const scalarBody: Record<string, unknown> = {};
  const nestedO2m: Array<{
    relInfo: Extract<ReturnType<typeof findRelationForKey>, { kind: "o2m" }>;
    payload: unknown;
  }> = [];

  for (const [key, val] of Object.entries(rawBody)) {
    const field = collection.fields.find((f) => f.name === key);
    if (field) {
      if (!allowedSet.has(key)) {
        throw new HttpError(403, "FORBIDDEN", `You do not have permission to set field "${key}".`);
      }
      if (field.isAutoIncrement && (val === null || val === undefined || val === "")) {
        continue;
      }

      const relInfo = findRelationForKey(schema, collection, key);
      if (relInfo && relInfo.kind === "m2o" && isPlainObject(val)) {
        const parentPk = await upsertNestedM2O(
          db,
          schema,
          relInfo.targetCollection,
          val,
          ctx
        );
        scalarBody[key] = parentPk;
      } else {
        scalarBody[key] = val;
      }
      continue;
    }

    const relInfo = findRelationForKey(schema, collection, key);
    if (relInfo && relInfo.kind === "o2m") {
      nestedO2m.push({ relInfo, payload: val });
      continue;
    }

    throw new HttpError(
      400,
      "INVALID_FIELD",
      `Field "${key}" does not exist on collection "${collection.collection}".`
    );
  }

  // Apply RBAC presets (cannot be bypassed by user input)
  if (perm.presets) {
    const resolvedPresets = resolveDynamicValue(perm.presets, ctx) as Record<string, unknown>;
    for (const [k, v] of Object.entries(resolvedPresets)) {
      if (collection.fields.some((f) => f.name === k)) {
        scalarBody[k] = v;
      }
    }
  }

  // Auto-generate UUID primary key when PK is a non-autoincrement string and omitted
  if (collection.primaryKey) {
    const pkField = collection.fields.find((f) => f.name === collection.primaryKey);
    if (
      pkField &&
      !pkField.isAutoIncrement &&
      (pkField.dataType === "string" || pkField.dataType === "text") &&
      (scalarBody[pkField.name] === undefined ||
        scalarBody[pkField.name] === null ||
        scalarBody[pkField.name] === "")
    ) {
      scalarBody[pkField.name] = crypto.randomUUID();
    }
  }

  // Enforce automatic tenant_id stamping / anti-spoofing before validation & insert
  const enforcedScalarBody = enforceTenantPayload(collection, ctx.user, scalarBody, "create");
  Object.assign(scalarBody, enforcedScalarBody);

  // Validate against RBAC validation rule
  if (perm.validation && !evaluateFilterRule(perm.validation, scalarBody, ctx)) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      `Payload failed access validation rules on "${collection.collection}".`
    );
  }

  // Enforce field-level required & validation rules from _cms_fields
  validateFieldsForWrite(collection, scalarBody, "create");

  const columns: string[] = [];
  const values: unknown[] = [];
  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));

  for (const [key, rawVal] of Object.entries(scalarBody)) {
    const field = fieldMap.get(key);
    if (!field) continue;
    const coerced = coerceFieldValue(field, rawVal);
    if (coerced === undefined) continue;
    columns.push(quoteIdent(field.name));
    values.push(coerced);
  }

  const qTable = quoteIdent(collection.collection);
  const sql =
    columns.length > 0
      ? `INSERT INTO ${qTable} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) RETURNING *`
      : `INSERT INTO ${qTable} DEFAULT VALUES RETURNING *`;

  let created: Record<string, unknown> | null = null;
  try {
    created = await db.prepare(sql).bind(...values).first<Record<string, unknown>>();
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  if (!created) {
    throw new HttpError(500, "INTERNAL_SERVER_ERROR", "Insert did not return a record.");
  }

  if (nestedO2m.length > 0 && collection.primaryKey) {
    const parentPk = created[collection.primaryKey];
    for (const entry of nestedO2m) {
      await applyNestedO2M(
        db,
        schema,
        entry.relInfo.targetCollection,
        entry.relInfo.relation.manyField,
        parentPk,
        entry.payload,
        ctx
      );
    }
  }

  return created;
}

export async function updateItemWithRbac(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  pkValue: string | number,
  rawBody: Record<string, unknown>,
  ctx: QueryContext
): Promise<Record<string, unknown>> {
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collection.collection}" is read-only.`);
  }
  if (!collection.primaryKey) {
    throw new HttpError(
      400,
      "MISSING_PRIMARY_KEY",
      `Collection "${collection.collection}" has no primary key.`
    );
  }

  const perm = await assertPermission(db, ctx.user, collection.collection, "update");
  const allowedSet = getAllowedFieldSet(collection, perm.fields);
  const pkName = collection.primaryKey;

  // Enforce tenant_id anti-spoofing on update
  enforceTenantPayload(collection, ctx.user, rawBody, "update");

  // Verify row exists and matches RBAC row filter (+ automatic tenant isolation) before applying nested writes
  const effectiveFilter = applyAutoTenantFilter(collection, ctx.user, perm.filter);
  const policyWhere = compileFilter(schema, collection, effectiveFilter, ctx, "t0");
  const checkSql = policyWhere.sql
    ? `SELECT * FROM ${quoteIdent(collection.collection)} AS "t0" WHERE "t0".${quoteIdent(pkName)} = ? AND (${policyWhere.sql})`
    : `SELECT * FROM ${quoteIdent(collection.collection)} AS "t0" WHERE "t0".${quoteIdent(pkName)} = ?`;
  const existingRow = await db
    .prepare(checkSql)
    .bind(pkValue, ...policyWhere.bindings)
    .first<Record<string, unknown>>();

  if (!existingRow) {
    throw new HttpError(
      404,
      "ITEM_NOT_FOUND",
      `Item "${String(pkValue)}" not found in "${collection.collection}".`
    );
  }

  const scalarBody: Record<string, unknown> = {};
  const nestedO2m: Array<{
    relInfo: Extract<ReturnType<typeof findRelationForKey>, { kind: "o2m" }>;
    payload: unknown;
  }> = [];

  for (const [key, val] of Object.entries(rawBody)) {
    const field = collection.fields.find((f) => f.name === key);
    if (field) {
      if (field.isPrimaryKey) continue;
      if (!allowedSet.has(key)) {
        throw new HttpError(403, "FORBIDDEN", `You do not have permission to update field "${key}".`);
      }

      const relInfo = findRelationForKey(schema, collection, key);
      if (relInfo && relInfo.kind === "m2o" && isPlainObject(val)) {
        const parentPk = await upsertNestedM2O(
          db,
          schema,
          relInfo.targetCollection,
          val,
          ctx
        );
        scalarBody[key] = parentPk;
      } else {
        scalarBody[key] = val;
      }
      continue;
    }

    const relInfo = findRelationForKey(schema, collection, key);
    if (relInfo && relInfo.kind === "o2m") {
      nestedO2m.push({ relInfo, payload: val });
      continue;
    }

    throw new HttpError(
      400,
      "INVALID_FIELD",
      `Field "${key}" does not exist on collection "${collection.collection}".`
    );
  }

  if (perm.presets) {
    const resolvedPresets = resolveDynamicValue(perm.presets, ctx) as Record<string, unknown>;
    for (const [k, v] of Object.entries(resolvedPresets)) {
      if (collection.fields.some((f) => f.name === k)) {
        scalarBody[k] = v;
      }
    }
  }

  const mergedForValidation = { ...existingRow, ...scalarBody };
  if (perm.validation && !evaluateFilterRule(perm.validation, mergedForValidation, ctx)) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      `Update payload failed access validation rules on "${collection.collection}".`
    );
  }

  // Enforce field-level validation rules on present updated fields
  validateFieldsForWrite(collection, scalarBody, "update");

  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));
  const assignments: string[] = [];
  const values: unknown[] = [];

  for (const [key, rawVal] of Object.entries(scalarBody)) {
    const field = fieldMap.get(key);
    if (!field || field.isPrimaryKey) continue;
    const coerced = coerceFieldValue(field, rawVal);
    if (coerced === undefined) continue;
    assignments.push(`${quoteIdent(field.name)} = ?`);
    values.push(coerced);
  }

  const hasUpdatedAt =
    fieldMap.has("updated_at") && !Object.prototype.hasOwnProperty.call(scalarBody, "updated_at");
  if (hasUpdatedAt && assignments.length > 0) {
    assignments.push(`${quoteIdent("updated_at")} = datetime('now')`);
  }

  let updated = existingRow;
  if (assignments.length > 0) {
    try {
      const row = await db
        .prepare(
          `UPDATE ${quoteIdent(collection.collection)}
           SET ${assignments.join(", ")}
           WHERE ${quoteIdent(pkName)} = ?
           RETURNING *`
        )
        .bind(...values, pkValue)
        .first<Record<string, unknown>>();
      if (!row) {
        throw new HttpError(
          404,
          "ITEM_NOT_FOUND",
          `Item "${String(pkValue)}" not found in "${collection.collection}".`
        );
      }
      updated = row;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const mapped = mapSqliteError(err);
      if (mapped) throw mapped;
      throw err;
    }
  } else if (nestedO2m.length === 0) {
    throw new HttpError(400, "INVALID_PAYLOAD", "No updatable fields provided.");
  }

  for (const entry of nestedO2m) {
    await applyNestedO2M(
      db,
      schema,
      entry.relInfo.targetCollection,
      entry.relInfo.relation.manyField,
      pkValue,
      entry.payload,
      ctx
    );
  }

  return updated;
}

async function upsertNestedM2O(
  db: D1Database,
  schema: SchemaSnapshot,
  targetCollection: CollectionSchema,
  payload: Record<string, unknown>,
  ctx: QueryContext
): Promise<unknown> {
  const pkName = targetCollection.primaryKey;
  if (pkName && payload[pkName] !== undefined && payload[pkName] !== null) {
    const pkVal = payload[pkName] as string | number;
    const hasExtraFields = Object.keys(payload).some((k) => k !== pkName);
    if (hasExtraFields) {
      const updated = await updateItemWithRbac(db, schema, targetCollection, pkVal, payload, ctx);
      return updated[pkName];
    }
    return pkVal;
  }

  const created = await insertItemWithRbac(db, schema, targetCollection, payload, ctx);
  return pkName ? created[pkName] : null;
}

async function applyNestedO2M(
  db: D1Database,
  schema: SchemaSnapshot,
  childCollection: CollectionSchema,
  childFkField: string,
  parentPk: unknown,
  payload: unknown,
  ctx: QueryContext
): Promise<void> {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (!isPlainObject(item)) {
        throw new HttpError(400, "INVALID_PAYLOAD", `Nested items must be JSON objects.`);
      }
      await insertItemWithRbac(
        db,
        schema,
        childCollection,
        { ...item, [childFkField]: parentPk },
        ctx
      );
    }
    return;
  }

  if (!isPlainObject(payload)) {
    throw new HttpError(
      400,
      "INVALID_PAYLOAD",
      `Nested O2M payload for "${childCollection.collection}" must be an array or { create, update, delete }.`
    );
  }

  if (Array.isArray(payload.create)) {
    for (const item of payload.create) {
      if (!isPlainObject(item)) continue;
      await insertItemWithRbac(
        db,
        schema,
        childCollection,
        { ...item, [childFkField]: parentPk },
        ctx
      );
    }
  }

  if (Array.isArray(payload.update)) {
    const childPk = childCollection.primaryKey;
    if (!childPk) {
      throw new HttpError(400, "MISSING_PRIMARY_KEY", `Child collection has no primary key.`);
    }
    for (const item of payload.update) {
      if (!isPlainObject(item) || item[childPk] === undefined) continue;
      await updateItemWithRbac(
        db,
        schema,
        childCollection,
        item[childPk] as string | number,
        item,
        ctx
      );
    }
  }

  if (Array.isArray(payload.delete) && payload.delete.length > 0) {
    const childPk = childCollection.primaryKey;
    if (!childPk) {
      throw new HttpError(400, "MISSING_PRIMARY_KEY", `Child collection has no primary key.`);
    }
    const delPerm = await assertPermission(db, ctx.user, childCollection.collection, "delete");
    const policyWhere = compileFilter(
      schema,
      childCollection,
      mergeFilters(delPerm.filter, { [childFkField]: { _eq: parentPk } }),
      ctx,
      childCollection.collection
    );
    const [pkField] = assertFields(childCollection, [childPk]);
    for (const rawId of payload.delete) {
      const coercedId = coerceFieldValue(pkField!, rawId);
      const whereSql = policyWhere.sql
        ? `${quoteIdent(childPk)} = ? AND (${policyWhere.sql})`
        : `${quoteIdent(childPk)} = ?`;
      await db
        .prepare(
          `DELETE FROM ${quoteIdent(childCollection.collection)} WHERE ${whereSql}`
        )
        .bind(coercedId, ...policyWhere.bindings)
        .run();
    }
  }
}

export interface PreparedBatchOp {
  statement: D1PreparedStatement;
  sql: string;
  writtenBody: Record<string, unknown>;
}

/**
 * Prepares a scalar INSERT statement with full RBAC, UUID auto-generation,
 * tenant isolation, presets, validation, and type coercion — suitable for
 * atomic D1 DB.batch() execution.
 */
export async function prepareScalarInsertWithRbac(
  db: D1Database,
  collection: CollectionSchema,
  rawBody: Record<string, unknown>,
  ctx: QueryContext
): Promise<PreparedBatchOp> {
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collection.collection}" is read-only.`);
  }

  const perm = await assertPermission(db, ctx.user, collection.collection, "create");
  const allowedSet = getAllowedFieldSet(collection, perm.fields);
  const scalarBody: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(rawBody)) {
    const field = collection.fields.find((f) => f.name === key);
    if (!field) {
      throw new HttpError(
        400,
        "INVALID_FIELD",
        `Field "${key}" does not exist on collection "${collection.collection}" (nested relational writes are not supported in atomic batch ops).`
      );
    }
    if (!allowedSet.has(key)) {
      throw new HttpError(403, "FORBIDDEN", `You do not have permission to set field "${key}".`);
    }
    if (field.isAutoIncrement && (val === null || val === undefined || val === "")) {
      continue;
    }
    scalarBody[key] = val;
  }

  if (perm.presets) {
    const resolvedPresets = resolveDynamicValue(perm.presets, ctx) as Record<string, unknown>;
    for (const [k, v] of Object.entries(resolvedPresets)) {
      if (collection.fields.some((f) => f.name === k)) {
        scalarBody[k] = v;
      }
    }
  }

  if (collection.primaryKey) {
    const pkField = collection.fields.find((f) => f.name === collection.primaryKey);
    if (
      pkField &&
      !pkField.isAutoIncrement &&
      (pkField.dataType === "string" || pkField.dataType === "text") &&
      (scalarBody[pkField.name] === undefined ||
        scalarBody[pkField.name] === null ||
        scalarBody[pkField.name] === "")
    ) {
      scalarBody[pkField.name] = crypto.randomUUID();
    }
  }

  const enforcedScalarBody = enforceTenantPayload(collection, ctx.user, scalarBody, "create");
  Object.assign(scalarBody, enforcedScalarBody);

  if (perm.validation && !evaluateFilterRule(perm.validation, scalarBody, ctx)) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      `Payload failed access validation rules on "${collection.collection}".`
    );
  }

  validateFieldsForWrite(collection, scalarBody, "create");

  const columns: string[] = [];
  const values: unknown[] = [];
  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));

  for (const [key, rawVal] of Object.entries(scalarBody)) {
    const field = fieldMap.get(key);
    if (!field) continue;
    const coerced = coerceFieldValue(field, rawVal);
    if (coerced === undefined) continue;
    columns.push(quoteIdent(field.name));
    values.push(coerced);
  }

  const qTable = quoteIdent(collection.collection);
  const sql =
    columns.length > 0
      ? `INSERT INTO ${qTable} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) RETURNING *`
      : `INSERT INTO ${qTable} DEFAULT VALUES RETURNING *`;

  return {
    statement: db.prepare(sql).bind(...values),
    sql,
    writtenBody: scalarBody,
  };
}

export interface ScalarUpdateOptions {
  increment?: Record<string, number>;
  where?: FilterRule;
}

/**
 * Prepares a scalar UPDATE statement with full RBAC, row-filter & tenant verification,
 * optional atomic numeric increments, optional conditional `where` guards,
 * presets, validation, and type coercion — suitable for atomic D1 DB.batch() execution.
 */
export async function prepareScalarUpdateWithRbac(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  pkValue: string | number,
  rawBody: Record<string, unknown>,
  ctx: QueryContext,
  options?: ScalarUpdateOptions
): Promise<PreparedBatchOp> {
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collection.collection}" is read-only.`);
  }
  if (!collection.primaryKey) {
    throw new HttpError(
      400,
      "MISSING_PRIMARY_KEY",
      `Collection "${collection.collection}" has no primary key.`
    );
  }

  const perm = await assertPermission(db, ctx.user, collection.collection, "update");
  const allowedSet = getAllowedFieldSet(collection, perm.fields);
  const pkName = collection.primaryKey;

  enforceTenantPayload(collection, ctx.user, rawBody, "update");

  const effectiveFilter = applyAutoTenantFilter(collection, ctx.user, perm.filter);
  const policyWhere = compileFilter(schema, collection, effectiveFilter, ctx, "t0");
  const checkSql = policyWhere.sql
    ? `SELECT * FROM ${quoteIdent(collection.collection)} AS "t0" WHERE "t0".${quoteIdent(pkName)} = ? AND (${policyWhere.sql})`
    : `SELECT * FROM ${quoteIdent(collection.collection)} AS "t0" WHERE "t0".${quoteIdent(pkName)} = ?`;
  const existingRow = await db
    .prepare(checkSql)
    .bind(pkValue, ...policyWhere.bindings)
    .first<Record<string, unknown>>();

  if (!existingRow) {
    throw new HttpError(
      404,
      "ITEM_NOT_FOUND",
      `Item "${String(pkValue)}" not found in "${collection.collection}".`
    );
  }

  // Optional conditional `where` guard (compiled with RBAC field checks)
  const hasCondition = Boolean(options?.where && Object.keys(options.where).length > 0);
  let conditionWhereForUpdate: { sql: string; bindings: unknown[] } = { sql: "", bindings: [] };
  if (hasCondition && options?.where) {
    const preCheckCond = await compileUserFilterWithRbac(
      db,
      schema,
      collection,
      options.where,
      perm.fields,
      ctx,
      "t0"
    );
    if (preCheckCond.sql) {
      const condCheckSql = policyWhere.sql
        ? `SELECT 1 AS ok FROM ${quoteIdent(collection.collection)} AS "t0" WHERE "t0".${quoteIdent(pkName)} = ? AND (${policyWhere.sql}) AND (${preCheckCond.sql})`
        : `SELECT 1 AS ok FROM ${quoteIdent(collection.collection)} AS "t0" WHERE "t0".${quoteIdent(pkName)} = ? AND (${preCheckCond.sql})`;
      const condOk = await db
        .prepare(condCheckSql)
        .bind(pkValue, ...policyWhere.bindings, ...preCheckCond.bindings)
        .first<{ ok: number }>();
      if (!condOk) {
        throw new HttpError(
          409,
          "CONDITION_FAILED",
          `Conditional where guard failed for item "${String(pkValue)}" in "${collection.collection}".`
        );
      }
      // Re-compile with table name alias for the actual UPDATE statement
      conditionWhereForUpdate = await compileUserFilterWithRbac(
        db,
        schema,
        collection,
        options.where,
        perm.fields,
        ctx,
        collection.collection
      );
    }
  }

  const scalarBody: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rawBody)) {
    const field = collection.fields.find((f) => f.name === key);
    if (!field) {
      throw new HttpError(
        400,
        "INVALID_FIELD",
        `Field "${key}" does not exist on collection "${collection.collection}".`
      );
    }
    if (field.isPrimaryKey) continue;
    if (!allowedSet.has(key)) {
      throw new HttpError(403, "FORBIDDEN", `You do not have permission to update field "${key}".`);
    }
    scalarBody[key] = val;
  }

  const incrementEntries: Array<{ field: FieldMeta; delta: number }> = [];
  if (options?.increment) {
    for (const [key, delta] of Object.entries(options.increment)) {
      const field = collection.fields.find((f) => f.name === key);
      if (!field) {
        throw new HttpError(
          400,
          "INVALID_FIELD",
          `Increment field "${key}" does not exist on collection "${collection.collection}".`
        );
      }
      if (field.isPrimaryKey) {
        throw new HttpError(400, "INVALID_FIELD", `Cannot increment primary key "${key}".`);
      }
      if (!allowedSet.has(key)) {
        throw new HttpError(403, "FORBIDDEN", `You do not have permission to increment field "${key}".`);
      }
      if (field.dataType !== "integer" && field.dataType !== "float") {
        throw new HttpError(
          400,
          "INVALID_FIELD",
          `Field "${key}" on "${collection.collection}" is not numeric and cannot be incremented.`
        );
      }
      if (typeof delta !== "number" || !Number.isFinite(delta)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Increment delta for "${key}" must be a finite number.`
        );
      }
      if (field.dataType === "integer" && !Number.isInteger(delta)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Increment delta for integer field "${key}" must be an integer.`
        );
      }
      if (Object.prototype.hasOwnProperty.call(scalarBody, key)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          `Field "${key}" cannot appear in both "data" and "increment".`
        );
      }
      incrementEntries.push({ field, delta });
    }
  }

  if (perm.presets) {
    const resolvedPresets = resolveDynamicValue(perm.presets, ctx) as Record<string, unknown>;
    for (const [k, v] of Object.entries(resolvedPresets)) {
      if (collection.fields.some((f) => f.name === k)) {
        scalarBody[k] = v;
      }
    }
  }

  const projectedIncrements: Record<string, number> = {};
  for (const { field, delta } of incrementEntries) {
    projectedIncrements[field.name] = Number(existingRow[field.name] ?? 0) + delta;
  }

  const mergedForValidation = { ...existingRow, ...scalarBody, ...projectedIncrements };
  if (perm.validation && !evaluateFilterRule(perm.validation, mergedForValidation, ctx)) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      `Update payload failed access validation rules on "${collection.collection}".`
    );
  }

  validateFieldsForWrite(collection, scalarBody, "update");

  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));
  const assignments: string[] = [];
  const values: unknown[] = [];

  for (const [key, rawVal] of Object.entries(scalarBody)) {
    const field = fieldMap.get(key);
    if (!field || field.isPrimaryKey) continue;
    const coerced = coerceFieldValue(field, rawVal);
    if (coerced === undefined) continue;
    assignments.push(`${quoteIdent(field.name)} = ?`);
    values.push(coerced);
  }

  for (const { field, delta } of incrementEntries) {
    assignments.push(`${quoteIdent(field.name)} = COALESCE(${quoteIdent(field.name)}, 0) + ?`);
    values.push(delta);
  }

  if (assignments.length === 0) {
    throw new HttpError(400, "INVALID_PAYLOAD", "No updatable fields or increments provided.");
  }

  const hasUpdatedAt =
    fieldMap.has("updated_at") && !Object.prototype.hasOwnProperty.call(scalarBody, "updated_at");
  if (hasUpdatedAt) {
    assignments.push(`${quoteIdent("updated_at")} = datetime('now')`);
  }

  const updateWhere = compileFilter(schema, collection, effectiveFilter, ctx, collection.collection);
  const whereParts = [`${quoteIdent(pkName)} = ?`];
  const whereBindings: unknown[] = [pkValue];
  if (updateWhere.sql) {
    whereParts.push(`(${updateWhere.sql})`);
    whereBindings.push(...updateWhere.bindings);
  }
  if (conditionWhereForUpdate.sql) {
    whereParts.push(`(${conditionWhereForUpdate.sql})`);
    whereBindings.push(...conditionWhereForUpdate.bindings);
  }

  const sql = `UPDATE ${quoteIdent(collection.collection)} SET ${assignments.join(", ")} WHERE ${whereParts.join(" AND ")} RETURNING *`;
  const writtenBody: Record<string, unknown> = { ...scalarBody };
  for (const { field, delta } of incrementEntries) {
    writtenBody[field.name] = { _increment: delta };
  }
  return {
    statement: db.prepare(sql).bind(...values, ...whereBindings),
    sql,
    writtenBody,
  };
}

/**
 * Prepares a DELETE statement with full RBAC & automatic tenant isolation
 * — suitable for atomic D1 DB.batch() execution.
 */
export async function prepareDeleteWithRbac(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  pkValue: string | number,
  ctx: QueryContext
): Promise<D1PreparedStatement> {
  if (collection.type === "view") {
    throw new HttpError(400, "READONLY_COLLECTION", `View "${collection.collection}" is read-only.`);
  }
  if (!collection.primaryKey) {
    throw new HttpError(
      400,
      "MISSING_PRIMARY_KEY",
      `Collection "${collection.collection}" has no primary key.`
    );
  }

  const perm = await assertPermission(db, ctx.user, collection.collection, "delete");
  const pkName = collection.primaryKey;
  const effectiveFilter = applyAutoTenantFilter(collection, ctx.user, perm.filter);
  const policyWhere = compileFilter(schema, collection, effectiveFilter, ctx, collection.collection);

  const checkWhere = policyWhere.sql
    ? `${quoteIdent(pkName)} = ? AND (${policyWhere.sql})`
    : `${quoteIdent(pkName)} = ?`;

  const existing = await db
    .prepare(`SELECT 1 AS ok FROM ${quoteIdent(collection.collection)} WHERE ${checkWhere}`)
    .bind(pkValue, ...policyWhere.bindings)
    .first<{ ok: number }>();

  if (!existing) {
    throw new HttpError(
      404,
      "ITEM_NOT_FOUND",
      `Item "${String(pkValue)}" not found in "${collection.collection}".`
    );
  }

  return db
    .prepare(`DELETE FROM ${quoteIdent(collection.collection)} WHERE ${checkWhere}`)
    .bind(pkValue, ...policyWhere.bindings);
}
