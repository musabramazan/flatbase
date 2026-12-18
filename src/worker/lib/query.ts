import type {
  AggregateQuery,
  AuthUser,
  CollectionSchema,
  FieldMeta,
  FilterOperator,
  FilterRule,
  RelationSchema,
  SchemaSnapshot,
} from "@shared/types";
import { assertFields, coerceFieldValue, HttpError } from "./db";
import { getEffectivePermission } from "./rbac";
import { quoteIdent } from "./schema";

export interface QueryContext {
  user: AuthUser | null;
  nowIso: string;
}

export interface CompiledSql {
  sql: string;
  bindings: unknown[];
}

export type ResolvedRelation =
  | { kind: "m2o"; relation: RelationSchema; targetCollection: CollectionSchema }
  | { kind: "o2m"; relation: RelationSchema; targetCollection: CollectionSchema };

const FILTER_OPERATORS = new Set<string>([
  "_eq",
  "_neq",
  "_lt",
  "_lte",
  "_gt",
  "_gte",
  "_in",
  "_nin",
  "_null",
  "_nnull",
  "_empty",
  "_nempty",
  "_contains",
  "_ncontains",
  "_icontains",
  "_starts_with",
  "_ends_with",
  "_between",
  "_nbetween",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function usesUnauthenticatedDynamicVar(value: unknown, ctx: QueryContext): boolean {
  if (value === "$CURRENT_TENANT" && !ctx.user?.tenant_id) return true;
  if (ctx.user === null && (value === "$CURRENT_USER" || value === "$CURRENT_ROLE")) return true;
  if (Array.isArray(value)) {
    return value.some((item) => usesUnauthenticatedDynamicVar(item, ctx));
  }
  return false;
}

export function resolveDynamicValue(value: unknown, ctx: QueryContext): unknown {
  if (value === "$CURRENT_USER") return ctx.user?.id ?? null;
  if (value === "$CURRENT_ROLE") return ctx.user?.role_id ?? null;
  if (value === "$CURRENT_TENANT") return ctx.user?.tenant_id ?? null;
  if (value === "$NOW") return ctx.nowIso;
  if (Array.isArray(value)) {
    return value.map((item) => resolveDynamicValue(item, ctx));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveDynamicValue(v, ctx);
    }
    return out;
  }
  return value;
}

export function findRelationForKey(
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  key: string
): ResolvedRelation | null {
  // Outgoing M2O on this collection (e.g. posts.author_id -> authors)
  const m2o = collection.relations.find((r) => r.manyField === key);
  if (m2o) {
    const target = schema.collections[m2o.oneCollection];
    if (target) {
      return { kind: "m2o", relation: m2o, targetCollection: target };
    }
  }

  // Incoming O2M targeting this collection (e.g. authors -> posts, posts -> posts_tags)
  const o2m = schema.relations.find(
    (r) =>
      r.oneCollection === collection.collection &&
      (r.oneField === key || r.manyCollection === key)
  );
  if (o2m) {
    const target = schema.collections[o2m.manyCollection];
    if (target) {
      return { kind: "o2m", relation: o2m, targetCollection: target };
    }
  }

  return null;
}

function compileOperator(
  colRef: string,
  field: FieldMeta,
  op: FilterOperator,
  rawOperand: unknown,
  ctx: QueryContext
): CompiledSql {
  if (usesUnauthenticatedDynamicVar(rawOperand, ctx)) {
    return { sql: "1 = 0", bindings: [] };
  }
  const operand = resolveDynamicValue(rawOperand, ctx);

  switch (op) {
    case "_eq": {
      if (operand === null) return { sql: `${colRef} IS NULL`, bindings: [] };
      return { sql: `${colRef} = ?`, bindings: [coerceFieldValue(field, operand)] };
    }
    case "_neq": {
      if (operand === null) return { sql: `${colRef} IS NOT NULL`, bindings: [] };
      return {
        sql: `(${colRef} IS NULL OR ${colRef} != ?)`,
        bindings: [coerceFieldValue(field, operand)],
      };
    }
    case "_lt":
      return { sql: `${colRef} < ?`, bindings: [coerceFieldValue(field, operand)] };
    case "_lte":
      return { sql: `${colRef} <= ?`, bindings: [coerceFieldValue(field, operand)] };
    case "_gt":
      return { sql: `${colRef} > ?`, bindings: [coerceFieldValue(field, operand)] };
    case "_gte":
      return { sql: `${colRef} >= ?`, bindings: [coerceFieldValue(field, operand)] };
    case "_in": {
      const arr = Array.isArray(operand)
        ? operand
        : typeof operand === "string"
          ? operand.split(",").map((s) => s.trim())
          : [operand];
      const nonNull = arr.filter((v) => v !== null && v !== undefined);
      if (nonNull.length > 50) {
        throw new HttpError(400, "INVALID_QUERY", `Operator "_in" supports at most 50 values.`);
      }
      if (nonNull.length === 0) return { sql: "1 = 0", bindings: [] };
      const placeholders = nonNull.map(() => "?").join(", ");
      return {
        sql: `${colRef} IN (${placeholders})`,
        bindings: nonNull.map((v) => coerceFieldValue(field, v)),
      };
    }
    case "_nin": {
      const arr = Array.isArray(operand)
        ? operand
        : typeof operand === "string"
          ? operand.split(",").map((s) => s.trim())
          : [operand];
      const nonNull = arr.filter((v) => v !== null && v !== undefined);
      if (nonNull.length > 50) {
        throw new HttpError(400, "INVALID_QUERY", `Operator "_nin" supports at most 50 values.`);
      }
      if (nonNull.length === 0) return { sql: "1 = 1", bindings: [] };
      const placeholders = nonNull.map(() => "?").join(", ");
      return {
        sql: `(${colRef} IS NULL OR ${colRef} NOT IN (${placeholders}))`,
        bindings: nonNull.map((v) => coerceFieldValue(field, v)),
      };
    }
    case "_null": {
      const wantNull = operand === true || operand === "true" || operand === 1;
      return { sql: wantNull ? `${colRef} IS NULL` : `${colRef} IS NOT NULL`, bindings: [] };
    }
    case "_nnull": {
      const wantNotNull = operand !== false && operand !== "false" && operand !== 0;
      return { sql: wantNotNull ? `${colRef} IS NOT NULL` : `${colRef} IS NULL`, bindings: [] };
    }
    case "_empty": {
      const wantEmpty = operand !== false && operand !== "false" && operand !== 0;
      return wantEmpty
        ? { sql: `(${colRef} IS NULL OR CAST(${colRef} AS TEXT) = '')`, bindings: [] }
        : { sql: `(${colRef} IS NOT NULL AND CAST(${colRef} AS TEXT) != '')`, bindings: [] };
    }
    case "_nempty": {
      const wantNotEmpty = operand !== false && operand !== "false" && operand !== 0;
      return wantNotEmpty
        ? { sql: `(${colRef} IS NOT NULL AND CAST(${colRef} AS TEXT) != '')`, bindings: [] }
        : { sql: `(${colRef} IS NULL OR CAST(${colRef} AS TEXT) = '')`, bindings: [] };
    }
    case "_contains": {
      const needle = String(operand ?? "");
      return { sql: `INSTR(CAST(${colRef} AS TEXT), ?) > 0`, bindings: [needle] };
    }
    case "_ncontains": {
      const needle = String(operand ?? "");
      return {
        sql: `(${colRef} IS NULL OR INSTR(CAST(${colRef} AS TEXT), ?) = 0)`,
        bindings: [needle],
      };
    }
    case "_icontains": {
      const pattern = `%${escapeLike(String(operand ?? ""))}%`;
      return {
        sql: `LOWER(CAST(${colRef} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`,
        bindings: [pattern],
      };
    }
    case "_starts_with": {
      const pattern = `${escapeLike(String(operand ?? ""))}%`;
      return {
        sql: `LOWER(CAST(${colRef} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`,
        bindings: [pattern],
      };
    }
    case "_ends_with": {
      const pattern = `%${escapeLike(String(operand ?? ""))}`;
      return {
        sql: `LOWER(CAST(${colRef} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`,
        bindings: [pattern],
      };
    }
    case "_between": {
      if (!Array.isArray(operand) || operand.length !== 2) {
        throw new HttpError(400, "INVALID_QUERY", `Operator "_between" expects a 2-element array.`);
      }
      return {
        sql: `${colRef} BETWEEN ? AND ?`,
        bindings: [coerceFieldValue(field, operand[0]), coerceFieldValue(field, operand[1])],
      };
    }
    case "_nbetween": {
      if (!Array.isArray(operand) || operand.length !== 2) {
        throw new HttpError(400, "INVALID_QUERY", `Operator "_nbetween" expects a 2-element array.`);
      }
      return {
        sql: `(${colRef} IS NULL OR ${colRef} NOT BETWEEN ? AND ?)`,
        bindings: [coerceFieldValue(field, operand[0]), coerceFieldValue(field, operand[1])],
      };
    }
    default:
      throw new HttpError(400, "INVALID_QUERY", `Unsupported filter operator "${op}".`);
  }
}

function compileFilterInternal(
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  filter: FilterRule,
  ctx: QueryContext,
  tableAlias: string,
  depth: number,
  aliasCounter: { count: number }
): CompiledSql {
  if (depth > 4) {
    throw new HttpError(400, "INVALID_QUERY", "Filter nesting depth exceeds maximum of 4.");
  }

  const clauses: string[] = [];
  const bindings: unknown[] = [];

  for (const [key, rawValue] of Object.entries(filter)) {
    if (rawValue === undefined) continue;

    if (key === "_and" || key === "_or") {
      if (!Array.isArray(rawValue)) {
        throw new HttpError(400, "INVALID_QUERY", `Logical operator "${key}" must be an array.`);
      }
      const subClauses: string[] = [];
      for (const child of rawValue) {
        if (!isPlainObject(child)) {
          throw new HttpError(400, "INVALID_QUERY", `Items inside "${key}" must be filter objects.`);
        }
        const compiled = compileFilterInternal(
          schema,
          collection,
          child as FilterRule,
          ctx,
          tableAlias,
          depth + 1,
          aliasCounter
        );
        if (compiled.sql) {
          subClauses.push(`(${compiled.sql})`);
          bindings.push(...compiled.bindings);
        }
      }
      if (subClauses.length > 0) {
        clauses.push(`(${subClauses.join(key === "_and" ? " AND " : " OR ")})`);
      }
      continue;
    }

    if (isPlainObject(rawValue)) {
      const entries = Object.entries(rawValue);
      if (entries.length === 0) continue;

      const hasOperatorKey = entries.some(([k]) => FILTER_OPERATORS.has(k));
      if (hasOperatorKey) {
        const [field] = assertFields(collection, [key]);
        const colRef = `${quoteIdent(tableAlias)}.${quoteIdent(field!.name)}`;
        for (const [opKey, opVal] of entries) {
          if (!FILTER_OPERATORS.has(opKey)) {
            throw new HttpError(400, "INVALID_QUERY", `Unknown operator "${opKey}" on field "${key}".`);
          }
          const compiledOp = compileOperator(colRef, field!, opKey as FilterOperator, opVal, ctx);
          clauses.push(compiledOp.sql);
          bindings.push(...compiledOp.bindings);
        }
        continue;
      }

      // Nested relational filter via EXISTS subquery
      const relInfo = findRelationForKey(schema, collection, key);
      if (!relInfo) {
        throw new HttpError(
          400,
          "INVALID_FIELD",
          `Unknown field or relation "${key}" on collection "${collection.collection}".`
        );
      }

      aliasCounter.count += 1;
      const childAlias = `t${aliasCounter.count}`;
      const nested = compileFilterInternal(
        schema,
        relInfo.targetCollection,
        rawValue as FilterRule,
        ctx,
        childAlias,
        depth + 1,
        aliasCounter
      );

      const joinCond =
        relInfo.kind === "m2o"
          ? `${quoteIdent(childAlias)}.${quoteIdent(relInfo.relation.onePrimaryKey)} = ${quoteIdent(tableAlias)}.${quoteIdent(relInfo.relation.manyField)}`
          : `${quoteIdent(childAlias)}.${quoteIdent(relInfo.relation.manyField)} = ${quoteIdent(tableAlias)}.${quoteIdent(relInfo.relation.onePrimaryKey)}`;

      const extraWhere = nested.sql ? ` AND (${nested.sql})` : "";
      clauses.push(
        `EXISTS (SELECT 1 FROM ${quoteIdent(relInfo.targetCollection.collection)} AS ${quoteIdent(childAlias)} WHERE ${joinCond}${extraWhere})`
      );
      bindings.push(...nested.bindings);
      continue;
    }

    // Primitive shorthand: { status: "published" } -> { status: { _eq: "published" } }
    const [field] = assertFields(collection, [key]);
    const colRef = `${quoteIdent(tableAlias)}.${quoteIdent(field!.name)}`;
    const compiledEq = compileOperator(colRef, field!, "_eq", rawValue, ctx);
    clauses.push(compiledEq.sql);
    bindings.push(...compiledEq.bindings);
  }

  return {
    sql: clauses.join(" AND "),
    bindings,
  };
}

export function compileFilter(
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  filter: FilterRule | null | undefined,
  ctx: QueryContext,
  tableAlias = "t0"
): CompiledSql {
  if (!filter || !isPlainObject(filter) || Object.keys(filter).length === 0) {
    return { sql: "", bindings: [] };
  }
  return compileFilterInternal(schema, collection, filter, ctx, tableAlias, 0, { count: 0 });
}

async function compileUserFilterInternal(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  filter: FilterRule,
  allowedFields: "*" | string[],
  ctx: QueryContext,
  tableAlias: string,
  depth: number,
  aliasCounter: { count: number }
): Promise<CompiledSql> {
  if (depth > 4) {
    throw new HttpError(400, "INVALID_QUERY", "Filter nesting depth exceeds maximum of 4.");
  }

  const allowedSet = allowedFields === "*" ? null : new Set(allowedFields);
  const clauses: string[] = [];
  const bindings: unknown[] = [];

  for (const [key, rawValue] of Object.entries(filter)) {
    if (rawValue === undefined) continue;

    if (key === "_and" || key === "_or") {
      if (!Array.isArray(rawValue)) {
        throw new HttpError(400, "INVALID_QUERY", `Logical operator "${key}" must be an array.`);
      }
      const subClauses: string[] = [];
      for (const child of rawValue) {
        if (!isPlainObject(child)) {
          throw new HttpError(400, "INVALID_QUERY", `Items inside "${key}" must be filter objects.`);
        }
        const compiled = await compileUserFilterInternal(
          db,
          schema,
          collection,
          child as FilterRule,
          allowedFields,
          ctx,
          tableAlias,
          depth + 1,
          aliasCounter
        );
        if (compiled.sql) {
          subClauses.push(`(${compiled.sql})`);
          bindings.push(...compiled.bindings);
        }
      }
      if (subClauses.length > 0) {
        clauses.push(`(${subClauses.join(key === "_and" ? " AND " : " OR ")})`);
      }
      continue;
    }

    if (isPlainObject(rawValue)) {
      const entries = Object.entries(rawValue);
      if (entries.length === 0) continue;

      const hasOperatorKey = entries.some(([k]) => FILTER_OPERATORS.has(k));
      if (hasOperatorKey) {
        const [field] = assertFields(collection, [key]);
        if (allowedSet && !allowedSet.has(field!.name)) {
          throw new HttpError(
            403,
            "FORBIDDEN",
            `You do not have read access to filter on field "${field!.name}".`
          );
        }
        const colRef = `${quoteIdent(tableAlias)}.${quoteIdent(field!.name)}`;
        for (const [opKey, opVal] of entries) {
          if (!FILTER_OPERATORS.has(opKey)) {
            throw new HttpError(400, "INVALID_QUERY", `Unknown operator "${opKey}" on field "${key}".`);
          }
          const compiledOp = compileOperator(colRef, field!, opKey as FilterOperator, opVal, ctx);
          clauses.push(compiledOp.sql);
          bindings.push(...compiledOp.bindings);
        }
        continue;
      }

      const relInfo = findRelationForKey(schema, collection, key);
      if (!relInfo) {
        throw new HttpError(
          400,
          "INVALID_FIELD",
          `Unknown field or relation "${key}" on collection "${collection.collection}".`
        );
      }
      if (relInfo.targetCollection.isSystem) {
        throw new HttpError(
          403,
          "FORBIDDEN",
          `Relational filter on system collection "${relInfo.targetCollection.collection}" is not allowed.`
        );
      }

      const targetPerm = await getEffectivePermission(
        db,
        ctx.user,
        relInfo.targetCollection.collection,
        "read"
      );
      if (!targetPerm.allowed) {
        throw new HttpError(
          403,
          "FORBIDDEN",
          `You do not have read access to related collection "${relInfo.targetCollection.collection}".`
        );
      }

      aliasCounter.count += 1;
      const childAlias = `t${aliasCounter.count}`;
      const nestedUser = await compileUserFilterInternal(
        db,
        schema,
        relInfo.targetCollection,
        rawValue as FilterRule,
        targetPerm.fields,
        ctx,
        childAlias,
        depth + 1,
        aliasCounter
      );
      const nestedPolicy = compileFilterInternal(
        schema,
        relInfo.targetCollection,
        targetPerm.filter ?? {},
        ctx,
        childAlias,
        depth + 1,
        aliasCounter
      );

      const joinCond =
        relInfo.kind === "m2o"
          ? `${quoteIdent(childAlias)}.${quoteIdent(relInfo.relation.onePrimaryKey)} = ${quoteIdent(tableAlias)}.${quoteIdent(relInfo.relation.manyField)}`
          : `${quoteIdent(childAlias)}.${quoteIdent(relInfo.relation.manyField)} = ${quoteIdent(tableAlias)}.${quoteIdent(relInfo.relation.onePrimaryKey)}`;

      const subParts = [joinCond];
      if (nestedPolicy.sql) subParts.push(`(${nestedPolicy.sql})`);
      if (nestedUser.sql) subParts.push(`(${nestedUser.sql})`);

      clauses.push(
        `EXISTS (SELECT 1 FROM ${quoteIdent(relInfo.targetCollection.collection)} AS ${quoteIdent(childAlias)} WHERE ${subParts.join(" AND ")})`
      );
      bindings.push(...nestedPolicy.bindings, ...nestedUser.bindings);
      continue;
    }

    const [field] = assertFields(collection, [key]);
    if (allowedSet && !allowedSet.has(field!.name)) {
      throw new HttpError(
        403,
        "FORBIDDEN",
        `You do not have read access to filter on field "${field!.name}".`
      );
    }
    const colRef = `${quoteIdent(tableAlias)}.${quoteIdent(field!.name)}`;
    const compiledEq = compileOperator(colRef, field!, "_eq", rawValue, ctx);
    clauses.push(compiledEq.sql);
    bindings.push(...compiledEq.bindings);
  }

  return {
    sql: clauses.join(" AND "),
    bindings,
  };
}

export async function compileUserFilterWithRbac(
  db: D1Database,
  schema: SchemaSnapshot,
  collection: CollectionSchema,
  filter: FilterRule | null | undefined,
  allowedFields: "*" | string[],
  ctx: QueryContext,
  tableAlias = "t0"
): Promise<CompiledSql> {
  if (!filter || !isPlainObject(filter) || Object.keys(filter).length === 0) {
    return { sql: "", bindings: [] };
  }
  return compileUserFilterInternal(
    db,
    schema,
    collection,
    filter,
    allowedFields,
    ctx,
    tableAlias,
    0,
    { count: 0 }
  );
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const numA = Number(a);
  const numB = Number(b);
  if (a !== "" && b !== "" && a !== null && b !== null && Number.isFinite(numA) && Number.isFinite(numB)) {
    return numA - numB;
  }
  return String(a ?? "").localeCompare(String(b ?? ""));
}

function evaluateOperator(actual: unknown, op: FilterOperator, rawExpected: unknown, ctx: QueryContext): boolean {
  if (usesUnauthenticatedDynamicVar(rawExpected, ctx)) {
    return false;
  }
  const expected = resolveDynamicValue(rawExpected, ctx);

  switch (op) {
    case "_eq":
      return actual === expected || (actual !== null && expected !== null && String(actual) === String(expected));
    case "_neq":
      return !(actual === expected || (actual !== null && expected !== null && String(actual) === String(expected)));
    case "_lt":
      return actual !== null && actual !== undefined && compareValues(actual, expected) < 0;
    case "_lte":
      return actual !== null && actual !== undefined && compareValues(actual, expected) <= 0;
    case "_gt":
      return actual !== null && actual !== undefined && compareValues(actual, expected) > 0;
    case "_gte":
      return actual !== null && actual !== undefined && compareValues(actual, expected) >= 0;
    case "_in": {
      const arr = Array.isArray(expected) ? expected : [expected];
      return arr.some((item) => item === actual || String(item) === String(actual));
    }
    case "_nin": {
      const arr = Array.isArray(expected) ? expected : [expected];
      return !arr.some((item) => item === actual || String(item) === String(actual));
    }
    case "_null":
      return expected ? actual === null || actual === undefined : actual !== null && actual !== undefined;
    case "_nnull":
      return expected !== false ? actual !== null && actual !== undefined : actual === null || actual === undefined;
    case "_empty": {
      const isEmpty = actual === null || actual === undefined || String(actual) === "";
      return expected !== false ? isEmpty : !isEmpty;
    }
    case "_nempty": {
      const isEmpty = actual === null || actual === undefined || String(actual) === "";
      return expected !== false ? !isEmpty : isEmpty;
    }
    case "_contains":
      return actual !== null && actual !== undefined && String(actual).includes(String(expected ?? ""));
    case "_ncontains":
      return actual === null || actual === undefined || !String(actual).includes(String(expected ?? ""));
    case "_icontains":
      return (
        actual !== null &&
        actual !== undefined &&
        String(actual).toLowerCase().includes(String(expected ?? "").toLowerCase())
      );
    case "_starts_with":
      return (
        actual !== null &&
        actual !== undefined &&
        String(actual).toLowerCase().startsWith(String(expected ?? "").toLowerCase())
      );
    case "_ends_with":
      return (
        actual !== null &&
        actual !== undefined &&
        String(actual).toLowerCase().endsWith(String(expected ?? "").toLowerCase())
      );
    case "_between": {
      if (!Array.isArray(expected) || expected.length !== 2 || actual === null || actual === undefined) {
        return false;
      }
      return compareValues(actual, expected[0]) >= 0 && compareValues(actual, expected[1]) <= 0;
    }
    case "_nbetween": {
      if (!Array.isArray(expected) || expected.length !== 2 || actual === null || actual === undefined) {
        return true;
      }
      return compareValues(actual, expected[0]) < 0 || compareValues(actual, expected[1]) > 0;
    }
    default:
      return false;
  }
}

export function evaluateFilterRule(
  rule: FilterRule | null | undefined,
  payload: Record<string, unknown>,
  ctx: QueryContext
): boolean {
  if (!rule || !isPlainObject(rule) || Object.keys(rule).length === 0) {
    return true;
  }

  for (const [key, rawVal] of Object.entries(rule)) {
    if (key === "_and") {
      if (!Array.isArray(rawVal)) return false;
      if (!rawVal.every((sub) => isPlainObject(sub) && evaluateFilterRule(sub as FilterRule, payload, ctx))) {
        return false;
      }
      continue;
    }
    if (key === "_or") {
      if (!Array.isArray(rawVal)) return false;
      if (!rawVal.some((sub) => isPlainObject(sub) && evaluateFilterRule(sub as FilterRule, payload, ctx))) {
        return false;
      }
      continue;
    }

    const actual = payload[key];
    if (isPlainObject(rawVal)) {
      for (const [op, opVal] of Object.entries(rawVal)) {
        if (!FILTER_OPERATORS.has(op)) return false;
        if (!evaluateOperator(actual, op as FilterOperator, opVal, ctx)) return false;
      }
    } else {
      if (!evaluateOperator(actual, "_eq", rawVal, ctx)) return false;
    }
  }

  return true;
}

export function parseAggregateParam(rawAggregate: string | undefined, queryRecord: Record<string, string>): AggregateQuery | null {
  const agg: AggregateQuery = {};
  if (rawAggregate) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawAggregate);
    } catch {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'aggregate' must be valid JSON.");
    }
    if (!isPlainObject(parsed)) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'aggregate' must be a JSON object.");
    }
    Object.assign(agg, parsed);
  }

  for (const fn of ["count", "countDistinct", "sum", "avg", "min", "max"] as const) {
    const bracketVal = queryRecord[`aggregate[${fn}]`];
    if (bracketVal !== undefined) {
      agg[fn] = bracketVal.includes(",")
        ? bracketVal.split(",").map((s) => s.trim()).filter(Boolean)
        : bracketVal;
    }
  }

  return Object.keys(agg).length > 0 ? agg : null;
}

export async function runAggregateQuery(
  db: D1Database,
  collection: CollectionSchema,
  agg: AggregateQuery,
  groupByFields: string[],
  allowedFields: "*" | string[],
  whereSql: CompiledSql,
  tableAlias = "t0"
): Promise<Record<string, unknown>[]> {
  const allowedSet = allowedFields === "*" ? null : new Set(allowedFields);
  const selectParts: string[] = [];
  const groupCols: string[] = [];

  for (const gb of groupByFields) {
    assertFields(collection, [gb]);
    if (allowedSet && !allowedSet.has(gb)) {
      throw new HttpError(403, "FORBIDDEN", `You do not have read access to field "${gb}".`);
    }
    const qCol = `${quoteIdent(tableAlias)}.${quoteIdent(gb)}`;
    selectParts.push(`${qCol} AS ${quoteIdent(gb)}`);
    groupCols.push(qCol);
  }

  const metricSpecs: Array<{ fn: keyof AggregateQuery; field: string; alias: string; sqlExpr: string }> = [];

  const aggFns: Array<{ fn: keyof AggregateQuery; sqlFn: string; distinct?: boolean }> = [
    { fn: "count", sqlFn: "COUNT" },
    { fn: "countDistinct", sqlFn: "COUNT", distinct: true },
    { fn: "sum", sqlFn: "SUM" },
    { fn: "avg", sqlFn: "AVG" },
    { fn: "min", sqlFn: "MIN" },
    { fn: "max", sqlFn: "MAX" },
  ];

  for (const { fn, sqlFn, distinct } of aggFns) {
    const rawTarget = agg[fn];
    if (rawTarget === undefined) continue;
    const targets = Array.isArray(rawTarget) ? rawTarget : [rawTarget];
    for (const target of targets) {
      if (target === "*") {
        if (fn !== "count") {
          throw new HttpError(400, "INVALID_QUERY", `Aggregate "${fn}" requires a column name.`);
        }
        const alias = `agg_${fn}__all`;
        metricSpecs.push({ fn, field: "*", alias, sqlExpr: `COUNT(*)` });
        selectParts.push(`COUNT(*) AS ${quoteIdent(alias)}`);
      } else {
        assertFields(collection, [target]);
        if (allowedSet && !allowedSet.has(target)) {
          throw new HttpError(403, "FORBIDDEN", `You do not have read access to field "${target}".`);
        }
        const colRef = `${quoteIdent(tableAlias)}.${quoteIdent(target)}`;
        const expr = distinct ? `COUNT(DISTINCT ${colRef})` : `${sqlFn}(${colRef})`;
        const alias = `agg_${fn}__${target}`;
        metricSpecs.push({ fn, field: target, alias, sqlExpr: expr });
        selectParts.push(`${expr} AS ${quoteIdent(alias)}`);
      }
    }
  }

  if (selectParts.length === 0) {
    throw new HttpError(400, "INVALID_QUERY", "At least one aggregate metric or groupBy field is required.");
  }

  const whereClause = whereSql.sql ? `WHERE ${whereSql.sql}` : "";
  const groupClause = groupCols.length > 0 ? `GROUP BY ${groupCols.join(", ")}` : "";
  const sql = `SELECT ${selectParts.join(", ")} FROM ${quoteIdent(collection.collection)} AS ${quoteIdent(tableAlias)} ${whereClause} ${groupClause}`;

  const res = await db.prepare(sql).bind(...whereSql.bindings).all<Record<string, unknown>>();
  const rawRows = res.results ?? [];

  return rawRows.map((raw) => {
    const formatted: Record<string, unknown> = {};
    for (const gb of groupByFields) {
      formatted[gb] = raw[gb] ?? null;
    }
    for (const spec of metricSpecs) {
      const bucket = (formatted[spec.fn] as Record<string, unknown> | undefined) ?? {};
      bucket[spec.field] = raw[spec.alias] ?? null;
      formatted[spec.fn] = bucket;
    }
    return formatted;
  });
}
