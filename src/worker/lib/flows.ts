import type { AuthUser } from "@shared/types";
import type { AppContext } from "../middleware/auth";
import { assertCollection, HttpError } from "./db";
import { getSchema, quoteIdent } from "./schema";
import { assertValidWebhookUrl } from "./webhooks";

export type FlowTriggerType = "event" | "schedule" | "manual";
export type FlowEventAction = "create" | "update" | "delete";

export interface FlowTriggerConfig {
  collections?: string[];
  actions?: FlowEventAction[];
  condition?: {
    field: string;
    equals: string | number | boolean;
  } | null;
  cron?: string;
}

export type FlowOperation =
  | {
      type: "http_request";
      name?: string;
      url: string;
      method?: "GET" | "POST" | "PUT" | "PATCH";
      headers?: Record<string, string>;
      body?: string;
    }
  | {
      type: "update_item";
      name?: string;
      collection?: string;
      item_id?: string;
      data: Record<string, unknown>;
    }
  | {
      type: "create_item";
      name?: string;
      collection: string;
      data: Record<string, unknown>;
    }
  | {
      type: "log";
      name?: string;
      message: string;
    };

export interface CmsFlow {
  id: string;
  name: string;
  description: string | null;
  status: "active" | "inactive";
  trigger_type: FlowTriggerType;
  trigger_config: FlowTriggerConfig;
  operations: FlowOperation[];
  created_at: string;
  updated_at: string;
}

export interface RawFlowRow {
  id: string;
  name: string;
  description: string | null;
  status: "active" | "inactive";
  trigger_type: FlowTriggerType;
  trigger_config: string;
  operations: string;
  created_at: string;
  updated_at: string;
}

export interface FlowStepResult {
  index: number;
  type: FlowOperation["type"];
  name: string;
  status: "success" | "error";
  output?: unknown;
  error?: string;
  duration_ms: number;
}

export interface FlowTriggerContext {
  action: FlowEventAction | "manual" | "schedule";
  collection?: string;
  item?: string | number | null;
  payload?: Record<string, unknown> | null;
  user?: AuthUser | null;
}

const FORBIDDEN_PATH_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export function parseFlowRow(row: RawFlowRow): CmsFlow {
  let trigger_config: FlowTriggerConfig = {};
  let operations: FlowOperation[] = [];
  try {
    const parsed = JSON.parse(row.trigger_config);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      trigger_config = parsed as FlowTriggerConfig;
    }
  } catch {
    trigger_config = {};
  }
  try {
    const parsed = JSON.parse(row.operations);
    if (Array.isArray(parsed)) {
      operations = parsed as FlowOperation[];
    }
  } catch {
    operations = [];
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    trigger_type: row.trigger_type,
    trigger_config,
    operations,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function resolvePath(root: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split(".").map((p) => p.trim()).filter(Boolean);
  let cur: unknown = root;
  for (const part of parts) {
    if (FORBIDDEN_PATH_KEYS.has(part)) return undefined;
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function interpolateTemplate(
  template: string,
  context: Record<string, unknown>
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, expr: string) => {
    const value = resolvePath(context, expr);
    if (value === undefined || value === null) return "";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  });
}

function interpolateRecord(
  data: Record<string, unknown>,
  context: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    out[k] = typeof v === "string" ? interpolateTemplate(v, context) : v;
  }
  return out;
}

export function matchesCondition(
  config: FlowTriggerConfig,
  payload: Record<string, unknown> | null | undefined
): boolean {
  if (!config.condition || !config.condition.field) return true;
  if (!payload) return false;
  const actual = payload[config.condition.field];
  return String(actual ?? "") === String(config.condition.equals);
}

export async function executeFlow(
  env: Env,
  flow: CmsFlow,
  trigger: FlowTriggerContext
): Promise<{
  id: string;
  status: "success" | "error" | "skipped";
  steps: FlowStepResult[];
  error: string | null;
  duration_ms: number;
}> {
  const startedAt = Date.now();
  const runId = crypto.randomUUID();

  if (trigger.action !== "manual" && !matchesCondition(flow.trigger_config, trigger.payload)) {
    const duration_ms = Date.now() - startedAt;
    await env.DB.prepare(
      `INSERT INTO _cms_flow_runs (id, flow_id, status, trigger_payload, steps_output, duration_ms)
       VALUES (?, ?, 'skipped', ?, '[]', ?)`
    )
      .bind(runId, flow.id, JSON.stringify(trigger.payload ?? null), duration_ms)
      .run()
      .catch(() => {});
    return { id: runId, status: "skipped", steps: [], error: null, duration_ms };
  }

  const templateContext: Record<string, unknown> = {
    action: trigger.action,
    collection: trigger.collection ?? "",
    item: trigger.item ?? "",
    payload: trigger.payload ?? {},
    actor: trigger.user
      ? { id: trigger.user.id, email: trigger.user.email, role: trigger.user.role_name }
      : {},
    now: new Date().toISOString(),
  };

  const steps: FlowStepResult[] = [];
  let runError: string | null = null;

  for (let i = 0; i < flow.operations.length; i++) {
    const op = flow.operations[i]!;
    const stepStart = Date.now();
    const stepName = op.name?.trim() || `${op.type} #${i + 1}`;

    try {
      let output: unknown = null;

      if (op.type === "log") {
        const message = interpolateTemplate(op.message, templateContext);
        output = { message };
      } else if (op.type === "http_request") {
        const targetUrl = interpolateTemplate(op.url, templateContext);
        assertValidWebhookUrl(targetUrl);

        const method = op.method ?? "POST";
        const headers: Record<string, string> = {
          "User-Agent": "Yunus-Flows/1.0",
        };
        if (op.headers) {
          for (const [hk, hv] of Object.entries(op.headers)) {
            if (hk.toLowerCase() === "host" || hk.toLowerCase() === "content-length") continue;
            headers[hk] = interpolateTemplate(hv, templateContext);
          }
        }

        let body: string | undefined;
        if (method !== "GET") {
          headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
          body = op.body
            ? interpolateTemplate(op.body, templateContext)
            : JSON.stringify(templateContext);
        }

        const res = await fetch(targetUrl, {
          method,
          headers,
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(8_000),
        });
        if (res.status >= 300 && res.status < 400) {
          throw new Error(`Redirect responses (${res.status}) are blocked for security.`);
        }
        const text = (await res.text().catch(() => "")).slice(0, 1024);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
        }
        output = { status: res.status, body: text };
      } else if (op.type === "create_item") {
        const schema = await getSchema(env.DB);
        const col = assertCollection(schema, op.collection);
        if (col.isSystem || col.type === "view") {
          throw new HttpError(400, "INVALID_COLLECTION", `Cannot write to "${op.collection}".`);
        }
        const data = interpolateRecord(op.data, templateContext);
        const validFieldSet = new Set(col.fields.map((f) => f.name));
        const entries = Object.entries(data).filter(([k]) => validFieldSet.has(k));
        if (entries.length === 0) {
          throw new Error(`No valid columns provided for "${col.collection}".`);
        }
        const colsSql = entries.map(([k]) => quoteIdent(k)).join(", ");
        const placeholders = entries.map(() => "?").join(", ");
        const result = await env.DB.prepare(
          `INSERT INTO ${quoteIdent(col.collection)} (${colsSql}) VALUES (${placeholders})`
        )
          .bind(...entries.map(([, v]) => v))
          .run();
        output = { collection: col.collection, last_row_id: result.meta.last_row_id ?? null };
      } else if (op.type === "update_item") {
        const targetCollection = op.collection || trigger.collection;
        const targetId = op.item_id
          ? interpolateTemplate(op.item_id, templateContext)
          : trigger.item !== undefined && trigger.item !== null
            ? String(trigger.item)
            : "";
        if (!targetCollection || !targetId) {
          throw new Error("update_item requires a target collection and item ID.");
        }
        const schema = await getSchema(env.DB);
        const col = assertCollection(schema, targetCollection);
        if (col.isSystem || col.type === "view" || !col.primaryKey) {
          throw new Error(`Cannot update "${targetCollection}".`);
        }
        const data = interpolateRecord(op.data, templateContext);
        const validFieldSet = new Set(col.fields.map((f) => f.name));
        const entries = Object.entries(data).filter(
          ([k]) => validFieldSet.has(k) && k !== col.primaryKey
        );
        if (entries.length === 0) {
          throw new Error(`No valid updatable columns for "${col.collection}".`);
        }
        const setSql = entries.map(([k]) => `${quoteIdent(k)} = ?`).join(", ");
        const result = await env.DB.prepare(
          `UPDATE ${quoteIdent(col.collection)} SET ${setSql} WHERE ${quoteIdent(col.primaryKey)} = ?`
        )
          .bind(...entries.map(([, v]) => v), targetId)
          .run();
        output = { collection: col.collection, item: targetId, changes: result.meta.changes ?? 0 };
      }

      steps.push({
        index: i,
        type: op.type,
        name: stepName,
        status: "success",
        output,
        duration_ms: Date.now() - stepStart,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      runError = message;
      steps.push({
        index: i,
        type: op.type,
        name: stepName,
        status: "error",
        error: message,
        duration_ms: Date.now() - stepStart,
      });
      break;
    }
  }

  const duration_ms = Date.now() - startedAt;
  const status = runError ? "error" : "success";

  await env.DB.prepare(
    `INSERT INTO _cms_flow_runs (id, flow_id, status, trigger_payload, steps_output, error, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      runId,
      flow.id,
      status,
      JSON.stringify(trigger.payload ?? null),
      JSON.stringify(steps),
      runError,
      duration_ms
    )
    .run()
    .catch(() => {});

  return { id: runId, status, steps, error: runError, duration_ms };
}

export function dispatchFlows(
  c: AppContext,
  input: {
    action: FlowEventAction;
    collection: string;
    item?: string | number | null;
    payload?: Record<string, unknown> | null;
    user?: AuthUser | null;
  }
): void {
  const task = (async () => {
    try {
      const rows = await c.env.DB.prepare(
        `SELECT * FROM _cms_flows WHERE status = 'active' AND trigger_type = 'event'`
      ).all<RawFlowRow>();

      const flows = (rows.results ?? []).map(parseFlowRow);
      for (const flow of flows) {
        const cols = flow.trigger_config.collections ?? ["*"];
        const acts = flow.trigger_config.actions ?? ["create", "update", "delete"];
        const matchesCol = cols.includes("*") || cols.includes(input.collection);
        const matchesAct = acts.includes(input.action);
        if (!matchesCol || !matchesAct) continue;

        await executeFlow(c.env, flow, {
          action: input.action,
          collection: input.collection,
          item: input.item,
          payload: input.payload,
          user: input.user,
        });
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "flow dispatch failed",
          collection: input.collection,
          action: input.action,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  })();

  try {
    c.executionCtx.waitUntil(task);
  } catch {
    void task;
  }
}

export async function runScheduledFlows(env: Env, cron?: string): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT * FROM _cms_flows WHERE status = 'active' AND trigger_type = 'schedule'`
  ).all<RawFlowRow>();

  const flows = (rows.results ?? []).map(parseFlowRow);
  let ran = 0;
  for (const flow of flows) {
    if (cron && flow.trigger_config.cron && flow.trigger_config.cron !== cron) {
      continue;
    }
    await executeFlow(env, flow, {
      action: "schedule",
      payload: { cron: cron ?? flow.trigger_config.cron ?? "manual" },
    });
    ran++;
  }
  return ran;
}
