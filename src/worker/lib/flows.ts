import type { AuthUser } from "@shared/types";
import type { AppContext } from "../middleware/auth";
import { decryptSecretValue } from "./crypto";
import { assertCollection, HttpError } from "./db";
import { getSchema, quoteIdent } from "./schema";
import { collectionHasTenantColumn } from "./tenants";
import { assertValidWebhookUrl } from "./webhooks";
import { createD1BackupSnapshot, pruneD1Backups } from "../routes/backups";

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
    }
  | {
      type: "backup_d1";
      name?: string;
      retain_count?: number;
    };

export interface CmsFlow {
  id: string;
  tenant_id: string | null;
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
  tenant_id?: string | null;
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
    tenant_id: row.tenant_id ?? null,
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
  return template.replace(/\{\{\s*(\$?[a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, expr: string) => {
    const value = resolvePath(context, expr);
    if (value === undefined || value === null) return "";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  });
}

const SECRET_PLACEHOLDER_RE = /\{\{\s*\$secret\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function extractReferencedSecretNames(operations: FlowOperation[]): string[] {
  const names = new Set<string>();
  const scan = (str: string | undefined) => {
    if (!str) return;
    for (const match of str.matchAll(SECRET_PLACEHOLDER_RE)) {
      if (match[1]) names.add(match[1]);
    }
  };
  for (const op of operations) {
    if (op.type === "http_request") {
      scan(op.url);
      scan(op.body);
      if (op.headers) {
        for (const hv of Object.values(op.headers)) scan(hv);
      }
    }
  }
  return Array.from(names);
}

async function resolveFlowSecrets(
  env: Env,
  tenantId: string | null,
  names: string[]
): Promise<{ secretMap: Record<string, string>; secretValues: string[] }> {
  const secretMap: Record<string, string> = {};
  const secretValues: string[] = [];
  if (names.length === 0) return { secretMap, secretValues };

  const placeholders = names.map(() => "?").join(", ");
  // Strict tenant isolation: tenant-scoped flows ONLY read secrets owned by that tenant
  const query = tenantId
    ? env.DB.prepare(
        `SELECT name, ciphertext, iv FROM _cms_env_secrets WHERE tenant_id = ? AND name IN (${placeholders})`
      ).bind(tenantId, ...names)
    : env.DB.prepare(
        `SELECT name, ciphertext, iv FROM _cms_env_secrets WHERE tenant_id IS NULL AND name IN (${placeholders})`
      ).bind(...names);

  const rows = await query
    .all<{ name: string; ciphertext: string; iv: string }>()
    .catch(() => ({ results: [] as Array<{ name: string; ciphertext: string; iv: string }> }));

  for (const row of rows.results ?? []) {
    try {
      const plaintext = await decryptSecretValue(env, row.ciphertext, row.iv);
      secretMap[row.name] = plaintext;
      if (plaintext.length >= 4) {
        secretValues.push(plaintext);
      }
    } catch {
      // Skip undecryptable secret
    }
  }
  return { secretMap, secretValues };
}

function redactString(input: string, secrets: string[]): string {
  let out = input;
  for (const secret of secrets) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export function redactSecrets(value: unknown, secrets: string[]): unknown {
  if (secrets.length === 0 || value === null || value === undefined) return value;
  if (typeof value === "string") return redactString(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, secrets));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactSecrets(v, secrets);
    }
    return out;
  }
  return value;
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

  const referencedSecrets = extractReferencedSecretNames(flow.operations);
  const { secretMap, secretValues } = await resolveFlowSecrets(
    env,
    flow.tenant_id ?? null,
    referencedSecrets
  );
  const httpTemplateContext: Record<string, unknown> = {
    ...templateContext,
    $secret: secretMap,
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
      } else if (op.type === "backup_d1") {
        if (flow.tenant_id) {
          throw new HttpError(
            403,
            "FORBIDDEN",
            "Tenant-scoped flows cannot run workspace-wide D1 backups."
          );
        }
        const summary = await createD1BackupSnapshot(env, trigger.user ?? null);
        const pruned =
          op.retain_count && op.retain_count >= 1
            ? await pruneD1Backups(env, op.retain_count)
            : 0;
        output = { ...summary, pruned };
      } else if (op.type === "http_request") {
        const targetUrl = interpolateTemplate(op.url, httpTemplateContext);
        assertValidWebhookUrl(targetUrl);

        const method = op.method ?? "POST";
        const headers: Record<string, string> = {
          "User-Agent": "Flatbase-Flows/1.0",
        };
        if (op.headers) {
          for (const [hk, hv] of Object.entries(op.headers)) {
            if (hk.toLowerCase() === "host" || hk.toLowerCase() === "content-length") continue;
            headers[hk] = interpolateTemplate(hv, httpTemplateContext);
          }
        }

        let body: string | undefined;
        if (method !== "GET") {
          headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
          body = op.body
            ? interpolateTemplate(op.body, httpTemplateContext)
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
        if (flow.tenant_id && collectionHasTenantColumn(col)) {
          if (
            "tenant_id" in data &&
            data.tenant_id !== undefined &&
            data.tenant_id !== null &&
            String(data.tenant_id) !== flow.tenant_id
          ) {
            throw new HttpError(
              403,
              "TENANT_ISOLATION_VIOLATION",
              "Tenant-scoped flow cannot create records in a different tenant."
            );
          }
          data.tenant_id = flow.tenant_id;
        }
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
        const enforceTenant = Boolean(flow.tenant_id && collectionHasTenantColumn(col));
        if (enforceTenant) {
          if (
            "tenant_id" in data &&
            data.tenant_id !== undefined &&
            data.tenant_id !== null &&
            String(data.tenant_id) !== flow.tenant_id
          ) {
            throw new HttpError(
              403,
              "TENANT_ISOLATION_VIOLATION",
              "Tenant-scoped flow cannot move records to a different tenant."
            );
          }
        }
        const validFieldSet = new Set(col.fields.map((f) => f.name));
        const entries = Object.entries(data).filter(
          ([k]) => validFieldSet.has(k) && k !== col.primaryKey
        );
        if (entries.length === 0) {
          throw new Error(`No valid updatable columns for "${col.collection}".`);
        }
        const setSql = entries.map(([k]) => `${quoteIdent(k)} = ?`).join(", ");
        const whereSql = enforceTenant
          ? `${quoteIdent(col.primaryKey)} = ? AND "tenant_id" = ?`
          : `${quoteIdent(col.primaryKey)} = ?`;
        const bindArgs = enforceTenant
          ? [...entries.map(([, v]) => v), targetId, flow.tenant_id]
          : [...entries.map(([, v]) => v), targetId];
        const result = await env.DB.prepare(
          `UPDATE ${quoteIdent(col.collection)} SET ${setSql} WHERE ${whereSql}`
        )
          .bind(...bindArgs)
          .run();
        output = { collection: col.collection, item: targetId, changes: result.meta.changes ?? 0 };
      }

      steps.push({
        index: i,
        type: op.type,
        name: stepName,
        status: "success",
        output: redactSecrets(output, secretValues),
        duration_ms: Date.now() - stepStart,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = redactString(rawMessage, secretValues);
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

      const eventTenantId =
        (input.payload && input.payload.tenant_id !== undefined && input.payload.tenant_id !== null
          ? String(input.payload.tenant_id)
          : null) ??
        input.user?.tenant_id ??
        null;

      const flows = (rows.results ?? []).map(parseFlowRow);
      for (const flow of flows) {
        if (flow.tenant_id && flow.tenant_id !== eventTenantId) continue;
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

function matchesCronField(field: string, value: number): boolean {
  if (field === "*") return true;
  for (const part of field.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("*/")) {
      const step = Number(trimmed.slice(2));
      if (Number.isInteger(step) && step > 0 && value % step === 0) return true;
      continue;
    }
    const rangeMatch = /^(\d+)-(\d+)$/.exec(trimmed);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (value >= start && value <= end) return true;
      continue;
    }
    if (/^\d+$/.test(trimmed) && Number(trimmed) === value) return true;
  }
  return false;
}

export function matchesCronExpression(expr: string, date: Date): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  return (
    matchesCronField(min, date.getUTCMinutes()) &&
    matchesCronField(hour, date.getUTCHours()) &&
    matchesCronField(dom, date.getUTCDate()) &&
    matchesCronField(month, date.getUTCMonth() + 1) &&
    matchesCronField(dow, date.getUTCDay())
  );
}

export async function runScheduledFlows(
  env: Env,
  cron?: string,
  now: Date = new Date()
): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT * FROM _cms_flows WHERE status = 'active' AND trigger_type = 'schedule'`
  ).all<RawFlowRow>();

  const flows = (rows.results ?? []).map(parseFlowRow);
  let ran = 0;
  for (const flow of flows) {
    const flowCron = flow.trigger_config.cron?.trim();
    if (flowCron) {
      const exactMatch = Boolean(cron && flowCron === cron);
      const timeMatch = matchesCronExpression(flowCron, now);
      if (!exactMatch && !timeMatch) {
        continue;
      }
    }
    await executeFlow(env, flow, {
      action: "schedule",
      payload: { cron: cron ?? flowCron ?? "manual" },
    });
    ran++;
  }
  return ran;
}
