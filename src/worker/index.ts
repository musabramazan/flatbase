import { Hono } from "hono";
import { FLATBASE_VERSION } from "@shared/version";
import { HttpError } from "./lib/db";
import { attachAuth, type AppVariables } from "./middleware/auth";
import { authRoutes } from "./routes/auth";
import { schemaRoutes } from "./routes/schema";
import { itemRoutes } from "./routes/items";
import { accessRoutes } from "./routes/access";
import { sqlRoutes } from "./routes/sql";
import { fileRoutes } from "./routes/files";
import { activityRoutes } from "./routes/activity";
import { webhookRoutes } from "./routes/webhooks";
import { settingsRoutes } from "./routes/settings";
import { revisionRoutes } from "./routes/revisions";
import { realtimeRoutes } from "./routes/realtime";
import { bookmarkRoutes } from "./routes/bookmarks";
import { apiKeyRoutes } from "./routes/api-keys";
import { inviteRoutes } from "./routes/invites";
import { flowRoutes } from "./routes/flows";
import { mcpRoutes } from "./routes/mcp";
import { tenantRoutes } from "./routes/tenants";
import { migrateRoutes } from "./routes/migrate";
import { getRegisteredPreviewOrigins, previewRoutes } from "./routes/preview";
import { secretRoutes } from "./routes/secrets";
import { batchRoutes } from "./routes/batch";
import { backupRoutes } from "./routes/backups";
import { runScheduledFlows } from "./lib/flows";
import { RealtimeHub } from "./durable-objects/RealtimeHub";
import { generateOpenApiSpec } from "./lib/openapi";
import { getEffectivePermission, getReadableCollections } from "./lib/rbac";
import { getSchema } from "./lib/schema";

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

function isValidHttpOrigin(entry: string): boolean {
  if (entry === "*") return true;
  if (entry === "null") return false;
  try {
    const parsed = new URL(entry);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === entry;
  } catch {
    return false;
  }
}

app.use("/api/*", async (c, next) => {
  const start = Date.now();
  await next();
  if (c.res.status !== 101) {
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("X-Frame-Options", "DENY");
    c.res.headers.set("Referrer-Policy", "no-referrer");
    c.res.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (!c.req.path.startsWith("/api/assets/") && !c.res.headers.has("Cache-Control")) {
      c.res.headers.set("Cache-Control", "no-store");
    }
  }
  console.log(
    JSON.stringify({
      message: "api request",
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - start,
    })
  );
});

app.use("/api/*", async (c, next) => {
  const allowedRaw = (c.env as unknown as Record<string, string | undefined>).ALLOWED_ORIGINS?.trim();
  const origin = c.req.header("Origin");

  if (origin && origin !== "null") {
    const entries = allowedRaw
      ? allowedRaw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => Boolean(s) && isValidHttpOrigin(s))
      : [];
    const isWildcard = entries.includes("*");
    let matches = isWildcard || entries.includes(origin);

    // Also allow GET/HEAD/OPTIONS from registered Visual Editor preview origins (never wildcard)
    let isPreviewOriginOnly = false;
    if (!matches && (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS")) {
      const previewOrigins = await getRegisteredPreviewOrigins(c.env.DB);
      if (previewOrigins.has(origin)) {
        matches = true;
        isPreviewOriginOnly = true;
      }
    }

    if (matches) {
      const appendVary = (target: Headers, token: string) => {
        const existing = target.get("Vary");
        if (!existing) {
          target.set("Vary", token);
          return;
        }
        const parts = existing.split(",").map((p) => p.trim());
        if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
          target.set("Vary", [...parts, token].join(", "));
        }
      };

      const setCorsHeaders = (target: Headers) => {
        if (isWildcard) {
          target.set("Access-Control-Allow-Origin", "*");
        } else {
          target.set("Access-Control-Allow-Origin", origin);
          if (!isPreviewOriginOnly) {
            target.set("Access-Control-Allow-Credentials", "true");
          }
          appendVary(target, "Origin");
        }
        target.set(
          "Access-Control-Allow-Methods",
          isPreviewOriginOnly ? "GET, HEAD, OPTIONS" : "GET, POST, PATCH, PUT, DELETE, OPTIONS"
        );
        target.set(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type, X-Flatbase-Key, X-Flatbase-Tenant, X-Flatbase-Actor, X-Yunus-Key, X-Yunus-Tenant, X-Yunus-Actor, X-Turnstile-Token, If-Match, If-None-Match, Range"
        );
        target.set("Access-Control-Expose-Headers", "ETag, Content-Range, Accept-Ranges, Content-Length");
        target.set("Access-Control-Max-Age", "86400");
      };

      if (c.req.method === "OPTIONS") {
        const headers = new Headers();
        setCorsHeaders(headers);
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("X-Frame-Options", "DENY");
        headers.set("Referrer-Policy", "no-referrer");
        headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
        return new Response(null, { status: 204, headers });
      }

      await next();
      setCorsHeaders(c.res.headers);
      return;
    }
  }

  await next();
});

app.use("/api/*", attachAuth);

app.get("/api/health", async (c) => {
  await c.env.DB.prepare("SELECT 1").first();
  return c.json({
    status: "ok",
    service: "flatbase",
    version: FLATBASE_VERSION,
    db: "connected",
    storage: Boolean(c.env.STORAGE),
    realtime: Boolean(c.env.REALTIME_HUB),
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/openapi.json", async (c) => {
  const user = c.get("user");
  const isAdmin = Boolean(user?.admin_access);
  const [schema, readable, settings] = await Promise.all([
    getSchema(c.env.DB),
    getReadableCollections(c.env.DB, user),
    c.env.DB.prepare("SELECT project_name FROM _cms_settings WHERE id = 1")
      .first<{ project_name: string }>()
      .catch(() => null),
  ]);

  let filteredSchema = schema;
  if (!isAdmin) {
    const filteredCollections: typeof schema.collections = {};
    for (const [name, col] of Object.entries(schema.collections)) {
      if (col.isSystem) continue;
      if (readable !== "*" && !readable.has(name)) continue;
      const perm = await getEffectivePermission(c.env.DB, user, name, "read");
      if (!perm.allowed) continue;
      const allowedSet = perm.fields === "*" ? null : new Set(perm.fields);
      filteredCollections[name] = {
        ...col,
        fields: allowedSet ? col.fields.filter((f) => allowedSet.has(f.name)) : col.fields,
      };
    }
    const visibleNames = new Set(Object.keys(filteredCollections));
    filteredSchema = {
      ...schema,
      collections: filteredCollections,
      relations: schema.relations.filter(
        (r) => visibleNames.has(r.manyCollection) && visibleNames.has(r.oneCollection)
      ),
    };
  }

  const spec = generateOpenApiSpec(filteredSchema, {
    serverUrl: new URL(c.req.url).origin,
    projectName: settings?.project_name ?? "Flatbase",
  });
  return c.json(spec);
});

app.route("/api/auth", authRoutes);
app.route("/api", previewRoutes);
app.route("/api", schemaRoutes);
app.route("/api", accessRoutes);
app.route("/api", fileRoutes);
app.route("/api/activity", activityRoutes);
app.route("/api/webhooks", webhookRoutes);
app.route("/api/settings", settingsRoutes);
app.route("/api/revisions", revisionRoutes);
app.route("/api/realtime", realtimeRoutes);
app.route("/api/bookmarks", bookmarkRoutes);
app.route("/api/keys", apiKeyRoutes);
app.route("/api/invites", inviteRoutes);
app.route("/api/flows", flowRoutes);
app.route("/api/mcp", mcpRoutes);
app.route("/api/tenants", tenantRoutes);
app.route("/api/migrate", migrateRoutes);
app.route("/api/secrets", secretRoutes);
app.route("/api/backups", backupRoutes);
app.route("/api/sql", sqlRoutes);
app.route("/api/items", itemRoutes);
app.route("/api", batchRoutes);

app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json(
      {
        errors: [
          {
            message: `Route "${c.req.method} ${c.req.path}" not found.`,
            extensions: { code: "ROUTE_NOT_FOUND" },
          },
        ],
      },
      404
    );
  }
  return c.text("Not found", 404);
});

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json(
      {
        errors: [
          {
            message: err.message,
            extensions: { code: err.code },
          },
        ],
      },
      err.status as 400 | 401 | 403 | 404 | 409 | 412 | 426 | 429 | 500 | 503
    );
  }

  console.error(
    JSON.stringify({
      message: "unhandled api error",
      path: c.req.path,
      error: err instanceof Error ? err.message : String(err),
    })
  );

  return c.json(
    {
      errors: [
        {
          message: "Internal server error.",
          extensions: { code: "INTERNAL_SERVER_ERROR" },
        },
      ],
    },
    500
  );
});

export { app, RealtimeHub };

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduledFlows(env, controller.cron));
  },
} satisfies ExportedHandler<Env>;
