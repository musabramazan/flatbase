import type {
  AuthUser,
  CmsWebhook,
  CmsWebhookDelivery,
  WebhookAction,
  WebhookMethod,
} from "@shared/types";
import { HttpError } from "./db";

export interface RawWebhookRow {
  id: string;
  tenant_id?: string | null;
  name: string;
  url: string;
  method: WebhookMethod;
  status: "active" | "inactive";
  collections: string;
  actions: string;
  headers: string | null;
  secret: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookEventInput {
  action: WebhookAction;
  collection: string;
  item?: string | number | null;
  user?: AuthUser | null;
  payload?: unknown;
}

const RESTRICTED_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding"]);

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Hextets(addr: string): number[] | null {
  let work = addr.toLowerCase();
  const zoneIdx = work.indexOf("%");
  if (zoneIdx !== -1) work = work.slice(0, zoneIdx);

  const ipv4Suffix = work.match(/:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Suffix) {
    const octets = ipv4Suffix.slice(1).map((n) => Number(n));
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    work = work.slice(0, ipv4Suffix.index!) + `:${hi}:${lo}`;
  }

  const dblParts = work.split("::");
  if (dblParts.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const chunks = part.split(":");
    const nums: number[] = [];
    for (const chunk of chunks) {
      if (!/^[0-9a-f]{1,4}$/i.test(chunk)) return null;
      nums.push(Number.parseInt(chunk, 16));
    }
    return nums;
  };

  if (dblParts.length === 2) {
    const left = parsePart(dblParts[0]!);
    const right = parsePart(dblParts[1]!);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...Array<number>(missing).fill(0), ...right];
  }

  const exact = parsePart(work);
  if (!exact || exact.length !== 8) return null;
  return exact;
}

function isPrivateOrLoopbackHost(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();

  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    return isPrivateIpv4Octets(
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4])
    );
  }

  if (host.includes(":")) {
    const hextets = parseIpv6Hextets(host);
    if (!hextets) return true;
    const isAllZero = hextets.slice(0, 7).every((g) => g === 0);
    if (isAllZero && (hextets[7] === 0 || hextets[7] === 1)) return true;
    if ((hextets[0]! & 0xfe00) === 0xfc00) return true;
    if ((hextets[0]! & 0xffc0) === 0xfe80) return true;

    const isMappedOrCompat =
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0 &&
      (hextets[5] === 0xffff || hextets[5] === 0);
    if (isMappedOrCompat) {
      return isPrivateIpv4Octets(
        hextets[6]! >> 8,
        hextets[6]! & 0xff,
        hextets[7]! >> 8,
        hextets[7]! & 0xff
      );
    }

    const isNat64 =
      hextets[0] === 0x0064 &&
      hextets[1] === 0xff9b &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0 &&
      hextets[5] === 0;
    if (isNat64) {
      return isPrivateIpv4Octets(
        hextets[6]! >> 8,
        hextets[6]! & 0xff,
        hextets[7]! >> 8,
        hextets[7]! & 0xff
      );
    }
  }

  return false;
}

export function assertValidWebhookUrl(
  rawUrl: string,
  options?: { allowPrivate?: boolean }
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new HttpError(400, "INVALID_WEBHOOK_URL", "Webhook URL must be a valid HTTP or HTTPS URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(
      400,
      "INVALID_WEBHOOK_URL",
      `Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`
    );
  }
  if (!options?.allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new HttpError(
      400,
      "INVALID_WEBHOOK_URL",
      "Private or loopback webhook hosts are not allowed."
    );
  }
  return parsed.toString();
}

function parseJsonArray<T extends string>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is T => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function parseJsonHeaders(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeWebhookRow(row: RawWebhookRow): CmsWebhook {
  return {
    id: row.id,
    tenant_id: row.tenant_id ?? null,
    name: row.name,
    url: row.url,
    method: row.method,
    status: row.status,
    collections: parseJsonArray<string>(row.collections),
    actions: parseJsonArray<WebhookAction>(row.actions),
    headers: parseJsonHeaders(row.headers),
    has_secret: Boolean(row.secret && row.secret.length > 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function signWebhookPayload(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  const hex = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

async function readLimitedText(res: Response, maxBytes = 4096): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function deliverWebhook(
  db: D1Database,
  hook: RawWebhookRow,
  event: WebhookEventInput
): Promise<CmsWebhookDelivery> {
  const deliveryId = crypto.randomUUID();
  const eventName = `${event.collection}.${event.action}`;
  const itemStr =
    event.item !== undefined && event.item !== null ? String(event.item) : null;
  const timestamp = new Date().toISOString();

  const bodyObj = {
    id: deliveryId,
    event: eventName,
    action: event.action,
    collection: event.collection,
    item: itemStr,
    actor: event.user
      ? { id: event.user.id, email: event.user.email, role: event.user.role_name }
      : null,
    timestamp,
    payload: event.payload ?? null,
  };
  const body = JSON.stringify(bodyObj);

  const headers = new Headers();
  const customHeaders = parseJsonHeaders(hook.headers);
  for (const [key, value] of Object.entries(customHeaders)) {
    if (!RESTRICTED_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  }
  headers.set("Content-Type", "application/json");
  headers.set("User-Agent", "Flatbase-Webhooks/1.0");
  headers.set("X-Flatbase-Event", eventName);
  headers.set("X-Flatbase-Delivery", deliveryId);
  headers.set("X-Yunus-Event", eventName);
  headers.set("X-Yunus-Delivery", deliveryId);

  if (hook.secret) {
    const sig = await signWebhookPayload(hook.secret, body);
    headers.set("X-Flatbase-Signature", sig);
    headers.set("X-Yunus-Signature", sig);
  }

  const startedAt = Date.now();
  let responseStatus: number | null = null;
  let success = false;
  let errorMsg: string | null = null;
  let responseBody: string | null = null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const validatedUrl = assertValidWebhookUrl(hook.url);
    const res = await fetch(validatedUrl, {
      method: hook.method,
      headers,
      body,
      redirect: "manual",
      signal: controller.signal,
    });
    responseStatus = res.status;
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Webhook redirect blocked (HTTP ${res.status}).`);
    }
    success = res.status >= 200 && res.status < 300;
    const text = await readLimitedText(res, 4096).catch(() => "");
    responseBody = text ? text.slice(0, 1000) : null;
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : "Webhook delivery failed.";
  } finally {
    clearTimeout(timer);
  }

  const durationMs = Math.max(1, Date.now() - startedAt);

  try {
    await db
      .prepare(
        `INSERT INTO _cms_webhook_deliveries
           (id, webhook_id, event, collection, item, request_url, response_status, duration_ms, success, error, response_body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        deliveryId,
        hook.id,
        eventName,
        event.collection,
        itemStr,
        hook.url,
        responseStatus,
        durationMs,
        success ? 1 : 0,
        errorMsg,
        responseBody
      )
      .run();
  } catch {
    // Fail-safe logging
  }

  return {
    id: deliveryId,
    webhook_id: hook.id,
    event: eventName,
    collection: event.collection,
    item: itemStr,
    request_url: hook.url,
    response_status: responseStatus,
    duration_ms: durationMs,
    success,
    error: errorMsg,
    response_body: responseBody,
    created_at: timestamp,
  };
}

export function dispatchWebhooks(
  c: { env: Env; executionCtx?: { waitUntil(promise: Promise<unknown>): void } },
  event: WebhookEventInput
): void {
  const db = c.env.DB;
  const run = async () => {
    try {
      const res = await db
        .prepare("SELECT * FROM _cms_webhooks WHERE status = 'active'")
        .all<RawWebhookRow>();
      const rows = res.results ?? [];
      if (rows.length === 0) return;

      const payloadTenant =
        event.payload &&
        typeof event.payload === "object" &&
        "tenant_id" in event.payload &&
        (event.payload as Record<string, unknown>).tenant_id !== undefined &&
        (event.payload as Record<string, unknown>).tenant_id !== null
          ? String((event.payload as Record<string, unknown>).tenant_id)
          : null;
      const eventTenantId = payloadTenant ?? event.user?.tenant_id ?? null;

      const matching = rows.filter((hook) => {
        if (hook.tenant_id && hook.tenant_id !== eventTenantId) return false;
        const actions = parseJsonArray<WebhookAction>(hook.actions);
        const collections = parseJsonArray<string>(hook.collections);
        const actionMatch = actions.includes(event.action);
        const collectionMatch =
          collections.includes("*") || collections.includes(event.collection);
        return actionMatch && collectionMatch;
      });

      if (matching.length === 0) return;
      await Promise.allSettled(matching.map((hook) => deliverWebhook(db, hook, event)));
    } catch {
      // Ignore if _cms_webhooks is not yet migrated or transient DB issue
    }
  };

  const promise = run();
  try {
    if (c.executionCtx) {
      c.executionCtx.waitUntil(promise);
    } else {
      void promise;
    }
  } catch {
    void promise;
  }
}
