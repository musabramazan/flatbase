import type {
  CollectionSchema,
  ColumnSchema,
  FieldChoice,
  FieldDataType,
  FieldInterfaceType,
  FieldMeta,
  FieldValidation,
  RelationSchema,
  SchemaSnapshot,
} from "@shared/types";

interface SqliteMasterRow {
  name: string;
  type: "table" | "view";
  sql: string | null;
}

interface PragmaTableInfoRow {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface PragmaForeignKeyRow {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string;
  on_update: string;
  on_delete: string;
  match: string;
}

interface PragmaIndexListRow {
  seq: number;
  name: string;
  unique: number;
  origin: string;
  partial: number;
}

interface PragmaIndexInfoRow {
  seqno: number;
  cid: number;
  name: string | null;
}

interface CmsCollectionRow {
  collection: string;
  icon: string | null;
  note: string | null;
  display_template: string | null;
  hidden: number;
  singleton: number;
  sort: number | null;
  public_write_rate_limit?: number | null;
  require_turnstile?: number;
  public_cache_ttl?: number;
}

interface CmsFieldRow {
  collection: string;
  field: string;
  interface: string | null;
  options: string | null;
  display: string | null;
  display_options: string | null;
  readonly: number;
  hidden: number;
  sort: number | null;
  width: string | null;
  note: string | null;
  required: number;
  validation?: string | null;
}

interface CmsRelationRow {
  many_collection: string;
  many_field: string;
  one_collection: string | null;
  one_field: string | null;
  junction_field: string | null;
}

const IGNORED_PREFIXES = ["sqlite_", "_cf_"];
const IGNORED_TABLES = new Set(["d1_migrations", "cf_d1_migrations"]);

let cachedUserSnapshot: SchemaSnapshot | null = null;
let cachedFullSnapshot: SchemaSnapshot | null = null;

export function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function inferDataType(name: string, sqlType: string, choices?: FieldChoice[]): FieldDataType {
  const upper = sqlType.trim().toUpperCase();
  const lowerName = name.toLowerCase();

  if (upper.includes("BOOL")) return "boolean";
  if (upper.includes("JSON")) return "json";
  if (upper.includes("DATE") || upper.includes("TIME")) return "datetime";
  if (upper.includes("REAL") || upper.includes("FLOA") || upper.includes("DOUB")) return "float";
  if (upper.includes("INT")) {
    if (
      lowerName === "active" ||
      lowerName === "featured" ||
      lowerName === "hidden" ||
      lowerName === "singleton" ||
      lowerName === "readonly" ||
      lowerName === "required" ||
      lowerName.startsWith("is_") ||
      lowerName.startsWith("has_")
    ) {
      return "boolean";
    }
    return "integer";
  }

  if (choices && choices.length > 0) return "string";
  if (lowerName.endsWith("_at") || lowerName === "published_at") return "datetime";
  if (
    lowerName === "body" ||
    lowerName === "bio" ||
    lowerName === "content" ||
    lowerName === "description" ||
    lowerName === "excerpt" ||
    lowerName === "note"
  ) {
    return "text";
  }

  if (upper === "" || upper.includes("CHAR") || upper.includes("CLOB") || upper.includes("TEXT")) {
    return "string";
  }

  return "unknown";
}

function inferInterface(
  col: ColumnSchema,
  isForeignKey: boolean
): FieldInterfaceType {
  if (isForeignKey) return "select-dropdown-m2o";
  if (col.choices && col.choices.length > 0) return "select-dropdown";
  if (col.dataType === "boolean") return "boolean";
  if (col.dataType === "integer" || col.dataType === "float") return "numeric";
  if (col.dataType === "datetime") return "datetime";
  if (col.dataType === "json") return "json";
  if (col.dataType === "text") return "textarea";
  if (
    col.dataType === "string" &&
    /(avatar|image|cover|thumbnail|photo|banner|logo)/i.test(col.name)
  ) {
    return "file-image";
  }
  return "input";
}

function extractCheckChoices(tableSql: string | null): Map<string, FieldChoice[]> {
  const map = new Map<string, FieldChoice[]>();
  if (!tableSql) return map;

  const checkRegex = /(?:"([^"]+)"|`([^`]+)`|\b([A-Za-z_][A-Za-z0-9_]*)\b)[^,\n)]*?CHECK\s*\(\s*(?:"([^"]+)"|`([^`]+)`|\b([A-Za-z_][A-Za-z0-9_]*)\b)\s+IN\s*\(([^)]+)\)\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = checkRegex.exec(tableSql)) !== null) {
    const colName = match[4] || match[5] || match[6] || match[1] || match[2] || match[3];
    const rawList = match[7];
    if (!colName || !rawList) continue;

    const values: FieldChoice[] = [];
    const literalRegex = /'((?:[^']|'')*)'/g;
    let lit: RegExpExecArray | null;
    while ((lit = literalRegex.exec(rawList)) !== null) {
      const value = lit[1]!.replace(/''/g, "'");
      const label = value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
      values.push({ text: label, value });
    }

    if (values.length > 0) {
      map.set(colName, values);
    }
  }

  return map;
}

function hasAutoIncrement(tableSql: string | null, colName: string): boolean {
  if (!tableSql) return false;
  const escaped = colName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:"${escaped}"|\`${escaped}\`|\\b${escaped}\\b)[^,\\n)]*\\bAUTOINCREMENT\\b`, "i");
  return pattern.test(tableSql);
}

async function safeAll<T>(db: D1Database, sql: string): Promise<T[]> {
  try {
    const res = await db.prepare(sql).all<T>();
    return res.results ?? [];
  } catch {
    return [];
  }
}

async function readSchemaVersion(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT schema_version FROM _cms_settings WHERE id = 1")
      .first<{ schema_version: number }>();
    return row?.schema_version ?? 1;
  } catch {
    return 1;
  }
}

export async function introspectSchema(
  db: D1Database,
  options?: { includeSystem?: boolean; knownVersion?: number }
): Promise<SchemaSnapshot> {
  const includeSystem = Boolean(options?.includeSystem);
  const version = options?.knownVersion ?? (await readSchemaVersion(db));

  // Round-trip 1: fetch sqlite_master + _cms_* metadata in a single D1 batch
  let masterRows: SqliteMasterRow[] = [];
  let cmsCollections: CmsCollectionRow[] = [];
  let cmsFields: CmsFieldRow[] = [];
  let cmsRelations: CmsRelationRow[] = [];

  try {
    const [masterRes, colRes, fieldRes, relRes] = await db.batch([
      db.prepare(
        `SELECT name, type, sql
         FROM sqlite_master
         WHERE type IN ('table', 'view')
         ORDER BY name ASC`
      ),
      db.prepare("SELECT * FROM _cms_collections"),
      db.prepare("SELECT * FROM _cms_fields"),
      db.prepare("SELECT * FROM _cms_relations"),
    ]);
    masterRows = (masterRes?.results ?? []) as SqliteMasterRow[];
    cmsCollections = (colRes?.results ?? []) as CmsCollectionRow[];
    cmsFields = (fieldRes?.results ?? []) as CmsFieldRow[];
    cmsRelations = (relRes?.results ?? []) as CmsRelationRow[];
  } catch {
    // Fallback for bare SQLite DBs before _cms_* tables exist
    masterRows = await safeAll<SqliteMasterRow>(
      db,
      `SELECT name, type, sql
       FROM sqlite_master
       WHERE type IN ('table', 'view')
       ORDER BY name ASC`
    );
    [cmsCollections, cmsFields, cmsRelations] = await Promise.all([
      safeAll<CmsCollectionRow>(db, "SELECT * FROM _cms_collections"),
      safeAll<CmsFieldRow>(db, "SELECT * FROM _cms_fields"),
      safeAll<CmsRelationRow>(db, "SELECT * FROM _cms_relations"),
    ]);
  }

  const validObjects = masterRows.filter((row) => {
    if (IGNORED_TABLES.has(row.name)) return false;
    if (IGNORED_PREFIXES.some((prefix) => row.name.startsWith(prefix))) return false;
    if (!includeSystem && row.name.startsWith("_cms_")) return false;
    return true;
  });

  const collectionMetaMap = new Map(cmsCollections.map((c) => [c.collection, c]));
  const fieldMetaMap = new Map(cmsFields.map((f) => [`${f.collection}.${f.field}`, f]));
  const relationMetaMap = new Map(
    cmsRelations.map((r) => [`${r.many_collection}.${r.many_field}`, r])
  );

  const collections: Record<string, CollectionSchema> = {};
  const allRelations: RelationSchema[] = [];
  const rawColumnsByTable = new Map<string, PragmaTableInfoRow[]>();
  const rawFkByTable = new Map<string, PragmaForeignKeyRow[]>();
  const uniqueColsByTable = new Map<string, Set<string>>();

  // Round-trip 2: batch all table_info, foreign_key_list, and index_list PRAGMAs in a single D1 batch
  if (validObjects.length > 0) {
    const pragmaStmts: D1PreparedStatement[] = [];
    for (const obj of validObjects) {
      const qTable = quoteIdent(obj.name);
      pragmaStmts.push(
        db.prepare(`PRAGMA table_info(${qTable})`),
        db.prepare(`PRAGMA foreign_key_list(${qTable})`),
        db.prepare(`PRAGMA index_list(${qTable})`)
      );
    }

    const pragmaResults = await db.batch(pragmaStmts);
    const uniqueIndexRefs: Array<{ table: string; indexName: string }> = [];

    for (let i = 0; i < validObjects.length; i++) {
      const obj = validObjects[i]!;
      const columns = (pragmaResults[i * 3]?.results ?? []) as PragmaTableInfoRow[];
      const fks = (pragmaResults[i * 3 + 1]?.results ?? []) as PragmaForeignKeyRow[];
      const indexes = (pragmaResults[i * 3 + 2]?.results ?? []) as PragmaIndexListRow[];

      rawColumnsByTable.set(obj.name, columns);
      rawFkByTable.set(obj.name, fks);
      uniqueColsByTable.set(obj.name, new Set<string>());

      for (const idx of indexes) {
        if (idx.unique === 1 && idx.name) {
          uniqueIndexRefs.push({ table: obj.name, indexName: idx.name });
        }
      }
    }

    // Round-trip 3 (only if unique indexes exist): batch all index_info PRAGMAs in one D1 batch
    if (uniqueIndexRefs.length > 0) {
      const indexInfoResults = await db.batch(
        uniqueIndexRefs.map((ref) =>
          db.prepare(`PRAGMA index_info(${quoteIdent(ref.indexName)})`)
        )
      );
      for (let i = 0; i < uniqueIndexRefs.length; i++) {
        const ref = uniqueIndexRefs[i]!;
        const idxCols = (indexInfoResults[i]?.results ?? []) as PragmaIndexInfoRow[];
        if (idxCols.length === 1 && idxCols[0]?.name) {
          uniqueColsByTable.get(ref.table)?.add(idxCols[0].name);
        }
      }
    }
  }

  for (const obj of validObjects) {
    const columns = rawColumnsByTable.get(obj.name) ?? [];
    const fks = rawFkByTable.get(obj.name) ?? [];
    const uniqueCols = uniqueColsByTable.get(obj.name) ?? new Set<string>();
    const checkChoices = extractCheckChoices(obj.sql);
    const colMeta = collectionMetaMap.get(obj.name);

    const pkCol =
      columns
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)[0]?.name ?? null;

    const tableRelations: RelationSchema[] = fks.map((fk) => {
      const targetCols = rawColumnsByTable.get(fk.table) ?? [];
      const targetPk =
        fk.to ||
        targetCols.find((c) => c.pk === 1)?.name ||
        "id";
      const relOverride = relationMetaMap.get(`${obj.name}.${fk.from}`);

      const rel: RelationSchema = {
        manyCollection: obj.name,
        manyField: fk.from,
        oneCollection: fk.table,
        oneField: relOverride?.one_field ?? null,
        onePrimaryKey: targetPk,
        onDelete: fk.on_delete || "NO ACTION",
        onUpdate: fk.on_update || "NO ACTION",
        junctionField: relOverride?.junction_field ?? null,
      };
      allRelations.push(rel);
      return rel;
    });

    const fkFieldSet = new Set(tableRelations.map((r) => r.manyField));

    const fields: FieldMeta[] = columns.map((col, idx) => {
      const isPrimaryKey = col.pk > 0;
      const isAutoIncrement = isPrimaryKey && hasAutoIncrement(obj.sql, col.name);
      const fieldOverride = fieldMetaMap.get(`${obj.name}.${col.name}`);
      const parsedOptions = parseJsonObject(fieldOverride?.options ?? null);
      let metaChoices: FieldChoice[] | undefined;
      if (parsedOptions && Array.isArray(parsedOptions.choices) && parsedOptions.choices.length > 0) {
        metaChoices = parsedOptions.choices
          .map((item): FieldChoice | null => {
            if (typeof item === "string") return { text: item, value: item };
            if (item && typeof item === "object" && "value" in item) {
              const v = String((item as { value: unknown }).value);
              const t = "text" in item && typeof (item as { text: unknown }).text === "string"
                ? (item as { text: string }).text
                : v;
              return { text: t, value: v };
            }
            return null;
          })
          .filter((x): x is FieldChoice => x !== null);
      }
      const choices = metaChoices && metaChoices.length > 0 ? metaChoices : checkChoices.get(col.name);
      let dataType = inferDataType(col.name, col.type || "", choices);
      if (fieldOverride?.interface === "json") {
        dataType = "json";
      } else if (fieldOverride?.interface === "boolean") {
        dataType = "boolean";
      }

      const colSchema: ColumnSchema = {
        name: col.name,
        sqlType: col.type || "TEXT",
        dataType,
        nullable: col.notnull === 0 && !isPrimaryKey,
        defaultValue: col.dflt_value,
        isPrimaryKey,
        isAutoIncrement,
        isUnique: isPrimaryKey || uniqueCols.has(col.name),
        choices,
      };

      const isSystemTimestamp = col.name === "created_at" || col.name === "updated_at";
      const options = parsedOptions ?? (choices ? { choices } : null);

      return {
        ...colSchema,
        collection: obj.name,
        interface:
          (fieldOverride?.interface as FieldInterfaceType | undefined) ||
          inferInterface(colSchema, fkFieldSet.has(col.name)),
        options,
        display: fieldOverride?.display ?? null,
        displayOptions: parseJsonObject(fieldOverride?.display_options ?? null),
        readonly: fieldOverride ? fieldOverride.readonly === 1 : isAutoIncrement || isSystemTimestamp,
        hidden: fieldOverride ? fieldOverride.hidden === 1 : false,
        sort: fieldOverride?.sort ?? idx + 1,
        width: fieldOverride?.width === "half" ? "half" : "full",
        note: fieldOverride?.note ?? null,
        required: fieldOverride
          ? fieldOverride.required === 1
          : !colSchema.nullable && col.dflt_value === null && !isAutoIncrement,
        validation: parseJsonObject(fieldOverride?.validation ?? null) as FieldValidation | null,
      };
    });

    fields.sort((a, b) => a.sort - b.sort);

    collections[obj.name] = {
      collection: obj.name,
      type: obj.type,
      isSystem: obj.name.startsWith("_cms_"),
      primaryKey: pkCol,
      icon: colMeta?.icon ?? null,
      note: colMeta?.note ?? null,
      displayTemplate: colMeta?.display_template ?? null,
      hidden: colMeta ? colMeta.hidden === 1 : obj.name.startsWith("_cms_"),
      singleton: colMeta ? colMeta.singleton === 1 : false,
      sort: colMeta?.sort ?? null,
      publicWriteRateLimit: colMeta?.public_write_rate_limit ?? null,
      requireTurnstile: colMeta ? colMeta.require_turnstile === 1 : false,
      publicCacheTtl: colMeta?.public_cache_ttl ?? 0,
      fields,
      relations: tableRelations,
    };
  }

  return {
    version,
    generatedAt: new Date().toISOString(),
    collections,
    relations: allRelations,
  };
}

export async function getSchema(
  db: D1Database,
  options?: { forceRefresh?: boolean; includeSystem?: boolean }
): Promise<SchemaSnapshot> {
  const includeSystem = Boolean(options?.includeSystem);
  const currentVersion = await readSchemaVersion(db);
  const cached = includeSystem ? cachedFullSnapshot : cachedUserSnapshot;
  if (!options?.forceRefresh && cached && cached.version === currentVersion) {
    return cached;
  }

  const snapshot = await introspectSchema(db, {
    includeSystem,
    knownVersion: currentVersion,
  });
  if (includeSystem) {
    cachedFullSnapshot = snapshot;
  } else {
    cachedUserSnapshot = snapshot;
  }
  return snapshot;
}

export function clearSchemaCache(): void {
  cachedUserSnapshot = null;
  cachedFullSnapshot = null;
}
