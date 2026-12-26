import { Hono } from "hono";
import type { CreateFieldInput, FilterRule, SchemaSnapshot, SupportedSqlType } from "@shared/types";
import { FLATBASE_VERSION } from "@shared/version";
import { logActivity } from "../lib/activity";
import {
  buildSchemaSnapshot,
  generateTypedClientSdk,
  generateTypeScriptTypes,
} from "../lib/codegen";
import { assertCollection, HttpError, hydrateRecordScalars } from "../lib/db";
import { addField, createCollection } from "../lib/ddl";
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
  prepareDeleteWithRbac,
  prepareScalarInsertWithRbac,
  prepareScalarUpdateWithRbac,
  updateItemWithRbac,
} from "../lib/relations";
import { recordRevision } from "../lib/revisions";
import { getSchema, quoteIdent } from "../lib/schema";
import { applyAutoTenantFilter, hasMultitenancy } from "../lib/tenants";
import { assertValidWebhookUrl, dispatchWebhooks } from "../lib/webhooks";
import { previewMigration, runMigration } from "./migrate";
import {
  loadSitesForTenantOrGlobal,
  saveSitesForTenantOrGlobal,
  visualEditorSiteSchema,
} from "./preview";
import { hasCollectionScope, requireAuth, type AppContext, type AppVariables } from "../middleware/auth";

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
    description: "List all readable collections in the Flatbase D1 database with field counts and relations.",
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
  {
    name: "aggregate_items",
    description:
      "Run SQL aggregations (count, sum, avg, min, max) with optional group_by and filter AST.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        metric: { type: "string", enum: ["count", "sum", "avg", "min", "max"] },
        field: { type: "string", description: "Column name or '*' for count" },
        group_by: { type: "string", description: "Optional column name to group by" },
        filter: { type: "object", description: "Optional JSON filter AST" },
      },
      required: ["collection", "metric"],
    },
  },
  {
    name: "get_typescript_types",
    description: "Generate TypeScript row interfaces for all readable collections in the D1 schema.",
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_typed_sdk",
    description:
      "Generate the zero-dependency TypeScript Flatbase Client SDK (CRUD, signed R2 URLs, Realtime subscribe) ready to write into a frontend repo.",
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_collection",
    description:
      "Admin builder tool: create a new D1 table/collection with optional initial fields, status column, timestamps, and foreign keys.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "Lowercase snake_case table name" },
        primaryKeyType: { type: "string", enum: ["autoincrement", "uuid"] },
        includeStatus: { type: "boolean" },
        includeTimestamps: { type: "boolean" },
        note: { type: "string" },
        ifNotExists: { type: "boolean", description: "Return existing collection instead of 409 if already present" },
        publicCacheTtl: { type: "number", minimum: 0, maximum: 86400 },
        publicWriteRateLimit: { type: "number", minimum: 1, maximum: 10000 },
        requireTurnstile: { type: "boolean" },
        fields: {
          type: "array",
          description: "Optional additional columns to add right after table creation",
          items: {
            type: "object",
            properties: {
              field: { type: "string" },
              sqlType: { type: "string", enum: ["TEXT", "INTEGER", "REAL", "BOOLEAN"] },
              nullable: { type: "boolean" },
              defaultValue: { type: "string" },
              isUnique: { type: "boolean" },
              note: { type: "string" },
              choices: { type: "array", items: { type: "string" } },
              foreignKey: {
                type: "object",
                properties: {
                  table: { type: "string" },
                  column: { type: "string" },
                  onDelete: { type: "string", enum: ["CASCADE", "SET NULL", "RESTRICT", "NO ACTION"] },
                },
                required: ["table"],
              },
            },
            required: ["field", "sqlType"],
          },
        },
      },
      required: ["collection"],
    },
  },
  {
    name: "add_field",
    description:
      "Admin builder tool: add a new column (including optional foreign key or choices) to an existing user collection.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string" },
        field: { type: "string" },
        sqlType: { type: "string", enum: ["TEXT", "INTEGER", "REAL", "BOOLEAN"] },
        nullable: { type: "boolean" },
        defaultValue: { type: "string" },
        isUnique: { type: "boolean" },
        note: { type: "string" },
        choices: { type: "array", items: { type: "string" } },
        foreignKey: {
          type: "object",
          properties: {
            table: { type: "string" },
            column: { type: "string" },
            onDelete: { type: "string", enum: ["CASCADE", "SET NULL", "RESTRICT", "NO ACTION"] },
          },
          required: ["table"],
        },
      },
      required: ["collection", "field", "sqlType"],
    },
  },
  {
    name: "export_schema_snapshot",
    description: "Admin builder tool: export a portable JSON schema snapshot of all user collections.",
    readOnly: true,
    adminOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_roles_and_policies",
    description: "Admin builder tool: list all RBAC roles, policies, and collection permissions.",
    readOnly: true,
    adminOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "upsert_permission",
    description:
      "Admin builder tool: create or update an RBAC permission rule (field allowlist, row-level filter AST, validation, presets) for a policy, collection, and action.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        policy_id: { type: "string" },
        collection: { type: "string" },
        action: { type: "string", enum: ["create", "read", "update", "delete"] },
        fields: {
          description: "'*' or array of allowed column names",
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
        },
        permissions: { type: "object", description: "Row-level filter AST (supports $CURRENT_USER, $CURRENT_TENANT)" },
        validation: { type: "object" },
        presets: { type: "object" },
      },
      required: ["policy_id", "collection", "action"],
    },
  },
  {
    name: "batch_permissions",
    description:
      "Admin builder tool: atomically upsert or disable up to 200 RBAC permission rules in a single D1 batch transaction.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        permissions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              policy_id: { type: "string" },
              collection: { type: "string" },
              action: { type: "string", enum: ["create", "read", "update", "delete"] },
              enabled: { type: "boolean" },
              fields: { type: "array", items: { type: "string" } },
              permissions: { type: "object" },
              validation: { type: "object" },
              presets: { type: "object" },
            },
            required: ["policy_id", "collection", "action", "enabled"],
          },
        },
      },
      required: ["permissions"],
    },
  },
  {
    name: "batch_write",
    description:
      "Atomically execute up to 100 create/update/delete item operations across collections in a single D1 transaction (per-op RBAC & tenant isolation enforced).",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["create", "update", "delete"] },
              collection: { type: "string" },
              id: { type: ["string", "number"] },
              data: { type: "object" },
            },
            required: ["op", "collection"],
          },
        },
      },
      required: ["operations"],
    },
  },
  {
    name: "list_tenants",
    description: "Admin builder tool: list all configured multi-tenant workspaces in _cms_tenants.",
    readOnly: true,
    adminOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_tenant",
    description: "Admin builder tool: create a new tenant workspace in _cms_tenants.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        slug: { type: "string", description: "Lowercase slug (a-z, 0-9, -)" },
        status: { type: "string", enum: ["active", "suspended"] },
      },
      required: ["name", "slug"],
    },
  },
  {
    name: "list_flows",
    description: "Admin builder tool: list all configured automation Flows in _cms_flows.",
    readOnly: true,
    adminOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_flow",
    description:
      "Admin builder tool: create an event, schedule, or manual Flow automation (SSRF-checked for http_request steps).",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["active", "inactive"] },
        trigger_type: { type: "string", enum: ["event", "schedule", "manual"] },
        trigger_config: { type: "object" },
        operations: { type: "array", items: { type: "object" } },
      },
      required: ["name", "trigger_type", "operations"],
    },
  },
  {
    name: "create_webhook",
    description:
      "Admin builder tool: create an HMAC-SHA256 signed webhook (SSRF-checked URL) for collection events.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        url: { type: "string" },
        method: { type: "string", enum: ["POST", "PUT", "PATCH"] },
        collections: { type: "array", items: { type: "string" } },
        actions: { type: "array", items: { type: "string", enum: ["create", "update", "delete"] } },
        secret: { type: "string" },
        status: { type: "string", enum: ["active", "inactive"] },
      },
      required: ["name", "url", "collections", "actions"],
    },
  },
  {
    name: "preview_migration",
    description:
      "Admin builder tool (dry-run): compute a non-destructive schema diff and topological data copy plan against a target Flatbase instance URL. Never stores target_api_key.",
    readOnly: true,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        target_url: { type: "string", description: "Deployed HTTPS URL of target Flatbase instance" },
        target_api_key: { type: "string", description: "Target admin (*) API key (ephemeral, never stored)" },
        mode: { type: "string", enum: ["schema", "data", "both"] },
        collections: { type: "array", items: { type: "string" } },
      },
      required: ["target_url", "target_api_key"],
    },
  },
  {
    name: "run_migration",
    description:
      "Admin builder tool (guarded): migrate non-destructive schema and/or data to a target Flatbase instance. Always run preview_migration first and pass confirm_target_origin matching the exact target origin.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        target_url: { type: "string", description: "Deployed HTTPS URL of target Flatbase instance" },
        target_api_key: { type: "string", description: "Target admin (*) API key (ephemeral, never stored)" },
        confirm_target_origin: {
          type: "string",
          description: "Safety guardrail: must exactly match the normalized target origin (e.g. https://prod-flatbase.workers.dev)",
        },
        mode: { type: "string", enum: ["schema", "data", "both"] },
        collections: { type: "array", items: { type: "string" } },
      },
      required: ["target_url", "target_api_key", "confirm_target_origin"],
    },
  },
  {
    name: "configure_visual_editor_site",
    description:
      "Register or update a Visual Editor site configuration (previewUrl, allowedOrigins, pages, quickDrawers, locales) for the current workspace/tenant. Admin-only.",
    readOnly: false,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Unique site slug (e.g. 'marketing-site')." },
        name: { type: "string", description: "Display name (e.g. 'Main Marketing Site')." },
        previewUrl: { type: "string", description: "Preview URL (e.g. 'https://example.com')." },
        allowedOrigins: {
          type: "array",
          items: { type: "string" },
          description: "Exact http:// or https:// origins allowed to exchange postMessage events (no wildcards).",
        },
        pages: {
          type: "object",
          description: "Optional { collection, pathField, titleField?, statusField? } for Page Switcher & Publish.",
        },
        quickDrawers: {
          type: "array",
          description: "Optional off-canvas quick drawers [{ label, collection, item?, fields? }].",
        },
        locales: {
          type: "array",
          description: "Optional locale switcher entries [{ code, label, dir?, mode?, param? }].",
        },
      },
      required: ["id", "name", "previewUrl", "allowedOrigins"],
    },
  },
  {
    name: "verify_visual_editing",
    description:
      "Diagnostic check for a Visual Editor site: fetches previewUrl (SSRF-guarded), inspects CSP frame-ancestors and X-Frame-Options headers, and checks for data-flatbase markers. Admin-only.",
    readOnly: true,
    adminOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        site_id: { type: "string", description: "Registered Visual Editor site ID." },
        preview_url: { type: "string", description: "Optional explicit preview URL to check." },
      },
    },
  },
];

const MCP_PROMPTS = [
  {
    name: "cmsify_site",
    description:
      "Playbook to convert any static or AI-generated frontend (Nuxt, Next.js, Astro, Vite, HTML) into a Flatbase-backed, visually editable site with zero layout lock-in.",
    arguments: [
      { name: "site_name", description: "Human-friendly site name (e.g. 'Draftwrap Landing')", required: false },
      { name: "framework", description: "Frontend framework (e.g. 'Nuxt', 'Next.js', 'Astro', 'HTML')", required: false },
      { name: "preview_url", description: "Preview or production site URL (e.g. 'https://draftwrap.com')", required: false },
    ],
  },
] as const;

function buildCmsifyPromptText(
  flatbaseOrigin: string,
  args: Record<string, unknown>
): string {
  const siteName = typeof args.site_name === "string" && args.site_name.trim() ? args.site_name.trim() : "My Site";
  const framework = typeof args.framework === "string" && args.framework.trim() ? args.framework.trim() : "your frontend framework";
  const previewUrl =
    typeof args.preview_url === "string" && args.preview_url.trim()
      ? args.preview_url.trim()
      : "http://localhost:3000";

  return [
    `Convert "${siteName}" (${framework}) into a Flatbase-backed, visually editable site connected to ${flatbaseOrigin}.`,
    "",
    "Follow these steps strictly in order:",
    "1. **Audit editable content**: Identify hardcoded copy (hero headlines, subheadings, CTAs, feature cards, FAQs, SEO metadata), hero/content images (skip small UI icons/SVGs), and any lead/contact forms.",
    "2. **Provision schema & RBAC in 1-2 calls**:",
    "   - Call `create_collection` (with UUID primary keys and `status` choices `['draft', 'published']`) for your content collections (e.g. `pages`, `landing_sections`, `site_settings`).",
    "   - Call `batch_permissions` to grant `public_policy` read access filtered to `{ status: { _eq: 'published' } }` (and create access on form submission collections if needed).",
    "3. **Seed initial content**: Upload content images via Flatbase R2 (`/api/files`) and insert the existing site copy into Flatbase via `batch_write` so the site looks identical before and after.",
    "4. **Wire the typed SDK**: Fetch `/api/schema/sdk.ts` via `get_typed_sdk`, initialize `createFlatbaseClient({ baseUrl, publishableKey })`, and replace hardcoded copy with live fetches.",
    "5. **Wire `@flatbase/visual-editing`**:",
    "   - Add `data-flatbase` attributes using `setAttr({ collection, item, fields, label })` on editable DOM containers without breaking layout or animations.",
    `   - Call \`apply({ flatbaseUrl: "${flatbaseOrigin}", onPreviewToken: (token) => { client.setPreviewToken(token); refresh(); }, onSaved: () => refresh() })\` once in the root layout (no-ops automatically for normal visitors).`,
    `   - Add HTTP response header \`Content-Security-Policy: frame-ancestors ${flatbaseOrigin}\` (and remove any \`X-Frame-Options: DENY\` header) on the frontend.`,
    `6. **Register & verify**: Call \`configure_visual_editor_site\` with \`previewUrl: "${previewUrl}"\` and exact \`allowedOrigins\`, then call \`verify_visual_editing\` to confirm headers and \`data-flatbase\` markers pass.`,
  ].join("\n");
}

function canWriteWithScopes(scopes: string[] | null): boolean {
  if (!scopes) return true;
  return scopes.includes("*") || scopes.includes("write");
}

function canAdminWithScopes(scopes: string[] | null): boolean {
  if (!scopes) return true;
  return scopes.includes("*");
}

function visibleToolsForCaller(isAdmin: boolean, scopes: string[] | null) {
  const allowWrite = canWriteWithScopes(scopes);
  const allowAdmin = isAdmin && canAdminWithScopes(scopes);
  return ALL_TOOLS.filter((t) => {
    if (t.adminOnly && !allowAdmin) return false;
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
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "flatbase", version: FLATBASE_VERSION },
      })
    );
  }

  if (method === "prompts/list") {
    return c.json(
      jsonRpcResult(id, {
        prompts: MCP_PROMPTS,
      })
    );
  }

  if (method === "prompts/get") {
    const promptName = typeof params?.name === "string" ? params.name : "";
    const promptArgs =
      params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    if (promptName !== "cmsify_site") {
      return c.json(jsonRpcError(id, -32602, `Unknown prompt "${promptName}".`), 400);
    }
    const flatbaseOrigin = new URL(c.req.url).origin;
    return c.json(
      jsonRpcResult(id, {
        description: MCP_PROMPTS[0].description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: buildCmsifyPromptText(flatbaseOrigin, promptArgs),
            },
          },
        ],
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
    if (def.adminOnly && (!user.admin_access || !canAdminWithScopes(scopes))) {
      return c.json(
        jsonRpcError(
          id,
          -32003,
          "Administrator access with full (*) scope is required for this builder tool."
        ),
        403
      );
    }
    if (!def.readOnly && !canWriteWithScopes(scopes)) {
      const targetCol = typeof args.collection === "string" ? args.collection : "";
      const actionMap: Record<string, "create" | "update" | "delete" | undefined> = {
        create_item: "create",
        update_item: "update",
        delete_item: "delete",
      };
      const mappedAction = actionMap[toolName];
      if (!mappedAction || !targetCol || !hasCollectionScope(scopes, targetCol, mappedAction)) {
        return c.json(
          jsonRpcError(id, -32003, "This API key does not have write scope for this tool."),
          403
        );
      }
    }
    if (def.readOnly && scopes && !scopes.includes("*")) {
      const readColTools = new Set(["describe_collection", "query_items", "get_item", "aggregate_items"]);
      if (readColTools.has(toolName)) {
        const targetCol = typeof args.collection === "string" ? args.collection : "";
        if (!targetCol || !hasCollectionScope(scopes, targetCol, "read")) {
          return c.json(
            jsonRpcError(id, -32003, `This API key does not have "${targetCol}:read" scope.`),
            403
          );
        }
      }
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
    const keyScopes = c.get("apiKeyScopes");
    if (keyScopes && !keyScopes.includes("*") && !keyScopes.includes("read") && !keyScopes.includes("write")) {
      throw new HttpError(403, "INSUFFICIENT_SCOPE", "API key requires 'read', 'write', or '*' scope to list files.");
    }
    const limit = Math.min(50, Math.max(1, Number(args.limit ?? 20)));
    const search = typeof args.search === "string" ? args.search.trim() : "";
    const mt = await hasMultitenancy(c.env.DB);
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (mt && (!user.admin_access || user.scoped_tenant)) {
      if (user.tenant_id) {
        conditions.push("tenant_id = ?");
        bindings.push(user.tenant_id);
      } else {
        conditions.push("(visibility = 'public' OR uploaded_by = ?)");
        bindings.push(user.id);
      }
    } else if (!user.admin_access) {
      conditions.push("(visibility = 'public' OR uploaded_by = ?)");
      bindings.push(user.id);
    }

    if (search) {
      const pattern = `%${escapeLike(search)}%`;
      conditions.push("(filename_download LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')");
      bindings.push(pattern, pattern);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = await c.env.DB.prepare(
      `SELECT id, filename_download, title, type, filesize, uploaded_on
       FROM _cms_files
       ${whereSql}
       ORDER BY uploaded_on DESC LIMIT ?`
    )
      .bind(...bindings, limit)
      .all();
    return {
      files: (rows.results ?? []).map((f: Record<string, unknown>) => ({
        ...f,
        url: `/api/assets/${f.id}`,
      })),
    };
  }

  if (toolName === "aggregate_items") {
    const name = String(args.collection ?? "");
    const metric = String(args.metric ?? "").toLowerCase();
    const allowedMetrics = new Set(["count", "sum", "avg", "min", "max"]);
    if (!allowedMetrics.has(metric)) {
      throw new HttpError(400, "INVALID_QUERY", "metric must be one of count, sum, avg, min, max.");
    }
    const schema = await getSchema(c.env.DB);
    const col = assertCollection(schema, name);
    const perm = await assertPermission(c.env.DB, user, col.collection, "read");
    const allowedFields = perm.fields === "*" ? null : new Set(perm.fields);
    const validCols = new Set(col.fields.map((f) => f.name));

    const rawField = typeof args.field === "string" && args.field.trim() ? args.field.trim() : "*";
    if (rawField !== "*") {
      if (!validCols.has(rawField) || (allowedFields && !allowedFields.has(rawField))) {
        throw new HttpError(400, "INVALID_FIELD", `Field "${rawField}" is not readable on "${col.collection}".`);
      }
    } else if (metric !== "count") {
      throw new HttpError(400, "INVALID_QUERY", `Metric "${metric}" requires a specific column name in 'field'.`);
    }

    const groupBy = typeof args.group_by === "string" && args.group_by.trim() ? args.group_by.trim() : null;
    if (groupBy && (!validCols.has(groupBy) || (allowedFields && !allowedFields.has(groupBy)))) {
      throw new HttpError(400, "INVALID_FIELD", `Group-by field "${groupBy}" is not readable on "${col.collection}".`);
    }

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

    const aggTarget = rawField === "*" ? "*" : `${quoteIdent("t0")}.${quoteIdent(rawField)}`;
    const aggExpr = `${metric.toUpperCase()}(${aggTarget}) AS ${quoteIdent(metric)}`;
    const selectParts = groupBy
      ? [`${quoteIdent("t0")}.${quoteIdent(groupBy)} AS ${quoteIdent(groupBy)}`, aggExpr]
      : [aggExpr];
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const groupSql = groupBy ? `GROUP BY ${quoteIdent("t0")}.${quoteIdent(groupBy)}` : "";

    const rowsRes = await c.env.DB.prepare(
      `SELECT ${selectParts.join(", ")} FROM ${quoteIdent(col.collection)} AS "t0" ${whereSql} ${groupSql}`
    )
      .bind(...bindings)
      .all<Record<string, unknown>>();

    return { collection: col.collection, metric, data: rowsRes.results ?? [] };
  }

  if (toolName === "get_typescript_types" || toolName === "get_typed_sdk") {
    const schema = await getSchema(c.env.DB);
    let targetSchema: SchemaSnapshot = schema;

    if (!user.admin_access) {
      const readable = await getReadableCollections(c.env.DB, user);
      const filteredCollections: SchemaSnapshot["collections"] = {};
      for (const [colName, col] of Object.entries(schema.collections)) {
        if (col.isSystem) continue;
        if (readable !== "*" && !readable.has(colName)) continue;
        const perm = await getEffectivePermission(c.env.DB, user, colName, "read");
        if (!perm.allowed) continue;
        const allowedSet = perm.fields === "*" ? null : new Set(perm.fields);
        filteredCollections[colName] = {
          ...col,
          fields: allowedSet ? col.fields.filter((f) => allowedSet.has(f.name)) : col.fields,
        };
      }
      const visibleNames = new Set(Object.keys(filteredCollections));
      targetSchema = {
        ...schema,
        collections: filteredCollections,
        relations: schema.relations.filter(
          (r) => visibleNames.has(r.manyCollection) && visibleNames.has(r.oneCollection)
        ),
      };
    }

    if (toolName === "get_typescript_types") {
      return { types: generateTypeScriptTypes(targetSchema) };
    }
    return { sdk: generateTypedClientSdk(targetSchema) };
  }

  if (toolName === "create_collection") {
    const collectionName = String(args.collection ?? "").trim();
    const primaryKeyType = args.primaryKeyType === "uuid" ? "uuid" : "autoincrement";
    const includeStatus = Boolean(args.includeStatus);
    const includeTimestamps = args.includeTimestamps !== false;
    const note = typeof args.note === "string" ? args.note : undefined;
    const ifNotExists = Boolean(args.ifNotExists);
    const publicCacheTtl =
      typeof args.publicCacheTtl === "number" ? args.publicCacheTtl : undefined;
    const publicWriteRateLimit =
      typeof args.publicWriteRateLimit === "number" ? args.publicWriteRateLimit : undefined;
    const requireTurnstile =
      typeof args.requireTurnstile === "boolean" ? args.requireTurnstile : undefined;

    const extraFields = Array.isArray(args.fields) ? (args.fields as Array<Record<string, unknown>>) : [];
    const mappedFields: CreateFieldInput[] = extraFields.map((raw) => ({
      field: String(raw.field ?? ""),
      sqlType: String(raw.sqlType ?? "TEXT") as SupportedSqlType,
      nullable: typeof raw.nullable === "boolean" ? raw.nullable : true,
      defaultValue: typeof raw.defaultValue === "string" ? raw.defaultValue : undefined,
      isUnique: Boolean(raw.isUnique),
      note: typeof raw.note === "string" ? raw.note : undefined,
      interface: typeof raw.interface === "string" ? (raw.interface as CreateFieldInput["interface"]) : undefined,
      display: typeof raw.display === "string" ? (raw.display as CreateFieldInput["display"]) : undefined,
      required: typeof raw.required === "boolean" ? raw.required : undefined,
      readonly: typeof raw.readonly === "boolean" ? raw.readonly : undefined,
      hidden: typeof raw.hidden === "boolean" ? raw.hidden : undefined,
      choices: Array.isArray(raw.choices) ? raw.choices.map(String) : undefined,
      foreignKey:
        raw.foreignKey && typeof raw.foreignKey === "object"
          ? {
              table: String((raw.foreignKey as Record<string, unknown>).table ?? ""),
              column:
                typeof (raw.foreignKey as Record<string, unknown>).column === "string"
                  ? String((raw.foreignKey as Record<string, unknown>).column)
                  : undefined,
              onDelete:
                typeof (raw.foreignKey as Record<string, unknown>).onDelete === "string"
                  ? (String((raw.foreignKey as Record<string, unknown>).onDelete) as
                      | "CASCADE"
                      | "SET NULL"
                      | "RESTRICT"
                      | "NO ACTION")
                  : undefined,
            }
          : undefined,
    }));

    const schema = await getSchema(c.env.DB);
    const created = await createCollection(c.env.DB, schema, {
      collection: collectionName,
      primaryKeyType,
      includeStatus,
      includeTimestamps,
      note,
      ifNotExists,
      publicCacheTtl,
      publicWriteRateLimit,
      requireTurnstile,
      fields: mappedFields,
    });
    if (created.existed) {
      return { collection: created.collection, existed: true, addedFields: [] };
    }

    const addedFields = mappedFields.map((f) => f.field);
    await logActivity(c.env.DB, {
      action: "create",
      collection: "_cms_collections",
      item: created.collection.collection,
      user,
      comment: "Created collection via MCP",
      payload: { primaryKeyType, addedFields },
    });

    return {
      collection: created.collection,
      addedFields,
    };
  }

  if (toolName === "add_field") {
    const collectionName = String(args.collection ?? "").trim();
    const schema = await getSchema(c.env.DB);
    const fieldInput: CreateFieldInput = {
      field: String(args.field ?? ""),
      sqlType: String(args.sqlType ?? "TEXT") as SupportedSqlType,
      nullable: typeof args.nullable === "boolean" ? args.nullable : true,
      defaultValue: typeof args.defaultValue === "string" ? args.defaultValue : undefined,
      isUnique: Boolean(args.isUnique),
      note: typeof args.note === "string" ? args.note : undefined,
      choices: Array.isArray(args.choices) ? args.choices.map(String) : undefined,
      foreignKey:
        args.foreignKey && typeof args.foreignKey === "object"
          ? {
              table: String((args.foreignKey as Record<string, unknown>).table ?? ""),
              column:
                typeof (args.foreignKey as Record<string, unknown>).column === "string"
                  ? String((args.foreignKey as Record<string, unknown>).column)
                  : undefined,
              onDelete:
                typeof (args.foreignKey as Record<string, unknown>).onDelete === "string"
                  ? (String((args.foreignKey as Record<string, unknown>).onDelete) as
                      | "CASCADE"
                      | "SET NULL"
                      | "RESTRICT"
                      | "NO ACTION")
                  : undefined,
            }
          : undefined,
    };
    const result = await addField(c.env.DB, schema, collectionName, fieldInput);
    await logActivity(c.env.DB, {
      action: "create",
      collection: "_cms_fields",
      item: `${collectionName}.${result.field.name}`,
      user,
      comment: "Added field via MCP",
    });
    return { collection: collectionName, field: result.field };
  }

  if (toolName === "export_schema_snapshot") {
    const schema = await getSchema(c.env.DB);
    return { snapshot: buildSchemaSnapshot(schema) };
  }

  if (toolName === "list_roles_and_policies") {
    const [roles, policies, permissions] = await Promise.all([
      c.env.DB.prepare("SELECT id, name, description, admin_access FROM _cms_roles ORDER BY name").all(),
      c.env.DB.prepare("SELECT id, name, description, admin_access FROM _cms_policies ORDER BY name").all(),
      c.env.DB.prepare(
        "SELECT id, policy_id, collection, action, fields, permissions, validation, presets FROM _cms_permissions ORDER BY policy_id, collection, action"
      ).all(),
    ]);
    return {
      roles: roles.results ?? [],
      policies: policies.results ?? [],
      permissions: permissions.results ?? [],
    };
  }

  if (toolName === "upsert_permission") {
    const policyId = String(args.policy_id ?? "").trim();
    const collection = String(args.collection ?? "").trim();
    const action = String(args.action ?? "").trim();
    if (!policyId || !collection) {
      throw new HttpError(400, "FAILED_VALIDATION", "policy_id and collection are required.");
    }
    if (!["create", "read", "update", "delete"].includes(action)) {
      throw new HttpError(400, "FAILED_VALIDATION", "action must be create, read, update, or delete.");
    }
    if (collection === "_cms_secrets" || collection === "_cms_sessions") {
      throw new HttpError(403, "FORBIDDEN", `Cannot grant permissions on protected table "${collection}".`);
    }
    const policy = await c.env.DB.prepare("SELECT id FROM _cms_policies WHERE id = ?")
      .bind(policyId)
      .first<{ id: string }>();
    if (!policy) {
      throw new HttpError(404, "POLICY_NOT_FOUND", `Policy "${policyId}" not found.`);
    }

    const fieldsVal =
      args.fields === undefined || args.fields === "*"
        ? "*"
        : Array.isArray(args.fields)
          ? JSON.stringify(args.fields.map(String))
          : String(args.fields);
    const permJson = args.permissions ? JSON.stringify(args.permissions) : null;
    const valJson = args.validation ? JSON.stringify(args.validation) : null;
    const presetJson = args.presets ? JSON.stringify(args.presets) : null;

    const existing = await c.env.DB.prepare(
      "SELECT id FROM _cms_permissions WHERE policy_id = ? AND collection = ? AND action = ?"
    )
      .bind(policyId, collection, action)
      .first<{ id: string }>();

    const permId = existing?.id ?? crypto.randomUUID();
    if (existing) {
      await c.env.DB.prepare(
        `UPDATE _cms_permissions
         SET fields = ?, permissions = ?, validation = ?, presets = ?
         WHERE id = ?`
      )
        .bind(fieldsVal, permJson, valJson, presetJson, permId)
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO _cms_permissions (id, policy_id, collection, action, fields, permissions, validation, presets)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(permId, policyId, collection, action, fieldsVal, permJson, valJson, presetJson)
        .run();
    }

    await logActivity(c.env.DB, {
      action: existing ? "update" : "create",
      collection: "_cms_permissions",
      item: permId,
      user,
      comment: `Upserted permission ${policyId} -> ${collection}.${action} via MCP`,
    });

    return {
      id: permId,
      policy_id: policyId,
      collection,
      action,
      fields: fieldsVal,
      permissions: args.permissions ?? null,
    };
  }

  if (toolName === "list_tenants") {
    const res = await c.env.DB.prepare(
      "SELECT id, name, slug, status, created_at FROM _cms_tenants ORDER BY created_at DESC"
    ).all();
    return { tenants: res.results ?? [] };
  }

  if (toolName === "create_tenant") {
    const name = String(args.name ?? "").trim();
    const slug = String(args.slug ?? "").trim().toLowerCase();
    const status = args.status === "suspended" ? "suspended" : "active";
    if (!name || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) {
      throw new HttpError(
        400,
        "FAILED_VALIDATION",
        "name is required and slug must be lowercase alphanumeric with hyphens."
      );
    }
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      "INSERT INTO _cms_tenants (id, name, slug, status) VALUES (?, ?, ?, ?)"
    )
      .bind(id, name, slug, status)
      .run();
    await logActivity(c.env.DB, {
      action: "create",
      collection: "_cms_tenants",
      item: id,
      user,
      comment: `Created tenant "${slug}" via MCP`,
    });
    return { data: { id, name, slug, status } };
  }

  if (toolName === "list_flows") {
    const res = await c.env.DB.prepare(
      "SELECT id, name, description, status, trigger_type, trigger_config, operations, created_at FROM _cms_flows ORDER BY created_at DESC"
    ).all();
    return { flows: res.results ?? [] };
  }

  if (toolName === "create_flow") {
    const name = String(args.name ?? "").trim();
    const description = typeof args.description === "string" ? args.description : null;
    const status = args.status === "inactive" ? "inactive" : "active";
    const triggerType = String(args.trigger_type ?? "");
    if (!name || !["event", "schedule", "manual"].includes(triggerType)) {
      throw new HttpError(400, "FAILED_VALIDATION", "name and valid trigger_type (event|schedule|manual) are required.");
    }
    const operations = Array.isArray(args.operations) ? (args.operations as Array<Record<string, unknown>>) : [];
    for (const op of operations) {
      if (op.type === "http_request") {
        const cfg = (op.config ?? op) as Record<string, unknown>;
        const url = String(cfg.url ?? "");
        assertValidWebhookUrl(url);
      }
    }
    const id = crypto.randomUUID();
    const triggerConfig = JSON.stringify(args.trigger_config ?? {});
    const opsJson = JSON.stringify(operations);
    await c.env.DB.prepare(
      `INSERT INTO _cms_flows (id, name, description, status, trigger_type, trigger_config, operations)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, name, description, status, triggerType, triggerConfig, opsJson)
      .run();
    await logActivity(c.env.DB, {
      action: "create",
      collection: "_cms_flows",
      item: id,
      user,
      comment: `Created flow "${name}" via MCP`,
    });
    return { data: { id, name, status, trigger_type: triggerType } };
  }

  if (toolName === "create_webhook") {
    const name = String(args.name ?? "").trim();
    const url = String(args.url ?? "").trim();
    const method = ["POST", "PUT", "PATCH"].includes(String(args.method ?? "POST"))
      ? String(args.method ?? "POST")
      : "POST";
    const status = args.status === "inactive" ? "inactive" : "active";
    const collections = Array.isArray(args.collections) ? args.collections.map(String) : [];
    const actions = Array.isArray(args.actions) ? args.actions.map(String) : [];
    const secret = typeof args.secret === "string" && args.secret.trim() ? args.secret.trim() : null;
    if (!name || collections.length === 0 || actions.length === 0) {
      throw new HttpError(400, "FAILED_VALIDATION", "name, collections, and actions are required.");
    }
    assertValidWebhookUrl(url);

    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO _cms_webhooks (id, name, url, method, status, collections, actions, secret)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, name, url, method, status, JSON.stringify(collections), JSON.stringify(actions), secret)
      .run();
    await logActivity(c.env.DB, {
      action: "create",
      collection: "_cms_webhooks",
      item: id,
      user,
      comment: `Created webhook "${name}" via MCP`,
    });
    return { data: { id, name, url, method, status, collections, actions } };
  }

  if (toolName === "preview_migration") {
    const targetUrl = String(args.target_url ?? "").trim();
    const targetApiKey = String(args.target_api_key ?? "").trim();
    const mode =
      args.mode === "data" || args.mode === "both" || args.mode === "schema"
        ? args.mode
        : "schema";
    const collections = Array.isArray(args.collections) ? args.collections.map(String) : undefined;
    if (!targetUrl || targetApiKey.length < 8) {
      throw new HttpError(400, "FAILED_VALIDATION", "target_url and target_api_key are required.");
    }
    const plan = await previewMigration(c.env.DB, {
      target_url: targetUrl,
      target_api_key: targetApiKey,
      mode,
      collections,
    });
    return { data: plan };
  }

  if (toolName === "run_migration") {
    const targetUrl = String(args.target_url ?? "").trim();
    const targetApiKey = String(args.target_api_key ?? "").trim();
    const confirmOrigin = String(args.confirm_target_origin ?? "").trim().replace(/\/+$/, "");
    const mode =
      args.mode === "data" || args.mode === "both" || args.mode === "schema"
        ? args.mode
        : "schema";
    const collections = Array.isArray(args.collections) ? args.collections.map(String) : undefined;
    if (!targetUrl || targetApiKey.length < 8) {
      throw new HttpError(400, "FAILED_VALIDATION", "target_url and target_api_key are required.");
    }
    let expectedOrigin = "";
    try {
      expectedOrigin = new URL(targetUrl).origin;
    } catch {
      throw new HttpError(400, "FAILED_VALIDATION", "Invalid target_url.");
    }
    if (!confirmOrigin || confirmOrigin !== expectedOrigin) {
      throw new HttpError(
        400,
        "CONFIRMATION_REQUIRED",
        `Safety guardrail: confirm_target_origin must exactly match "${expectedOrigin}". Run preview_migration first.`
      );
    }
    const result = await runMigration(
      c.env.DB,
      user,
      {
        target_url: targetUrl,
        target_api_key: targetApiKey,
        mode,
        collections,
      },
      "MCP"
    );
    return { data: result };
  }

  if (toolName === "batch_permissions") {
    const rawList = Array.isArray(args.permissions)
      ? (args.permissions as Array<Record<string, unknown>>)
      : [];
    if (rawList.length === 0 || rawList.length > 200) {
      throw new HttpError(400, "FAILED_VALIDATION", "permissions must be an array of 1 to 200 rules.");
    }
    const policyRows = await c.env.DB.prepare("SELECT id FROM _cms_policies").all<{ id: string }>();
    const validPolicyIds = new Set((policyRows.results ?? []).map((p) => p.id));

    const existingRes = await c.env.DB.prepare(
      "SELECT id, policy_id, collection, action FROM _cms_permissions"
    ).all<{ id: string; policy_id: string; collection: string; action: string }>();
    const existingMap = new Map(
      (existingRes.results ?? []).map((r) => [`${r.policy_id}::${r.collection}::${r.action}`, r.id])
    );

    const stmts: D1PreparedStatement[] = [];
    let enabledCount = 0;

    for (const item of rawList) {
      const policyId = String(item.policy_id ?? "").trim();
      const collection = String(item.collection ?? "").trim();
      const action = String(item.action ?? "").trim();
      const enabled = Boolean(item.enabled);
      if (!policyId || !collection || !["create", "read", "update", "delete"].includes(action)) {
        throw new HttpError(
          400,
          "FAILED_VALIDATION",
          "Each permission requires valid policy_id, collection, and action (create|read|update|delete)."
        );
      }
      if (!validPolicyIds.has(policyId)) {
        throw new HttpError(400, "INVALID_PAYLOAD", `Policy "${policyId}" does not exist.`);
      }
      if (collection.startsWith("_cms_") && collection !== "_cms_files") {
        throw new HttpError(
          403,
          "FORBIDDEN",
          `Cannot modify RBAC permissions on protected system collection "${collection}" via MCP.`
        );
      }
      const key = `${policyId}::${collection}::${action}`;
      const existingId = existingMap.get(key);
      if (!enabled) {
        stmts.push(
          c.env.DB.prepare(
            "DELETE FROM _cms_permissions WHERE policy_id = ? AND collection = ? AND action = ?"
          ).bind(policyId, collection, action)
        );
        existingMap.delete(key);
        continue;
      }

      const id = existingId ?? crypto.randomUUID();
      const rawFields = Array.isArray(item.fields) ? item.fields.map(String) : ["*"];
      const fieldsJson = JSON.stringify(rawFields.includes("*") ? ["*"] : rawFields);
      const permJson =
        item.permissions && typeof item.permissions === "object"
          ? JSON.stringify(item.permissions)
          : null;
      const valJson =
        item.validation && typeof item.validation === "object"
          ? JSON.stringify(item.validation)
          : null;
      const presetsJson =
        item.presets && typeof item.presets === "object" ? JSON.stringify(item.presets) : null;

      if (existingId) {
        stmts.push(
          c.env.DB.prepare(
            `UPDATE _cms_permissions SET permissions = ?, validation = ?, presets = ?, fields = ? WHERE id = ?`
          ).bind(permJson, valJson, presetsJson, fieldsJson, id)
        );
      } else {
        stmts.push(
          c.env.DB.prepare(
            `INSERT INTO _cms_permissions (id, policy_id, collection, action, permissions, validation, presets, fields)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(id, policyId, collection, action, permJson, valJson, presetsJson, fieldsJson)
        );
        existingMap.set(key, id);
      }
      enabledCount++;
    }

    if (stmts.length > 0) {
      await c.env.DB.batch(stmts);
    }
    return { applied: rawList.length, enabled: enabledCount };
  }

  if (toolName === "batch_write") {
    const rawOps = Array.isArray(args.operations)
      ? (args.operations as Array<Record<string, unknown>>)
      : [];
    if (rawOps.length === 0 || rawOps.length > 100) {
      throw new HttpError(400, "FAILED_VALIDATION", "operations must be an array of 1 to 100 items.");
    }
    const schema = await getSchema(c.env.DB);
    const keyScopes = c.get("apiKeyScopes");
    const stmts: D1PreparedStatement[] = [];
    const meta: Array<{ op: string; collection: string; id?: string | number }> = [];

    for (const rawOp of rawOps) {
      const opType = String(rawOp.op ?? "");
      const colName = String(rawOp.collection ?? "").trim();
      const col = assertCollection(schema, colName);

      if (opType === "create") {
        if (keyScopes && !hasCollectionScope(keyScopes, col.collection, "create")) {
          throw new HttpError(403, "FORBIDDEN", `Missing create scope for "${col.collection}".`);
        }
        const data = (rawOp.data ?? {}) as Record<string, unknown>;
        const prep = await prepareScalarInsertWithRbac(c.env.DB, col, data, ctx);
        stmts.push(prep.statement);
        meta.push({ op: "create", collection: col.collection });
      } else if (opType === "update") {
        if (keyScopes && !hasCollectionScope(keyScopes, col.collection, "update")) {
          throw new HttpError(403, "FORBIDDEN", `Missing update scope for "${col.collection}".`);
        }
        const id = rawOp.id as string | number;
        const data = (rawOp.data ?? {}) as Record<string, unknown>;
        const prep = await prepareScalarUpdateWithRbac(c.env.DB, schema, col, id, data, ctx);
        stmts.push(prep.statement);
        meta.push({ op: "update", collection: col.collection, id });
      } else if (opType === "delete") {
        if (keyScopes && !hasCollectionScope(keyScopes, col.collection, "delete")) {
          throw new HttpError(403, "FORBIDDEN", `Missing delete scope for "${col.collection}".`);
        }
        const id = rawOp.id as string | number;
        const stmt = await prepareDeleteWithRbac(c.env.DB, schema, col, id, ctx);
        stmts.push(stmt);
        meta.push({ op: "delete", collection: col.collection, id });
      } else {
        throw new HttpError(400, "FAILED_VALIDATION", `Unsupported batch op "${opType}".`);
      }
    }

    const results = await c.env.DB.batch<Record<string, unknown>>(stmts);
    const out: Array<Record<string, unknown>> = [];
    for (let idx = 0; idx < meta.length; idx++) {
      const m = meta[idx]!;
      if (m.op === "delete") {
        out.push({ op: "delete", collection: m.collection, id: m.id, deleted: true });
        await logActivity(c.env.DB, {
          action: "delete",
          collection: m.collection,
          item: String(m.id ?? ""),
          user,
          comment: "Deleted via MCP batch_write",
        });
        continue;
      }
      const rawRow = (results[idx]?.results?.[0] ?? null) as Record<string, unknown> | null;
      const colSchema = schema.collections[m.collection];
      let projected: Record<string, unknown> | null = null;
      if (rawRow && colSchema) {
        const hydrated = hydrateRecordScalars(colSchema, rawRow);
        const readPerm = await getEffectivePermission(c.env.DB, user, colSchema.collection, "read");
        if (readPerm.allowed) {
          if (readPerm.fields === "*") {
            projected = hydrated;
          } else {
            const allowed = new Set(readPerm.fields);
            if (colSchema.primaryKey) allowed.add(colSchema.primaryKey);
            projected = {};
            for (const [k, v] of Object.entries(hydrated)) {
              if (allowed.has(k)) projected[k] = v;
            }
          }
        } else if (colSchema.primaryKey) {
          projected = { [colSchema.primaryKey]: hydrated[colSchema.primaryKey] };
        }
        const pkVal = colSchema.primaryKey ? rawRow[colSchema.primaryKey] : m.id;
        await logActivity(c.env.DB, {
          action: m.op === "create" ? "create" : "update",
          collection: colSchema.collection,
          item: pkVal !== undefined && pkVal !== null ? String(pkVal) : null,
          user,
          comment: `${m.op} via MCP batch_write`,
        });
      }
      out.push({ op: m.op, collection: m.collection, data: projected });
    }
    return { count: out.length, results: out };
  }

  if (toolName === "configure_visual_editor_site") {
    const parsed = visualEditorSiteSchema.safeParse(args);
    if (!parsed.success) {
      throw new HttpError(
        400,
        "FAILED_VALIDATION",
        parsed.error.issues[0]?.message ?? "Invalid Visual Editor site configuration."
      );
    }
    const existing = await loadSitesForTenantOrGlobal(c.env.DB, user.tenant_id);
    const next = existing.filter((s) => s.id !== parsed.data.id);
    next.push(parsed.data);
    await saveSitesForTenantOrGlobal(c.env.DB, user.tenant_id, next);
    const origin = new URL(c.req.url).origin;
    return {
      site: parsed.data,
      client_editor_url: `${origin}/edit/${encodeURIComponent(parsed.data.id)}`,
      required_csp_header: `Content-Security-Policy: frame-ancestors ${origin}`,
    };
  }

  if (toolName === "verify_visual_editing") {
    const siteId = typeof args.site_id === "string" ? args.site_id.trim() : "";
    let targetUrl = typeof args.preview_url === "string" ? args.preview_url.trim() : "";
    if (!targetUrl && siteId) {
      const sites = await loadSitesForTenantOrGlobal(c.env.DB, user.tenant_id);
      const match = sites.find((s) => s.id === siteId);
      if (!match) {
        throw new HttpError(404, "SITE_NOT_FOUND", `Visual Editor site "${siteId}" not found.`);
      }
      targetUrl = match.previewUrl;
    }
    if (!targetUrl) {
      throw new HttpError(400, "FAILED_VALIDATION", "Provide either site_id or preview_url.");
    }

    assertValidWebhookUrl(targetUrl);
    const flatbaseOrigin = new URL(c.req.url).origin;
    const res = await fetch(targetUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });
    const csp = res.headers.get("content-security-policy") ?? "";
    const xfo = res.headers.get("x-frame-options") ?? "";
    const html = res.ok ? await res.text().catch(() => "") : "";

    const xfoBlocks = /^(deny|sameorigin)$/i.test(xfo.trim());
    const hasFrameAncestors = /frame-ancestors/i.test(csp);
    const allowsFlatbase =
      hasFrameAncestors &&
      (csp.includes(flatbaseOrigin) || /frame-ancestors[^;]*\*/i.test(csp));
    const dataFlatbaseCount = (html.match(/data-flatbase=/g) ?? []).length;

    const warnings: string[] = [];
    if (xfoBlocks && !allowsFlatbase) {
      warnings.push(`X-Frame-Options: ${xfo} blocks framing. Replace with: Content-Security-Policy: frame-ancestors ${flatbaseOrigin}`);
    }
    if (!hasFrameAncestors) {
      warnings.push(`Missing CSP frame-ancestors header. Recommended: Content-Security-Policy: frame-ancestors ${flatbaseOrigin}`);
    } else if (!allowsFlatbase) {
      warnings.push(`CSP frame-ancestors does not include ${flatbaseOrigin}.`);
    }
    if (res.status >= 300 && res.status < 400) {
      warnings.push(`Preview URL returned redirect HTTP ${res.status}. Point previewUrl at the final destination URL.`);
    }

    return {
      url: targetUrl,
      status: res.status,
      frameable: res.ok && (!xfoBlocks || allowsFlatbase),
      has_frame_ancestors: hasFrameAncestors,
      allows_flatbase_origin: allowsFlatbase,
      x_frame_options: xfo || null,
      data_flatbase_nodes_in_ssr_html: dataFlatbaseCount,
      warnings,
    };
  }

  throw new HttpError(400, "UNKNOWN_TOOL", `Unhandled tool "${toolName}".`);
}
