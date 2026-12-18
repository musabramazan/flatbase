import { Hono } from "hono";
import type { FilterRule } from "@shared/types";
import { logActivity } from "../lib/activity";
import { assertCollection, HttpError } from "../lib/db";
import { dispatchFlows } from "../lib/flows";
import {
  compileFilter,
  compileUserFilterWithRbac,
  escapeLike,
  type QueryContext,
} from "../lib/query";
import { assertPermission, getEffectivePermission, getReadableCollections } from "../lib/rbac";
import { dispatchRealtime } from "../lib/realtime";
import {
  buildSelectClause,
  hydrateRows,
  insertItemWithRbac,
  parseFieldsParam,
  updateItemWithRbac,
} from "../lib/relations";
import { recordRevision } from "../lib/revisions";
import { getSchema, quoteIdent } from "../lib/schema";
import { applyAutoTenantFilter } from "../lib/tenants";
import { dispatchWebhooks } from "../lib/webhooks";
import { requireAuth, type AppContext, type AppVariables } from "../middleware/auth";

export const mcpRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const MCP_PROTOCOL_VERSION = "2025-03-26";

interface McpToolDef {
  name: string;
  description: string;
  readOnly: boolean;
  adminOnly?: boolean;
  inputSchema: Record<string, unknown>;
}

const ALL_TOOLS: McpToolDef[] = [
  {
    name: "list_collections",
    description: "List all readable collections in the Yunus D1 database with field counts and relations.",
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "describe_collection",
    description: "Inspect the schema, field types, status choices, and relations of a specific collection.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "Table/collection name" },
      },
      required: ["collection"],
    },
  },
  {
    name: "query_items",
    description: "Query items in a collection with optional search, JSON filter AST, sort, fields, and pagination.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        search: { type: "string" },
        filter: { type: "object", description: "Directus-style JSON filter AST" },
        sort: { type: "string", description: "Comma-separated sort fields, prefix '-' for DESC" },
        fields: { type: "string", description: "Field projection, e.g. '*,author_id.name'" },
        limit: { type: "number", minimum: 1, maximum: 100 },
        offset: { type: "number", minimum: 0 },
      },
      required: ["collection"],
    },
  },
  {
    name: "get_item",
    description: "Fetch a single item by primary key from a collection.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        id: { type: ["string", "number"] },
        fields: { type: "string" },
      },
      required: ["collection", "id"],
    },
  },
  {
    name: "create_item",
    description: "Create a new record in a collection (RBAC and write-scope enforced).",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        data: { type: "object" },
      },
      required: ["collection", "data"],
    },
  },
  {
    name: "update_item",
    description: "Update an existing record by primary key (RBAC and write-scope enforced).",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        id: { type: ["string", "number"] },
        data: { type: "object" },
      },
      required: ["collection", "id", "data"],
    },
  },
  {
    name: "delete_item",
    description: "Delete a record by primary key (RBAC and write-scope enforced).",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        id: { type: ["string", "number"] },
      },
      required: ["collection", "id"],
    },
  },
  {
    name: "list_files",
    description: "List uploaded R2 files with metadata, MIME types, sizes, and asset URLs.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string" },
        limit: { type: "number", minimum: 1, maximum: 50 },
      },
    },
  },
];

function canWriteWithScopes(scopes: string[] | null): boolean {
  if (!scopes) return true;
  return scopes.includes("*") || scopes.includes("write");
}

function visibleToolsForCaller(isAdmin: boolean, scopes: string[] | null) {
  const allowWrite = canWriteWithScopes(scopes);
  return ALL_TOOLS.filter((t) => {
    if (t.adminOnly && !isAdmin) return false;
    if (!t.readOnly && !allowWrite) return false;
    return true;
  }).map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

mcpRoutes.use("*", requireAuth);

mcpRoutes.get("/info", async (c) => {
  const user = c.get("user")!;
  const scopes = c.get("apiKeyScopes");
  const origin = new URL(c.req.url).origin;
  const endpoint = `${origin}/api/mcp`;

  return c.json({
    data: {
      endpoint,
      protocol_version: MCP_PROTOCOL_VERSION,
      transport: "streamable-http",
      tools: visibleToolsForCaller(user.admin_access, scopes),
    },
  });
});

mcpRoutes.post("/", async (c) => {
  const user = c.get("user")!;
  const scopes = c.get("apiKeyScopes");

  const body = (await c.req.json().catch(() => null)) as {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: Record<string, unknown>;
  } | null;

  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return c.json(jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request."), 400);
  }

  const { id, method, params } = body;

  if (method === "notifications/initialized") {
    return c.body(null, 202);
  }

  if (method === "ping") {
    return c.json(jsonRpcResult(id, {}));
  }

  if (method === "initialize") {
    return c.json(
      jsonRpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "yunus-cms", version: "1.0.0" },
      })
    );
  }

  if (method === "tools/list") {
    return c.json(
      jsonRpcResult(id, {
        tools: visibleToolsForCaller(user.admin_access, scopes),
      })
    );
  }

  if (method === "tools/call") {
    const toolName = typeof params?.name === "string" ? params.name : "";
    const args =
      params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    const def = ALL_TOOLS.find((t) => t.name === toolName);
    if (!def) {
      return c.json(jsonRpcError(id, -32602, `Unknown tool "${toolName}".`), 400);
    }
    if (def.adminOnly && !user.admin_access) {
      return c.json(jsonRpcError(id, -32003, "Administrator access is required for this tool."), 403);
    }
    if (!def.readOnly && !canWriteWithScopes(scopes)) {
      return c.json(
        jsonRpcError(id, -32003, "This API key is read-only and cannot invoke write tools."),
        403
      );
    }

    try {
      const resultData = await executeMcpTool(c, toolName, args);
      return c.json(
        jsonRpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(resultData, null, 2) }],
          structuredContent: resultData,
        })
      );
    } catch (err) {
      const message =
        err instanceof HttpError || err instanceof Error ? err.message : "Tool execution failed.";
      return c.json(
        jsonRpcResult(id, {
          isError: true,
          content: [{ type: "text", text: message }],
        })
      );
    }
  }

  return c.json(jsonRpcError(id, -32601, `Method "${method}" not found.`), 404);
});

async function executeMcpTool(
  c: AppContext,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const user = c.get("user")!;
  const ctx: QueryContext = { user, nowIso: new Date().toISOString() };

  if (toolName === "list_collections") {
    const [schema, readable] = await Promise.all([
      getSchema(c.env.DB),
      getReadableCollections(c.env.DB, user),
    ]);
    const collections = Object.values(schema.collections)
      .filter((col) => !col.isSystem && (readable === "*" || readable.has(col.collection)))
      .map((col) => ({
        collection: col.collection,
        type: col.type,
        primaryKey: col.primaryKey,
        fieldCount: col.fields.length,
        note: col.note,
      }));
    return { collections, relations: schema.relations };
  }

  if (toolName === "describe_collection") {
    const name = String(args.collection ?? "");
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const perm = await getEffectivePermission(c.env.DB, user, col.collection, "read");
    if (!perm.allowed) {
      throw new HttpError(403, "FORBIDDEN", `No read access to "${col.collection}".`);
    }
    const allowedSet = perm.fields === "*" ? null : new Set(perm.fields);
    return {
      collection: col.collection,
      type: col.type,
      primaryKey: col.primaryKey,
      note: col.note,
      fields: allowedSet ? col.fields.filter((f) => allowedSet.has(f.name)) : col.fields,
      relations: schema.relations.filter(
        (r) => r.manyCollection === col.collection || r.oneCollection === col.collection
      ),
    };
  }

  if (toolName === "query_items") {
    const name = String(args.collection ?? "");
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const perm = await assertPermission(c.env.DB, user, col.collection, "read");

    const limit = Math.min(100, Math.max(1, Number(args.limit ?? 25)));
    const offset = Math.max(0, Number(args.offset ?? 0));
    const fieldTree = parseFieldsParam(typeof args.fields === "string" ? args.fields : undefined);
    const { selectSql } = buildSelectClause(schema, col, fieldTree, perm.fields, "t0");

    const clauses: string[] = [];
    const bindings: unknown[] = [];

    const effectiveFilter = applyAutoTenantFilter(col, user, perm.filter);
    const policyWhere = compileFilter(schema, col, effectiveFilter, ctx, "t0");
    if (policyWhere.sql) {
      clauses.push(`(${policyWhere.sql})`);
      bindings.push(...policyWhere.bindings);
    }

    if (args.filter && typeof args.filter === "object" && !Array.isArray(args.filter)) {
      const userWhere = await compileUserFilterWithRbac(
        c.env.DB,
        schema,
        col,
        args.filter as FilterRule,
        perm.fields,
        ctx,
        "t0"
      );
      if (userWhere.sql) {
        clauses.push(`(${userWhere.sql})`);
        bindings.push(...userWhere.bindings);
      }
    }

    if (typeof args.search === "string" && args.search.trim()) {
      const allowedFields = perm.fields === "*" ? null : new Set(perm.fields);
      const searchable = col.fields.filter(
        (f) =>
          (f.dataType === "string" || f.dataType === "text") &&
          (!allowedFields || allowedFields.has(f.name))
      );
      if (searchable.length > 0) {
        const likeVal = `%${escapeLike(args.search.trim())}%`;
        clauses.push(
          `(${searchable
            .map((f) => `${quoteIdent("t0")}.${quoteIdent(f.name)} LIKE ? ESCAPE '\\'`)
            .join(" OR ")})`
        );
        for (let i = 0; i < searchable.length; i++) bindings.push(likeVal);
      }
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    let orderSql = "";
    if (typeof args.sort === "string" && args.sort.trim()) {
      const allowedFields = perm.fields === "*" ? null : new Set(perm.fields);
      const parts = args.sort
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const validCols = new Set(col.fields.map((f) => f.name));
      const orderClauses: string[] = [];
      for (const p of parts) {
        const desc = p.startsWith("-");
        const fieldName = desc ? p.slice(1) : p;
        if (validCols.has(fieldName) && (!allowedFields || allowedFields.has(fieldName))) {
          orderClauses.push(`${quoteIdent("t0")}.${quoteIdent(fieldName)} ${desc ? "DESC" : "ASC"}`);
        }
      }
      if (orderClauses.length > 0) orderSql = `ORDER BY ${orderClauses.join(", ")}`;
    }

    const rowsRes = await c.env.DB.prepare(
      `SELECT ${selectSql} FROM ${quoteIdent(col.collection)} AS "t0" ${whereSql} ${orderSql} LIMIT ? OFFSET ?`
    )
      .bind(...bindings, limit, offset)
      .all<Record<string, unknown>>();

    const hydrated = await hydrateRows(
      c.env.DB,
      schema,
      col,
      rowsRes.results ?? [],
      fieldTree,
      perm.fields,
      ctx,
      0
    );

    return { collection: col.collection, count: hydrated.length, data: hydrated };
  }

  if (toolName === "get_item") {
    const name = String(args.collection ?? "");
    const rawId = String(args.id ?? "");
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const perm = await assertPermission(c.env.DB, user, col.collection, "read");
    if (!col.primaryKey) {
      throw new HttpError(400, "MISSING_PRIMARY_KEY", `Collection "${col.collection}" has no primary key.`);
    }
    const fieldTree = parseFieldsParam(typeof args.fields === "string" ? args.fields : undefined);
    const { selectSql } = buildSelectClause(schema, col, fieldTree, perm.fields, "t0");
    const effectiveFilter = applyAutoTenantFilter(col, user, perm.filter);
    const policyWhere = compileFilter(schema, col, effectiveFilter, ctx, "t0");
    const whereSql = policyWhere.sql
      ? `${quoteIdent("t0")}.${quoteIdent(col.primaryKey)} = ? AND (${policyWhere.sql})`
      : `${quoteIdent("t0")}.${quoteIdent(col.primaryKey)} = ?`;

    const row = await c.env.DB.prepare(
      `SELECT ${selectSql} FROM ${quoteIdent(col.collection)} AS "t0" WHERE ${whereSql}`
    )
      .bind(rawId, ...policyWhere.bindings)
      .first<Record<string, unknown>>();

    if (!row) {
      throw new HttpError(404, "ITEM_NOT_FOUND", `Item "${rawId}" not found in "${col.collection}".`);
    }
    const hydrated = await hydrateRows(c.env.DB, schema, col, [row], fieldTree, perm.fields, ctx, 0);
    return { data: hydrated[0] };
  }

  if (toolName === "create_item") {
    const name = String(args.collection ?? "");
    const data = args.data as Record<string, unknown> | undefined;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new HttpError(400, "INVALID_PAYLOAD", "Argument 'data' must be an object.");
    }
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const created = await insertItemWithRbac(c.env.DB, schema, col, data, ctx);
    const pkVal = col.primaryKey ? created[col.primaryKey] : null;
    if (pkVal !== undefined && pkVal !== null) {
      await recordRevision(c.env.DB, {
        collection: col.collection,
        item: String(pkVal),
        action: "create",
        data: created,
        user,
      });
    }
    await logActivity(c.env.DB, {
      action: "create",
      collection: col.collection,
      item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
      user,
      comment: "Created via MCP",
    });
    dispatchWebhooks(c, {
      action: "create",
      collection: col.collection,
      item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
      user,
      payload: created,
    });
    dispatchRealtime(c, {
      action: "create",
      collection: col.collection,
      item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
      user,
    });
    dispatchFlows(c, {
      action: "create",
      collection: col.collection,
      item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
      payload: created,
      user,
    });
    return { data: created };
  }

  if (toolName === "update_item") {
    const name = String(args.collection ?? "");
    const rawId = String(args.id ?? "");
    const data = args.data as Record<string, unknown> | undefined;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new HttpError(400, "INVALID_PAYLOAD", "Argument 'data' must be an object.");
    }
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const updated = await updateItemWithRbac(c.env.DB, schema, col, rawId, data, ctx);
    await recordRevision(c.env.DB, {
      collection: col.collection,
      item: rawId,
      action: "update",
      data: updated,
      delta: data,
      user,
    });
    await logActivity(c.env.DB, {
      action: "update",
      collection: col.collection,
      item: rawId,
      user,
      comment: "Updated via MCP",
    });
    dispatchRealtime(c, { action: "update", collection: col.collection, item: rawId, user });
    dispatchFlows(c, { action: "update", collection: col.collection, item: rawId, payload: updated, user });
    return { data: updated };
  }

  if (toolName === "delete_item") {
    const name = String(args.collection ?? "");
    const rawId = String(args.id ?? "");
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const perm = await assertPermission(c.env.DB, user, col.collection, "delete");
    if (!col.primaryKey) {
      throw new HttpError(400, "MISSING_PRIMARY_KEY", `Collection "${col.collection}" has no primary key.`);
    }
    const effectiveDeleteFilter = applyAutoTenantFilter(col, user, perm.filter);
    const policyWhere = compileFilter(schema, col, effectiveDeleteFilter, ctx, col.collection);
    const whereSql = policyWhere.sql
      ? `${quoteIdent(col.primaryKey)} = ? AND (${policyWhere.sql})`
      : `${quoteIdent(col.primaryKey)} = ?`;
    const res = await c.env.DB.prepare(
      `DELETE FROM ${quoteIdent(col.collection)} WHERE ${whereSql}`
    )
      .bind(rawId, ...policyWhere.bindings)
      .run();
    if ((res.meta.changes ?? 0) === 0) {
      throw new HttpError(404, "ITEM_NOT_FOUND", `Item "${rawId}" not found.`);
    }
    await logActivity(c.env.DB, {
      action: "delete",
      collection: col.collection,
      item: rawId,
      user,
      comment: "Deleted via MCP",
    });
    dispatchRealtime(c, { action: "delete", collection: col.collection, item: rawId, user });
    return { deleted: true, collection: col.collection, id: rawId };
  }

  if (toolName === "list_files") {
    const limit = Math.min(50, Math.max(1, Number(args.limit ?? 20)));
    const search = typeof args.search === "string" ? args.search.trim() : "";
    const rows = search
      ? await c.env.DB.prepare(
          `SELECT id, filename_download, title, type, filesize, uploaded_on
           FROM _cms_files
           WHERE filename_download LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
           ORDER BY uploaded_on DESC LIMIT ?`
        )
          .bind(`%${escapeLike(search)}%`, `%${escapeLike(search)}%`, limit)
          .all()
      : await c.env.DB.prepare(
          `SELECT id, filename_download, title, type, filesize, uploaded_on
           FROM _cms_files ORDER BY uploaded_on DESC LIMIT ?`
        )
          .bind(limit)
          .all();
    return {
      files: (rows.results ?? []).map((f: Record<string, unknown>) => ({
        ...f,
        url: `/api/assets/${f.id}`,
      })),
    };
  }

  throw new HttpError(400, "UNKNOWN_TOOL", `Unhandled tool "${toolName}".`);
}
