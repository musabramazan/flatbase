import type {
  CollectionSchema,
  CreateCollectionInput,
  CreateFieldInput,
  FieldDisplayType,
  FieldInterfaceType,
  FieldValidation,
  ForeignKeyInput,
  SchemaSnapshot,
  SupportedSqlType,
  UpdateCollectionInput,
  UpdateFieldInput,
} from "@shared/types";
import { HttpError, mapSqliteError } from "./db";
import { clearSchemaCache, getSchema, quoteIdent } from "./schema";

const IDENTIFIER_REGEX = /^[a-z][a-z0-9_]{0,62}$/;
const RESERVED_COLLECTION_PREFIXES = ["_cms_", "sqlite_", "_cf_", "__yunus_"];
const RESERVED_COLLECTIONS = new Set(["d1_migrations", "cf_d1_migrations"]);
const ALLOWED_SQL_TYPES = new Set<SupportedSqlType>(["TEXT", "INTEGER", "REAL", "BOOLEAN"]);
const ALLOWED_ON_DELETE = new Set(["CASCADE", "SET NULL", "RESTRICT", "NO ACTION"]);

export interface RebuildColumnSpec {
  name: string;
  sqlType: string;
  nullable: boolean;
  rawDefaultSql: string | null;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isUnique: boolean;
  choices?: string[] | null;
  foreignKey?: {
    table: string;
    column: string;
    onDelete: string;
  } | null;
}

export function assertValidIdentifier(name: string, kind: "collection" | "field"): string {
  const trimmed = name.trim();
  if (!IDENTIFIER_REGEX.test(trimmed)) {
    throw new HttpError(
      400,
      "INVALID_IDENTIFIER",
      `Invalid ${kind} name "${name}". Use lowercase snake_case starting with a letter (a-z, 0-9, _).`
    );
  }

  if (kind === "collection") {
    if (
      RESERVED_COLLECTIONS.has(trimmed) ||
      RESERVED_COLLECTION_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
    ) {
      throw new HttpError(
        400,
        "INVALID_IDENTIFIER",
        `Collection name "${trimmed}" uses a reserved system prefix.`
      );
    }
  }

  return trimmed;
}

function normalizeSqlType(sqlType: string): SupportedSqlType {
  const upper = sqlType.trim().toUpperCase();
  if (ALLOWED_SQL_TYPES.has(upper as SupportedSqlType)) {
    return upper as SupportedSqlType;
  }
  if (upper.includes("INT")) return "INTEGER";
  if (upper.includes("REAL") || upper.includes("FLOA") || upper.includes("DOUB")) return "REAL";
  if (upper.includes("BOOL")) return "BOOLEAN";
  return "TEXT";
}

function escapeSqlString(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

export function formatDefaultSql(
  sqlType: string,
  rawDefault: string | null | undefined
): string | null {
  if (rawDefault === undefined || rawDefault === null) return null;
  const normalized = normalizeSqlType(sqlType);
  if (rawDefault === "") {
    return normalized === "TEXT" ? "''" : null;
  }
  const trimmed = rawDefault.trim();
  if (trimmed === "") {
    return normalized === "TEXT" ? escapeSqlString(rawDefault) : null;
  }

  const lower = trimmed.toLowerCase();
  if (lower === "null") return "NULL";
  if (lower === "datetime('now')" || lower === "(datetime('now'))") {
    return "(datetime('now'))";
  }
  if (lower === "current_timestamp") {
    return "CURRENT_TIMESTAMP";
  }

  if (normalized === "INTEGER" || normalized === "REAL") {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      throw new HttpError(400, "FAILED_VALIDATION", `Default value "${trimmed}" must be numeric.`);
    }
    return String(num);
  }
  if (normalized === "BOOLEAN") {
    if (lower === "true" || trimmed === "1") return "1";
    if (lower === "false" || trimmed === "0") return "0";
    throw new HttpError(400, "FAILED_VALIDATION", `Boolean default must be 0, 1, true, or false.`);
  }

  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return escapeSqlString(trimmed.slice(1, -1).replace(/''/g, "'"));
  }
  return escapeSqlString(trimmed);
}

function resolveForeignKey(
  schema: SchemaSnapshot,
  fk: ForeignKeyInput | null | undefined
): { table: string; column: string; onDelete: string } | null {
  if (!fk) return null;

  // Allow safe FK references to _cms_files(id) with ON DELETE SET NULL
  if (fk.table === "_cms_files") {
    const targetColumn = fk.column || "id";
    if (targetColumn !== "id") {
      throw new HttpError(
        400,
        "INVALID_FOREIGN_KEY",
        'Foreign keys targeting "_cms_files" must reference column "id".'
      );
    }
    const requestedOnDelete = (fk.onDelete || "SET NULL").toUpperCase();
    if (requestedOnDelete !== "SET NULL" && requestedOnDelete !== "NO ACTION") {
      throw new HttpError(
        400,
        "INVALID_FOREIGN_KEY",
        'Foreign keys targeting "_cms_files(id)" only allow ON DELETE SET NULL or NO ACTION.'
      );
    }
    return {
      table: "_cms_files",
      column: "id",
      onDelete: requestedOnDelete,
    };
  }

  const targetCol = schema.collections[fk.table];
  if (!targetCol || targetCol.isSystem) {
    throw new HttpError(
      400,
      "INVALID_FOREIGN_KEY",
      `Target table "${fk.table}" does not exist or is a system table.`
    );
  }
  const targetColumn = fk.column || targetCol.primaryKey || "id";
  if (!targetCol.fields.some((f) => f.name === targetColumn)) {
    throw new HttpError(
      400,
      "INVALID_FOREIGN_KEY",
      `Target column "${fk.table}.${targetColumn}" does not exist.`
    );
  }
  const onDelete = (fk.onDelete || "SET NULL").toUpperCase();
  if (!ALLOWED_ON_DELETE.has(onDelete)) {
    throw new HttpError(400, "INVALID_FOREIGN_KEY", `Unsupported ON DELETE action "${onDelete}".`);
  }
  return {
    table: targetCol.collection,
    column: targetColumn,
    onDelete,
  };
}

function isBalancedParenthesized(expr: string): boolean {
  if (!expr.startsWith("(") || !expr.endsWith(")")) {
    return false;
  }
  let depth = 0;
  let inSingleQuote = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inSingleQuote) {
      if (ch === "'") {
        if (expr[i + 1] === "'") {
          i++;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0 && i < expr.length - 1) {
        return false;
      }
      if (depth < 0) {
        return false;
      }
    }
  }
  return depth === 0;
}

function normalizeDefaultSqlForDdl(raw: string): string {
  const trimmed = raw.trim();
  if (/^(NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  if (/^'(?:''|[^'])*'$/.test(trimmed)) {
    return trimmed;
  }
  if (/^[xX]'[0-9a-fA-F]*'$/.test(trimmed)) {
    return trimmed;
  }
  if (isBalancedParenthesized(trimmed)) {
    return trimmed;
  }
  return `(${trimmed})`;
}

export function buildColumnDefSql(col: RebuildColumnSpec): string {
  const parts: string[] = [quoteIdent(col.name), col.sqlType];

  if (col.isPrimaryKey) {
    parts.push("PRIMARY KEY");
    if (col.isAutoIncrement) {
      parts.push("AUTOINCREMENT");
    }
  } else {
    if (!col.nullable) {
      parts.push("NOT NULL");
    }
    if (col.isUnique) {
      parts.push("UNIQUE");
    }
  }

  if (col.rawDefaultSql !== null) {
    parts.push(`DEFAULT ${normalizeDefaultSqlForDdl(col.rawDefaultSql)}`);
  }

  // Enum choices are enforced in Flatbase's API validation layer (_cms_fields.options.choices)
  // rather than immutable SQLite CHECK constraints so enums can evolve without table rebuilds.

  if (col.foreignKey) {
    parts.push(
      `REFERENCES ${quoteIdent(col.foreignKey.table)}(${quoteIdent(col.foreignKey.column)}) ON DELETE ${col.foreignKey.onDelete}`
    );
  }

  return parts.join(" ");
}

function collectionToRebuildSpecs(collection: CollectionSchema): RebuildColumnSpec[] {
  const fkByField = new Map(collection.relations.map((r) => [r.manyField, r]));
  return collection.fields.map((f) => {
    const rel = fkByField.get(f.name);
    return {
      name: f.name,
      sqlType: f.sqlType || "TEXT",
      nullable: f.nullable,
      rawDefaultSql: f.defaultValue,
      isPrimaryKey: f.isPrimaryKey,
      isAutoIncrement: f.isAutoIncrement,
      isUnique: f.isUnique,
      choices: f.choices?.map((c) => c.value) ?? null,
      foreignKey: rel
        ? {
            table: rel.oneCollection,
            column: rel.onePrimaryKey,
            onDelete: rel.onDelete || "NO ACTION",
          }
        : null,
    };
  });
}

export async function bumpSchemaVersion(db: D1Database): Promise<void> {
  await db
    .prepare(
      `UPDATE _cms_settings
       SET schema_version = schema_version + 1, updated_at = datetime('now')
       WHERE id = 1`
    )
    .run();
  clearSchemaCache();
}

const baasSchemaColsCache = new WeakMap<D1Database, { fieldsValidation: boolean; collectionsBaas: boolean }>();

async function checkBaasSchemaCols(db: D1Database) {
  const cached = baasSchemaColsCache.get(db);
  if (cached) return cached;
  const [fInfo, cInfo] = await Promise.all([
    db.prepare(`PRAGMA table_info(_cms_fields)`).all<{ name: string }>().catch(() => null),
    db.prepare(`PRAGMA table_info(_cms_collections)`).all<{ name: string }>().catch(() => null),
  ]);
  const fCols = new Set((fInfo?.results ?? []).map((r) => r.name));
  const cCols = new Set((cInfo?.results ?? []).map((r) => r.name));
  const result = {
    fieldsValidation: fCols.has("validation"),
    collectionsBaas:
      cCols.has("public_write_rate_limit") &&
      cCols.has("require_turnstile") &&
      cCols.has("public_cache_ttl"),
  };
  if (result.fieldsValidation && result.collectionsBaas) {
    baasSchemaColsCache.set(db, result);
  }
  return result;
}

async function upsertFieldMeta(
  db: D1Database,
  collection: string,
  field: string,
  meta: {
    interface?: FieldInterfaceType | null;
    display?: FieldDisplayType | null;
    note?: string | null;
    readonly?: boolean;
    hidden?: boolean;
    required?: boolean;
    validation?: FieldValidation | null;
    options?: Record<string, unknown> | null;
  }
): Promise<void> {
  if (
    meta.interface === undefined &&
    meta.display === undefined &&
    meta.note === undefined &&
    meta.readonly === undefined &&
    meta.hidden === undefined &&
    meta.required === undefined &&
    meta.validation === undefined &&
    meta.options === undefined
  ) {
    return;
  }

  const existing = await db
    .prepare("SELECT * FROM _cms_fields WHERE collection = ? AND field = ?")
    .bind(collection, field)
    .first<{
      id: string;
      interface: string | null;
      display: string | null;
      note: string | null;
      options: string | null;
      readonly: number;
      hidden: number;
      required: number;
      validation?: string | null;
    }>();

  const id = existing?.id ?? crypto.randomUUID();
  const nextInterface = meta.interface !== undefined ? meta.interface : existing?.interface ?? null;
  const nextDisplay = meta.display !== undefined ? meta.display : existing?.display ?? null;
  const nextNote = meta.note !== undefined ? meta.note : existing?.note ?? null;
  const nextOptions =
    meta.options !== undefined
      ? meta.options === null
        ? null
        : JSON.stringify(meta.options)
      : existing?.options ?? null;
  const nextReadonly =
    meta.readonly !== undefined ? (meta.readonly ? 1 : 0) : existing?.readonly ?? 0;
  const nextHidden = meta.hidden !== undefined ? (meta.hidden ? 1 : 0) : existing?.hidden ?? 0;
  const nextRequired =
    meta.required !== undefined ? (meta.required ? 1 : 0) : existing?.required ?? 0;
  const nextValidation =
    meta.validation !== undefined
      ? meta.validation === null
        ? null
        : JSON.stringify(meta.validation)
      : existing?.validation ?? null;

  const { fieldsValidation } = await checkBaasSchemaCols(db);

  if (existing) {
    if (fieldsValidation) {
      await db
        .prepare(
          `UPDATE _cms_fields
           SET interface = ?, display = ?, note = ?, options = ?, readonly = ?, hidden = ?, required = ?, validation = ?
           WHERE id = ?`
        )
        .bind(nextInterface, nextDisplay, nextNote, nextOptions, nextReadonly, nextHidden, nextRequired, nextValidation, id)
        .run();
    } else {
      await db
        .prepare(
          `UPDATE _cms_fields
           SET interface = ?, display = ?, note = ?, options = ?, readonly = ?, hidden = ?, required = ?
           WHERE id = ?`
        )
        .bind(nextInterface, nextDisplay, nextNote, nextOptions, nextReadonly, nextHidden, nextRequired, id)
        .run();
    }
  } else {
    if (fieldsValidation) {
      await db
        .prepare(
          `INSERT INTO _cms_fields (id, collection, field, interface, display, note, options, readonly, hidden, required, validation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(id, collection, field, nextInterface, nextDisplay, nextNote, nextOptions, nextReadonly, nextHidden, nextRequired, nextValidation)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO _cms_fields (id, collection, field, interface, display, note, options, readonly, hidden, required)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(id, collection, field, nextInterface, nextDisplay, nextNote, nextOptions, nextReadonly, nextHidden, nextRequired)
        .run();
    }
  }
}

export async function rebuildTableAtomic(
  db: D1Database,
  collectionName: string,
  nextColumns: RebuildColumnSpec[],
  copyMap: Array<{ from: string; to: string; expr?: string }>
): Promise<string[]> {
  const tmpName = `__yunus_tmp_${collectionName}_${crypto.randomUUID().slice(0, 8)}`;
  const colDefs = nextColumns.map(buildColumnDefSql).join(", ");
  const createSql = `CREATE TABLE ${quoteIdent(tmpName)} (${colDefs})`;

  const toList = copyMap.map((m) => quoteIdent(m.to)).join(", ");
  const fromList = copyMap.map((m) => m.expr ?? quoteIdent(m.from)).join(", ");
  const copySql =
    copyMap.length > 0
      ? `INSERT INTO ${quoteIdent(tmpName)} (${toList}) SELECT ${fromList} FROM ${quoteIdent(collectionName)}`
      : null;

  const dropSql = `DROP TABLE ${quoteIdent(collectionName)}`;
  const renameSql = `ALTER TABLE ${quoteIdent(tmpName)} RENAME TO ${quoteIdent(collectionName)}`;

  const ddlStatements = [createSql, ...(copySql ? [copySql] : []), dropSql, renameSql];

  try {
    await db.batch([
      db.prepare("PRAGMA defer_foreign_keys = ON"),
      ...ddlStatements.map((s) => db.prepare(s)),
    ]);
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw new HttpError(
      400,
      "DDL_FAILED",
      err instanceof Error ? err.message : "Table rebuild failed."
    );
  }

  return ddlStatements;
}

export async function createCollection(
  db: D1Database,
  schema: SchemaSnapshot,
  input: CreateCollectionInput
): Promise<{ collection: CollectionSchema; sql: string[]; existed?: boolean }> {
  const name = assertValidIdentifier(input.collection, "collection");
  if (schema.collections[name]) {
    if (input.ifNotExists) {
      return {
        collection: schema.collections[name]!,
        sql: [],
        existed: true,
      };
    }
    throw new HttpError(409, "RECORD_NOT_UNIQUE", `Collection "${name}" already exists.`);
  }

  const colSpecs: RebuildColumnSpec[] = [];
  if (input.primaryKeyType === "uuid") {
    colSpecs.push({
      name: "id",
      sqlType: "TEXT",
      nullable: false,
      rawDefaultSql: null,
      isPrimaryKey: true,
      isAutoIncrement: false,
      isUnique: true,
    });
  } else {
    colSpecs.push({
      name: "id",
      sqlType: "INTEGER",
      nullable: false,
      rawDefaultSql: null,
      isPrimaryKey: true,
      isAutoIncrement: true,
      isUnique: true,
    });
  }

  if (input.includeStatus) {
    colSpecs.push({
      name: "status",
      sqlType: "TEXT",
      nullable: false,
      rawDefaultSql: "'draft'",
      isPrimaryKey: false,
      isAutoIncrement: false,
      isUnique: false,
      choices: ["draft", "published", "archived"],
    });
  }

  const seenNames = new Set(colSpecs.map((c) => c.name));
  for (const field of input.fields ?? []) {
    const fieldName = assertValidIdentifier(field.field, "field");
    if (seenNames.has(fieldName)) {
      throw new HttpError(400, "INVALID_FIELD", `Duplicate field "${fieldName}".`);
    }
    seenNames.add(fieldName);
    const fk = resolveForeignKey(schema, field.foreignKey);
    const sqlType = normalizeSqlType(field.sqlType);
    colSpecs.push({
      name: fieldName,
      sqlType: sqlType === "BOOLEAN" ? "INTEGER" : sqlType,
      nullable: field.nullable ?? true,
      rawDefaultSql: formatDefaultSql(sqlType, field.defaultValue),
      isPrimaryKey: false,
      isAutoIncrement: false,
      isUnique: Boolean(field.isUnique),
      choices: field.choices && field.choices.length > 0 ? field.choices : null,
      foreignKey: fk,
    });
  }

  if (input.includeTimestamps) {
    if (!seenNames.has("created_at")) {
      colSpecs.push({
        name: "created_at",
        sqlType: "TEXT",
        nullable: false,
        rawDefaultSql: "(datetime('now'))",
        isPrimaryKey: false,
        isAutoIncrement: false,
        isUnique: false,
      });
    }
    if (!seenNames.has("updated_at")) {
      colSpecs.push({
        name: "updated_at",
        sqlType: "TEXT",
        nullable: false,
        rawDefaultSql: "(datetime('now'))",
        isPrimaryKey: false,
        isAutoIncrement: false,
        isUnique: false,
      });
    }
  }

  const createSql = `CREATE TABLE ${quoteIdent(name)} (${colSpecs.map(buildColumnDefSql).join(", ")})`;

  try {
    await db.prepare(createSql).run();
    const { collectionsBaas } = await checkBaasSchemaCols(db);
    if (collectionsBaas) {
      await db
        .prepare(
          `INSERT OR REPLACE INTO _cms_collections
             (collection, icon, note, display_template, hidden, singleton, sort, public_write_rate_limit, require_turnstile, public_cache_ttl)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          name,
          input.icon ?? null,
          input.note ?? null,
          input.displayTemplate ?? null,
          input.hidden ? 1 : 0,
          input.singleton ? 1 : 0,
          input.sort ?? null,
          input.publicWriteRateLimit ?? null,
          input.requireTurnstile ? 1 : 0,
          input.publicCacheTtl ?? 0
        )
        .run();
    } else {
      await db
        .prepare(
          `INSERT OR REPLACE INTO _cms_collections (collection, icon, note, display_template, hidden, singleton, sort)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          name,
          input.icon ?? null,
          input.note ?? null,
          input.displayTemplate ?? null,
          input.hidden ? 1 : 0,
          input.singleton ? 1 : 0,
          input.sort ?? null
        )
        .run();
    }

    if (input.includeStatus && !(input.fields ?? []).some((f) => f.field.trim() === "status")) {
      await upsertFieldMeta(db, name, "status", {
        interface: "select-dropdown",
        options: {
          choices: [
            { text: "Draft", value: "draft" },
            { text: "Published", value: "published" },
            { text: "Archived", value: "archived" },
          ],
        },
      });
    }

    for (const field of input.fields ?? []) {
      const normalizedType = normalizeSqlType(field.sqlType);
      const effectiveInterface =
        field.interface !== undefined
          ? field.interface
          : field.choices && field.choices.length > 0
            ? "select-dropdown"
            : normalizedType === "BOOLEAN"
              ? "boolean"
              : undefined;
      const effectiveOptions =
        field.choices && field.choices.length > 0
          ? { choices: field.choices.map((v) => ({ text: v, value: v })) }
          : undefined;
      await upsertFieldMeta(db, name, field.field.trim(), {
        interface: effectiveInterface,
        display: field.display,
        note: field.note,
        options: effectiveOptions,
        readonly: field.readonly,
        hidden: field.hidden,
        required: field.required,
        validation: field.validation,
      });
    }
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw new HttpError(400, "DDL_FAILED", err instanceof Error ? err.message : "Create table failed.");
  }

  await bumpSchemaVersion(db);
  const nextSchema = await getSchema(db, { forceRefresh: true });
  return {
    collection: nextSchema.collections[name]!,
    sql: [createSql],
  };
}

export async function updateCollectionMeta(
  db: D1Database,
  schema: SchemaSnapshot,
  collectionName: string,
  input: UpdateCollectionInput
): Promise<CollectionSchema> {
  const existing = schema.collections[collectionName];
  if (!existing || existing.isSystem) {
    throw new HttpError(404, "COLLECTION_NOT_FOUND", `User collection "${collectionName}" not found.`);
  }

  const row = await db
    .prepare("SELECT * FROM _cms_collections WHERE collection = ?")
    .bind(collectionName)
    .first<{
      icon: string | null;
      note: string | null;
      display_template: string | null;
      hidden: number;
      singleton: number;
      sort: number | null;
      public_write_rate_limit?: number | null;
      require_turnstile?: number;
      public_cache_ttl?: number;
    }>();

  const { collectionsBaas } = await checkBaasSchemaCols(db);
  if (collectionsBaas) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO _cms_collections
           (collection, icon, note, display_template, hidden, singleton, sort, public_write_rate_limit, require_turnstile, public_cache_ttl)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        collectionName,
        input.icon !== undefined ? input.icon : row?.icon ?? existing.icon,
        input.note !== undefined ? input.note : row?.note ?? existing.note,
        input.displayTemplate !== undefined
          ? input.displayTemplate
          : row?.display_template ?? existing.displayTemplate,
        input.hidden !== undefined ? (input.hidden ? 1 : 0) : row?.hidden ?? 0,
        input.singleton !== undefined ? (input.singleton ? 1 : 0) : row?.singleton ?? 0,
        input.sort !== undefined ? input.sort : row?.sort ?? existing.sort,
        input.publicWriteRateLimit !== undefined
          ? input.publicWriteRateLimit
          : row?.public_write_rate_limit ?? null,
        input.requireTurnstile !== undefined
          ? input.requireTurnstile
            ? 1
            : 0
          : row?.require_turnstile ?? 0,
        input.publicCacheTtl !== undefined ? input.publicCacheTtl : row?.public_cache_ttl ?? 0
      )
      .run();
  } else {
    await db
      .prepare(
        `INSERT OR REPLACE INTO _cms_collections (collection, icon, note, display_template, hidden, singleton, sort)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        collectionName,
        input.icon !== undefined ? input.icon : row?.icon ?? existing.icon,
        input.note !== undefined ? input.note : row?.note ?? existing.note,
        input.displayTemplate !== undefined
          ? input.displayTemplate
          : row?.display_template ?? existing.displayTemplate,
        input.hidden !== undefined ? (input.hidden ? 1 : 0) : row?.hidden ?? 0,
        input.singleton !== undefined ? (input.singleton ? 1 : 0) : row?.singleton ?? 0,
        input.sort !== undefined ? input.sort : row?.sort ?? existing.sort
      )
      .run();
  }

  await bumpSchemaVersion(db);
  const nextSchema = await getSchema(db, { forceRefresh: true });
  return nextSchema.collections[collectionName]!;
}

export async function dropCollection(
  db: D1Database,
  schema: SchemaSnapshot,
  collectionName: string
): Promise<{ sql: string[] }> {
  const existing = schema.collections[collectionName];
  if (!existing || existing.isSystem) {
    throw new HttpError(404, "COLLECTION_NOT_FOUND", `User collection "${collectionName}" not found.`);
  }

  const dropSql = `DROP TABLE ${quoteIdent(collectionName)}`;
  try {
    await db.batch([
      db.prepare("PRAGMA defer_foreign_keys = ON"),
      db.prepare(dropSql),
      db.prepare("DELETE FROM _cms_collections WHERE collection = ?").bind(collectionName),
      db.prepare("DELETE FROM _cms_fields WHERE collection = ?").bind(collectionName),
      db
        .prepare("DELETE FROM _cms_relations WHERE many_collection = ? OR one_collection = ?")
        .bind(collectionName, collectionName),
      db.prepare("DELETE FROM _cms_permissions WHERE collection = ?").bind(collectionName),
    ]);
  } catch (err) {
    throw new HttpError(400, "DDL_FAILED", err instanceof Error ? err.message : "Drop table failed.");
  }

  await bumpSchemaVersion(db);
  return { sql: [dropSql] };
}

export async function addField(
  db: D1Database,
  schema: SchemaSnapshot,
  collectionName: string,
  input: CreateFieldInput
): Promise<{ field: CollectionSchema["fields"][number]; sql: string[] }> {
  const collection = schema.collections[collectionName];
  if (!collection || collection.isSystem) {
    throw new HttpError(404, "COLLECTION_NOT_FOUND", `User collection "${collectionName}" not found.`);
  }

  const fieldName = assertValidIdentifier(input.field, "field");
  if (collection.fields.some((f) => f.name === fieldName)) {
    throw new HttpError(
      409,
      "RECORD_NOT_UNIQUE",
      `Field "${fieldName}" already exists on "${collectionName}".`
    );
  }

  const sqlType = normalizeSqlType(input.sqlType);
  const rawDefaultSql = formatDefaultSql(sqlType, input.defaultValue);
  const fk = resolveForeignKey(schema, input.foreignKey);
  const nullable = input.nullable ?? true;
  const isUnique = Boolean(input.isUnique);
  const choices = input.choices && input.choices.length > 0 ? input.choices : null;

  const newSpec: RebuildColumnSpec = {
    name: fieldName,
    sqlType: sqlType === "BOOLEAN" ? "INTEGER" : sqlType,
    nullable,
    rawDefaultSql,
    isPrimaryKey: false,
    isAutoIncrement: false,
    isUnique,
    choices,
    foreignKey: fk,
  };

  // SQLite ALTER TABLE ADD COLUMN cannot add UNIQUE, non-constant defaults, or NOT NULL without default.
  const canUseDirectAlter = !isUnique && (nullable || rawDefaultSql !== null);
  let executedSql: string[] = [];

  if (canUseDirectAlter) {
    const alterSql = `ALTER TABLE ${quoteIdent(collectionName)} ADD COLUMN ${buildColumnDefSql(newSpec)}`;
    try {
      await db.prepare(alterSql).run();
      executedSql = [alterSql];
    } catch (err) {
      throw new HttpError(400, "DDL_FAILED", err instanceof Error ? err.message : "Add column failed.");
    }
  } else {
    const existingSpecs = collectionToRebuildSpecs(collection);
    const nextSpecs = [...existingSpecs, newSpec];
    const copyMap = existingSpecs.map((c) => ({ from: c.name, to: c.name }));
    executedSql = await rebuildTableAtomic(db, collectionName, nextSpecs, copyMap);
  }

  await upsertFieldMeta(db, collectionName, fieldName, {
    interface: input.interface ?? (choices ? "select-dropdown" : undefined),
    display: input.display,
    note: input.note,
    options: choices ? { choices: choices.map((v) => ({ text: v, value: v })) } : undefined,
    readonly: input.readonly,
    hidden: input.hidden,
    required: input.required,
    validation: input.validation,
  });

  await bumpSchemaVersion(db);
  const nextSchema = await getSchema(db, { forceRefresh: true });
  const createdField = nextSchema.collections[collectionName]!.fields.find(
    (f) => f.name === fieldName
  )!;
  return { field: createdField, sql: executedSql };
}

export async function updateField(
  db: D1Database,
  schema: SchemaSnapshot,
  collectionName: string,
  fieldName: string,
  input: UpdateFieldInput
): Promise<{ field: CollectionSchema["fields"][number]; sql: string[] }> {
  const collection = schema.collections[collectionName];
  if (!collection || collection.isSystem) {
    throw new HttpError(404, "COLLECTION_NOT_FOUND", `User collection "${collectionName}" not found.`);
  }

  const existingField = collection.fields.find((f) => f.name === fieldName);
  if (!existingField) {
    throw new HttpError(
      404,
      "INVALID_FIELD",
      `Field "${fieldName}" not found on "${collectionName}".`
    );
  }

  const targetName = input.newName ? assertValidIdentifier(input.newName, "field") : fieldName;
  if (targetName !== fieldName && collection.fields.some((f) => f.name === targetName)) {
    throw new HttpError(409, "RECORD_NOT_UNIQUE", `Field "${targetName}" already exists.`);
  }

  const remapEntries = Object.entries(input.choiceRemap ?? {}).filter(
    ([oldVal, newVal]) => oldVal !== newVal
  );

  const hasStructuralChange =
    input.sqlType !== undefined ||
    input.nullable !== undefined ||
    input.defaultValue !== undefined ||
    input.isUnique !== undefined ||
    input.foreignKey !== undefined ||
    remapEntries.length > 0;

  if (existingField.isPrimaryKey && (hasStructuralChange || targetName !== fieldName)) {
    throw new HttpError(400, "FORBIDDEN", "Primary key column definition cannot be altered.");
  }

  let executedSql: string[] = [];

  if (!hasStructuralChange && targetName !== fieldName) {
    const renameSql = `ALTER TABLE ${quoteIdent(collectionName)} RENAME COLUMN ${quoteIdent(fieldName)} TO ${quoteIdent(targetName)}`;
    try {
      await db.prepare(renameSql).run();
      await db
        .prepare("UPDATE _cms_fields SET field = ? WHERE collection = ? AND field = ?")
        .bind(targetName, collectionName, fieldName)
        .run();
      executedSql = [renameSql];
    } catch (err) {
      throw new HttpError(400, "DDL_FAILED", err instanceof Error ? err.message : "Rename column failed.");
    }
  } else if (hasStructuralChange) {
    const specs = collectionToRebuildSpecs(collection);
    const remapLookup = new Map(remapEntries);
    const nextSpecs = specs.map((spec) => {
      if (spec.name !== fieldName) return spec;
      const nextSqlType = input.sqlType
        ? normalizeSqlType(input.sqlType) === "BOOLEAN"
          ? "INTEGER"
          : normalizeSqlType(input.sqlType)
        : spec.sqlType;
      let nextDefault =
        input.defaultValue !== undefined
          ? formatDefaultSql(input.sqlType ?? spec.sqlType, input.defaultValue)
          : spec.rawDefaultSql;
      if (input.defaultValue === undefined && spec.rawDefaultSql && remapLookup.size > 0) {
        const quotedMatch = spec.rawDefaultSql.trim().match(/^'((?:''|[^'])*)'$/);
        if (quotedMatch) {
          const unescapedDefault = quotedMatch[1]!.replace(/''/g, "'");
          const mappedDefault = remapLookup.get(unescapedDefault);
          if (mappedDefault !== undefined) {
            nextDefault = escapeSqlString(mappedDefault);
          }
        }
      }
      const nextFk =
        input.foreignKey !== undefined
          ? resolveForeignKey(schema, input.foreignKey)
          : spec.foreignKey;

      return {
        ...spec,
        name: targetName,
        sqlType: nextSqlType,
        nullable: input.nullable !== undefined ? input.nullable : spec.nullable,
        rawDefaultSql: nextDefault,
        isUnique: input.isUnique !== undefined ? input.isUnique : spec.isUnique,
        choices: input.choices !== undefined ? input.choices : spec.choices,
        foreignKey: nextFk,
      };
    });

    const remapExpr =
      remapEntries.length > 0
        ? `CASE ${quoteIdent(fieldName)} ${remapEntries
            .map(([oldVal, newVal]) => `WHEN ${escapeSqlString(oldVal)} THEN ${escapeSqlString(newVal)}`)
            .join(" ")} ELSE ${quoteIdent(fieldName)} END`
        : undefined;

    const copyMap = specs.map((spec) => ({
      from: spec.name,
      to: spec.name === fieldName ? targetName : spec.name,
      ...(spec.name === fieldName && remapExpr ? { expr: remapExpr } : {}),
    }));

    executedSql = await rebuildTableAtomic(db, collectionName, nextSpecs, copyMap);
    if (targetName !== fieldName) {
      await db
        .prepare("UPDATE _cms_fields SET field = ? WHERE collection = ? AND field = ?")
        .bind(targetName, collectionName, fieldName)
        .run();
    }
  }

  const nextChoicesOptions =
    input.choices !== undefined
      ? input.choices && input.choices.length > 0
        ? { choices: input.choices.map((v) => ({ text: v, value: v })) }
        : null
      : undefined;

  await upsertFieldMeta(db, collectionName, targetName, {
    interface:
      input.interface ??
      (input.choices && input.choices.length > 0 && existingField.interface === "input"
        ? "select-dropdown"
        : undefined),
    display: input.display,
    note: input.note,
    options: nextChoicesOptions,
    readonly: input.readonly,
    hidden: input.hidden,
    required: input.required,
    validation: input.validation,
  });

  await bumpSchemaVersion(db);
  const nextSchema = await getSchema(db, { forceRefresh: true });
  const updatedField = nextSchema.collections[collectionName]!.fields.find(
    (f) => f.name === targetName
  )!;
  return { field: updatedField, sql: executedSql };
}

export async function dropField(
  db: D1Database,
  schema: SchemaSnapshot,
  collectionName: string,
  fieldName: string
): Promise<{ sql: string[] }> {
  const collection = schema.collections[collectionName];
  if (!collection || collection.isSystem) {
    throw new HttpError(404, "COLLECTION_NOT_FOUND", `User collection "${collectionName}" not found.`);
  }

  const existingField = collection.fields.find((f) => f.name === fieldName);
  if (!existingField) {
    throw new HttpError(404, "INVALID_FIELD", `Field "${fieldName}" not found on "${collectionName}".`);
  }
  if (existingField.isPrimaryKey) {
    throw new HttpError(400, "FORBIDDEN", "Cannot drop a table's primary key column.");
  }

  const hasFkOrUnique =
    existingField.isUnique || collection.relations.some((r) => r.manyField === fieldName);

  let executedSql: string[] = [];

  if (!hasFkOrUnique) {
    const dropSql = `ALTER TABLE ${quoteIdent(collectionName)} DROP COLUMN ${quoteIdent(fieldName)}`;
    try {
      await db.prepare(dropSql).run();
      executedSql = [dropSql];
    } catch {
      // Fall back to atomic table rebuild if SQLite rejects DROP COLUMN (e.g. CHECK / index reference)
      const specs = collectionToRebuildSpecs(collection).filter((c) => c.name !== fieldName);
      const copyMap = specs.map((c) => ({ from: c.name, to: c.name }));
      executedSql = await rebuildTableAtomic(db, collectionName, specs, copyMap);
    }
  } else {
    const specs = collectionToRebuildSpecs(collection).filter((c) => c.name !== fieldName);
    const copyMap = specs.map((c) => ({ from: c.name, to: c.name }));
    executedSql = await rebuildTableAtomic(db, collectionName, specs, copyMap);
  }

  await db
    .batch([
      db
        .prepare("DELETE FROM _cms_fields WHERE collection = ? AND field = ?")
        .bind(collectionName, fieldName),
      db
        .prepare("DELETE FROM _cms_relations WHERE many_collection = ? AND many_field = ?")
        .bind(collectionName, fieldName),
    ]);

  await bumpSchemaVersion(db);
  return { sql: executedSql };
}
