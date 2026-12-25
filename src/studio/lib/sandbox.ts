import type { CollectionSchema, FilterOperator, FilterRule } from "@shared/types";
import type { SandboxAuthMode } from "@/lib/api";

export type SandboxMethod = "GET" | "POST" | "PATCH" | "DELETE";
export type SandboxAggregateOp = "" | "count" | "sum" | "avg" | "min" | "max";

export interface SandboxFilterRow {
  id: string;
  field: string;
  op: FilterOperator;
  value: string;
}

export interface SandboxRequestConfig {
  method: SandboxMethod;
  collection: string;
  itemId: string;
  fields: string;
  filterLogic: "_and" | "_or";
  filters: SandboxFilterRow[];
  search: string;
  sortField: string;
  sortDir: "asc" | "desc";
  limit: number;
  offset: number;
  aggregateOp: SandboxAggregateOp;
  aggregateField: string;
  groupBy: string;
  bodyText: string;
}

export const SANDBOX_FILTER_OPS: Array<{
  value: FilterOperator;
  label: string;
  needsValue: boolean;
}> = [
  { value: "_eq", label: "equals (_eq)", needsValue: true },
  { value: "_neq", label: "not equal (_neq)", needsValue: true },
  { value: "_gt", label: "greater than (_gt)", needsValue: true },
  { value: "_gte", label: "greater or equal (_gte)", needsValue: true },
  { value: "_lt", label: "less than (_lt)", needsValue: true },
  { value: "_lte", label: "less or equal (_lte)", needsValue: true },
  { value: "_icontains", label: "contains (_icontains)", needsValue: true },
  { value: "_contains", label: "contains case (_contains)", needsValue: true },
  { value: "_starts_with", label: "starts with (_starts_with)", needsValue: true },
  { value: "_ends_with", label: "ends with (_ends_with)", needsValue: true },
  { value: "_in", label: "in list (_in)", needsValue: true },
  { value: "_nin", label: "not in list (_nin)", needsValue: true },
  { value: "_null", label: "is null (_null)", needsValue: false },
  { value: "_nnull", label: "is not null (_nnull)", needsValue: false },
];

function toPascalCase(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function buildNestedFieldClause(fieldPath: string, condition: Record<string, unknown>): FilterRule {
  const parts = fieldPath
    .split(".")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return condition as FilterRule;
  }
  let nested: Record<string, unknown> = condition;
  for (let i = parts.length - 1; i >= 0; i--) {
    nested = { [parts[i]!]: nested };
  }
  return nested as FilterRule;
}

export function buildFilterRule(
  filters: SandboxFilterRow[],
  logic: "_and" | "_or"
): FilterRule | null {
  const clauses: FilterRule[] = [];

  for (const row of filters) {
    const fieldPath = row.field.trim();
    if (!fieldPath) continue;

    const opDef = SANDBOX_FILTER_OPS.find((o) => o.value === row.op);
    if (opDef && !opDef.needsValue) {
      clauses.push(buildNestedFieldClause(fieldPath, { [row.op]: true }));
      continue;
    }

    const trimmedValue = row.value.trim();
    if (trimmedValue === "") continue;

    if (row.op === "_in" || row.op === "_nin") {
      const list = trimmedValue
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (list.length === 0) continue;
      clauses.push(buildNestedFieldClause(fieldPath, { [row.op]: list }));
      continue;
    }

    clauses.push(buildNestedFieldClause(fieldPath, { [row.op]: row.value }));
  }

  if (clauses.length === 0) return null;
  if (clauses.length === 1) return clauses[0]!;
  return { [logic]: clauses };
}

export function buildSandboxUrl(config: SandboxRequestConfig): string {
  if (!config.collection.trim()) {
    return "/api/items";
  }

  const trimmedId = config.itemId.trim();
  const includeId =
    trimmedId.length > 0 &&
    (config.method === "GET" || config.method === "PATCH" || config.method === "DELETE");

  const basePath = includeId
    ? `/api/items/${encodeURIComponent(config.collection)}/${encodeURIComponent(trimmedId)}`
    : `/api/items/${encodeURIComponent(config.collection)}`;

  if (config.method !== "GET") {
    return basePath;
  }

  const params = new URLSearchParams();
  const trimmedFields = config.fields.trim();
  if (trimmedFields && trimmedFields !== "*") {
    params.set("fields", trimmedFields);
  }

  if (!includeId) {
    const filterRule = buildFilterRule(config.filters, config.filterLogic);
    if (filterRule) {
      params.set("filter", JSON.stringify(filterRule));
    }

    const trimmedSearch = config.search.trim();
    if (trimmedSearch) {
      params.set("search", trimmedSearch);
    }

    const trimmedSort = config.sortField.trim();
    if (trimmedSort) {
      params.set("sort", config.sortDir === "desc" ? `-${trimmedSort}` : trimmedSort);
    }

    if (config.aggregateOp) {
      const aggTarget = config.aggregateField.trim() || "*";
      params.set(`aggregate[${config.aggregateOp}]`, aggTarget);
      if (config.groupBy.trim()) {
        params.set("groupBy", config.groupBy.trim());
      }
    } else {
      if (Number.isFinite(config.limit) && config.limit > 0) {
        params.set("limit", String(Math.min(100, Math.floor(config.limit))));
      }
      if (Number.isFinite(config.offset) && config.offset > 0) {
        params.set("offset", String(Math.floor(config.offset)));
      }
    }
  }

  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function buildSamplePayload(collection: CollectionSchema): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const fkTargetByField = new Map(collection.relations.map((r) => [r.manyField, r]));

  for (const field of collection.fields) {
    if (field.isPrimaryKey && field.isAutoIncrement) continue;
    if (field.name === "created_at" || field.name === "updated_at") continue;
    if (
      field.defaultValue &&
      /datetime\s*\(/i.test(field.defaultValue)
    ) {
      continue;
    }

    if (field.choices && field.choices.length > 0) {
      payload[field.name] = field.choices[0]!.value;
      continue;
    }

    if (fkTargetByField.has(field.name)) {
      payload[field.name] = field.dataType === "integer" ? 1 : "id-1";
      continue;
    }

    switch (field.dataType) {
      case "integer":
        payload[field.name] = field.isPrimaryKey ? 1 : 0;
        break;
      case "float":
        payload[field.name] = 0.0;
        break;
      case "boolean":
        payload[field.name] = true;
        break;
      case "datetime":
        payload[field.name] = new Date().toISOString();
        break;
      case "json":
        payload[field.name] = {};
        break;
      case "text":
        payload[field.name] = `Sample ${field.name} content`;
        break;
      case "string":
      default:
        if (field.name === "slug") {
          payload[field.name] = `sample-${collection.collection}-${Date.now().toString().slice(-4)}`;
        } else if (field.name === "email") {
          payload[field.name] = "editor@example.com";
        } else {
          payload[field.name] = `Sample ${field.name}`;
        }
        break;
    }
  }

  return payload;
}

function resolveSnippetToken(authMode: SandboxAuthMode, customToken?: string): string | null {
  if (authMode === "public") return null;
  if (authMode === "token") {
    const trimmed = customToken?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : "<YOUR_FLATBASE_TOKEN>";
  }
  return "<YOUR_FLATBASE_TOKEN>";
}

function escapeShellSingleQuotes(str: string): string {
  return str.replace(/'/g, `'\\''`);
}

export function generateSnippets(options: {
  origin: string;
  urlPath: string;
  method: SandboxMethod;
  authMode: SandboxAuthMode;
  customToken?: string;
  bodyText?: string;
  collection: string;
}): { curl: string; typescript: string; javascript: string } {
  const fullUrl = `${options.origin.replace(/\/+$/, "")}${options.urlPath}`;
  const token = resolveSnippetToken(options.authMode, options.customToken);
  const hasBody = options.method === "POST" || options.method === "PATCH";
  const rawBody = (options.bodyText ?? "").trim() || "{}";
  let formattedBody = rawBody;
  try {
    formattedBody = JSON.stringify(JSON.parse(rawBody), null, 2);
  } catch {
    formattedBody = rawBody;
  }

  // cURL snippet
  const curlLines: string[] = [];
  if (options.method === "GET") {
    curlLines.push(`curl '${escapeShellSingleQuotes(fullUrl)}' \\`);
  } else {
    curlLines.push(`curl -X ${options.method} '${escapeShellSingleQuotes(fullUrl)}' \\`);
  }
  if (token) {
    curlLines.push(`  -H 'Authorization: Bearer ${escapeShellSingleQuotes(token)}' \\`);
  }
  if (hasBody) {
    curlLines.push(`  -H 'Content-Type: application/json' \\`);
    curlLines.push(`  -d '${escapeShellSingleQuotes(formattedBody)}'`);
  } else {
    // Strip trailing backslash on the last line
    const lastIdx = curlLines.length - 1;
    curlLines[lastIdx] = curlLines[lastIdx]!.replace(/ \\$/, "");
  }
  const curl = curlLines.join("\n");

  // TypeScript snippet
  const rowType = `${toPascalCase(options.collection || "Item")}Row`;
  const tsHeaderEntries: string[] = [];
  if (token) {
    tsHeaderEntries.push(`    Authorization: "Bearer ${token.replace(/"/g, '\\"')}",`);
  }
  if (hasBody) {
    tsHeaderEntries.push(`    "Content-Type": "application/json",`);
  }

  const tsInitLines: string[] = [];
  if (options.method !== "GET") {
    tsInitLines.push(`  method: "${options.method}",`);
  }
  if (tsHeaderEntries.length > 0) {
    tsInitLines.push(`  headers: {`);
    tsInitLines.push(...tsHeaderEntries);
    tsInitLines.push(`  },`);
  }
  if (hasBody) {
    const indented = formattedBody
      .split("\n")
      .map((line, i) => (i === 0 ? line : `  ${line}`))
      .join("\n");
    tsInitLines.push(`  body: JSON.stringify(${indented}),`);
  }

  const tsLines: string[] = [
    `import type { ${rowType} } from "./flatbase-types";`,
    ``,
    tsInitLines.length > 0
      ? `const res = await fetch("${fullUrl}", {\n${tsInitLines.join("\n")}\n});`
      : `const res = await fetch("${fullUrl}");`,
    `if (!res.ok) throw new Error(\`Request failed: \${res.status}\`);`,
    `const payload = (await res.json()) as { data: ${rowType} | ${rowType}[] };`,
    `console.log(payload.data);`,
  ];
  const typescript = tsLines.join("\n");

  // JavaScript snippet
  const jsLines: string[] = [
    tsInitLines.length > 0
      ? `const res = await fetch("${fullUrl}", {\n${tsInitLines.join("\n")}\n});`
      : `const res = await fetch("${fullUrl}");`,
    `if (!res.ok) throw new Error(\`Request failed: \${res.status}\`);`,
    `const { data } = await res.json();`,
    `console.log(data);`,
  ];
  const javascript = jsLines.join("\n");

  return { curl, typescript, javascript };
}
