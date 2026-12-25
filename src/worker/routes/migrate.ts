import { Hono } from "hono";
import { z } from "zod";
import type { PortableSchemaSnapshot, SchemaDiffResult, SchemaSnapshot } from "@shared/types";
import { logActivity } from "../lib/activity";
import { buildSchemaSnapshot } from "../lib/codegen";
import { HttpError } from "../lib/db";
import { getSchema, quoteIdent } from "../lib/schema";
import { assertValidWebhookUrl } from "../lib/webhooks";
import { requireAdmin, requireAuth, type AppVariables } from "../middleware/auth";

export const migrateRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

migrateRoutes.use("*", requireAuth, requireAdmin);

const MAX_ROWS_PER_COLLECTION = 1000;

const targetCredentialsSchema = z.object({
  target_url: z.string().trim().min(1, "Target instance URL is required.").max(500),
  target_api_key: z.string().trim().min(8, "Target API key is required.").max(500),
});

const migrateRequestSchema = targetCredentialsSchema.extend({
  mode: z.enum(["schema", "data", "both"]).default("schema"),
  collections: z.array(z.string().trim().min(1)).optional(),
});

function normalizeTargetOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  assertValidWebhookUrl(trimmed);
  const parsed = new URL(trimmed);
  return parsed.origin;
}

async function targetFetchJson<T>(
  origin: string,
  path: string,
  apiKey: string,
  init: RequestInit = {}
): Promise<{ status: number; ok: boolean; data: T | null; errorMessage: string | null }> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiKey}`);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(`${origin}${path}`, {
      ...init,
      headers,
      redirect: "manual",
    });
  } catch (err) {
    throw new HttpError(
      502,
      "TARGET_UNREACHABLE",
      `Could not connect to target instance "${origin}": ${err instanceof Error ? err.message : "network error"}`
    );
  }

  if (res.status >= 300 && res.status < 400) {
    throw new HttpError(
      400,
      "TARGET_REDIRECT_BLOCKED",
      `Target instance returned redirect (${res.status}). Use the final canonical HTTPS URL.`
    );
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  let errorMessage: string | null = null;
  if (!res.ok) {
    const errBody = parsed as { errors?: Array<{ message?: string }> } | null;
    errorMessage = errBody?.errors?.[0]?.message ?? `Target responded with HTTP ${res.status}`;
  }

  return { status: res.status, ok: res.ok, data: parsed as T | null, errorMessage };
}

/**
 * Sorts collections in topological foreign-key dependency order (referenced parent
 * tables first, referencing child tables after) so data inserts satisfy FK constraints.
 */
export function sortCollectionsByDependencies(
  schema: SchemaSnapshot,
  selectedNames: string[]
): string[] {
  const selectedSet = new Set(
    selectedNames.filter((name) => {
      const col = schema.collections[name];
      return Boolean(col && !col.isSystem && col.type !== "view");
    })
  );

  const deps = new Map<string, Set<string>>();
  for (const name of selectedSet) {
    deps.set(name, new Set());
  }

  for (const rel of schema.relations) {
    if (
      selectedSet.has(rel.manyCollection) &&
      selectedSet.has(rel.oneCollection) &&
      rel.manyCollection !== rel.oneCollection
    ) {
      deps.get(rel.manyCollection)!.add(rel.oneCollection);
    }
  }

  const ordered: string[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  function visit(name: string) {
    if (visited.has(name) || visiting.has(name)) return;
    visiting.add(name);
    for (const parent of deps.get(name) ?? []) {
      visit(parent);
    }
    visiting.delete(name);
    visited.add(name);
    ordered.push(name);
  }

  for (const name of Array.from(selectedSet).sort()) {
    visit(name);
  }

  return ordered;
}

function filterSnapshotCollections(
  full: PortableSchemaSnapshot,
  selectedNames?: string[]
): PortableSchemaSnapshot {
  if (!selectedNames || selectedNames.length === 0) return full;
  const allowed = new Set(selectedNames);
  return {
    ...full,
    collections: full.collections.filter((c) => allowed.has(c.collection)),
  };
}

migrateRoutes.post("/test", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = targetCredentialsSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Target URL and API key are required."
    );
  }

  const origin = normalizeTargetOrigin(parsed.data.target_url);
  const apiKey = parsed.data.target_api_key;

  const [healthRes, statusRes, schemaRes] = await Promise.all([
    targetFetchJson<{ status: string; service?: string }>(origin, "/api/health", apiKey),
    targetFetchJson<{ projectName?: string; initialized?: boolean }>(origin, "/api/auth/status", apiKey),
    targetFetchJson<{ data?: SchemaSnapshot }>(origin, "/api/schema", apiKey),
  ]);

  if (!healthRes.ok || (healthRes.data?.service !== "flatbase" && healthRes.data?.service !== "yunus")) {
    throw new HttpError(
      400,
      "INVALID_TARGET",
      "Target URL does not appear to be a running Flatbase instance."
    );
  }

  if (!schemaRes.ok) {
    throw new HttpError(
      schemaRes.status === 401 || schemaRes.status === 403 ? 403 : 502,
      "TARGET_AUTH_FAILED",
      schemaRes.errorMessage ?? "Target rejected the API key. Make sure it has admin (*) scope."
    );
  }

  const targetCollections = Object.values(schemaRes.data?.data?.collections ?? {})
    .filter((col) => !col.isSystem)
    .map((col) => col.collection);

  return c.json({
    data: {
      origin,
      project_name: statusRes.data?.projectName ?? "Flatbase Target",
      schema_version: schemaRes.data?.data?.version ?? 1,
      collection_count: targetCollections.length,
      collections: targetCollections,
    },
  });
});

export interface MigratePlanInput {
  target_url: string;
  target_api_key: string;
  mode: "schema" | "data" | "both";
  collections?: string[];
}

export async function previewMigration(db: D1Database, input: MigratePlanInput) {
  const origin = normalizeTargetOrigin(input.target_url);
  const apiKey = input.target_api_key;
  const sourceSchema = await getSchema(db);

  const allUserNames = Object.values(sourceSchema.collections)
    .filter((col) => !col.isSystem && col.type !== "view")
    .map((col) => col.collection);

  const requestedNames =
    input.collections && input.collections.length > 0 ? input.collections : allUserNames;

  const orderedNames = sortCollectionsByDependencies(sourceSchema, requestedNames);

  let schemaDiff: SchemaDiffResult | null = null;
  if (input.mode === "schema" || input.mode === "both") {
    const fullSnapshot = buildSchemaSnapshot(sourceSchema);
    const scopedSnapshot = filterSnapshotCollections(fullSnapshot, orderedNames);
    const diffRes = await targetFetchJson<{ data: SchemaDiffResult }>(
      origin,
      "/api/schema/diff",
      apiKey,
      {
        method: "POST",
        body: JSON.stringify(scopedSnapshot),
      }
    );
    if (!diffRes.ok || !diffRes.data?.data) {
      throw new HttpError(
        diffRes.status === 401 || diffRes.status === 403 ? 403 : 502,
        "TARGET_DIFF_FAILED",
        diffRes.errorMessage ?? "Failed to compute schema diff on target instance."
      );
    }
    schemaDiff = diffRes.data.data;
  }

  const dataPlan =
    input.mode === "data" || input.mode === "both"
      ? orderedNames.map((name) => {
          const col = sourceSchema.collections[name];
          const rowCount = col?.rowCount ?? 0;
          return {
            collection: name,
            row_count: rowCount,
            capped: rowCount > MAX_ROWS_PER_COLLECTION,
          };
        })
      : [];

  return {
    origin,
    mode: input.mode,
    schema_diff: schemaDiff,
    data_plan: dataPlan,
    total_rows: dataPlan.reduce(
      (acc, item) => acc + Math.min(item.row_count, MAX_ROWS_PER_COLLECTION),
      0
    ),
    max_rows_per_collection: MAX_ROWS_PER_COLLECTION,
  };
}

export async function runMigration(
  db: D1Database,
  user: Parameters<typeof logActivity>[1]["user"],
  input: MigratePlanInput,
  sourceLabel = "Settings"
) {
  const origin = normalizeTargetOrigin(input.target_url);
  const apiKey = input.target_api_key;
  const sourceSchema = await getSchema(db);

  const allUserNames = Object.values(sourceSchema.collections)
    .filter((col) => !col.isSystem && col.type !== "view")
    .map((col) => col.collection);

  const requestedNames =
    input.collections && input.collections.length > 0 ? input.collections : allUserNames;

  const orderedNames = sortCollectionsByDependencies(sourceSchema, requestedNames);

  let schemaResult: { applied_sql_count: number; skipped_destructive: number } | null = null;
  if (input.mode === "schema" || input.mode === "both") {
    const fullSnapshot = buildSchemaSnapshot(sourceSchema);
    const scopedSnapshot = filterSnapshotCollections(fullSnapshot, orderedNames);
    const applyRes = await targetFetchJson<{
      data?: { sql?: string[]; skippedDestructive?: unknown[] };
    }>(origin, "/api/schema/apply", apiKey, {
      method: "POST",
      body: JSON.stringify({
        snapshot: scopedSnapshot,
        allowDestructive: false,
      }),
    });
    if (!applyRes.ok) {
      throw new HttpError(
        applyRes.status === 401 || applyRes.status === 403 ? 403 : 502,
        "TARGET_SCHEMA_APPLY_FAILED",
        applyRes.errorMessage ?? "Failed to apply schema snapshot on target instance."
      );
    }
    schemaResult = {
      applied_sql_count: applyRes.data?.data?.sql?.length ?? 0,
      skipped_destructive: applyRes.data?.data?.skippedDestructive?.length ?? 0,
    };
  }

  const dataResults: Array<{
    collection: string;
    total: number;
    inserted: number;
    skipped: number;
    failed: number;
    last_error: string | null;
  }> = [];

  if (input.mode === "data" || input.mode === "both") {
    for (const colName of orderedNames) {
      const col = sourceSchema.collections[colName];
      if (!col) continue;

      const rowsRes = await db
        .prepare(`SELECT * FROM ${quoteIdent(colName)} LIMIT ?`)
        .bind(MAX_ROWS_PER_COLLECTION)
        .all<Record<string, unknown>>();

      const rows = rowsRes.results ?? [];
      let inserted = 0;
      let skipped = 0;
      let failed = 0;
      let lastError: string | null = null;

      for (const row of rows) {
        const res = await targetFetchJson(origin, `/api/items/${colName}`, apiKey, {
          method: "POST",
          body: JSON.stringify(row),
        });
        if (res.ok) {
          inserted++;
        } else if (res.status === 409) {
          skipped++;
        } else {
          failed++;
          lastError = res.errorMessage;
        }
      }

      dataResults.push({
        collection: colName,
        total: rows.length,
        inserted,
        skipped,
        failed,
        last_error: lastError,
      });
    }
  }

  await logActivity(db, {
    action: "update",
    collection: "_cms_settings",
    item: origin,
    user,
    comment: `Migrated ${input.mode} to ${origin} via ${sourceLabel}`,
    payload: {
      mode: input.mode,
      collections: orderedNames,
      schema: schemaResult,
      data: dataResults.map((d) => ({
        collection: d.collection,
        inserted: d.inserted,
        skipped: d.skipped,
        failed: d.failed,
      })),
    },
  });

  return {
    origin,
    mode: input.mode,
    schema: schemaResult,
    data: dataResults,
  };
}

migrateRoutes.post("/preview", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = migrateRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid migration preview payload."
    );
  }
  const result = await previewMigration(c.env.DB, parsed.data);
  return c.json({ data: result });
});

migrateRoutes.post("/run", async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = migrateRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid migration payload."
    );
  }
  const result = await runMigration(c.env.DB, user, parsed.data, "Settings");
  return c.json({ data: result });
});
