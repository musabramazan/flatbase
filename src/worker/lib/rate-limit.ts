import type { Context } from "hono";
import { HttpError } from "./db";

interface BucketEntry {
  timestamps: number[];
}

const buckets = new Map<string, BucketEntry>();
const MAX_BUCKETS = 4096;

export interface RateLimitOptions {
  /** Logical namespace, e.g. "auth:login" */
  namespace: string;
  /** Max allowed hits within windowMs */
  max: number;
  /** Sliding window size in milliseconds */
  windowMs: number;
  /** Optional extra discriminator (e.g., normalized email) */
  keySuffix?: string;
}

export function getClientIp(c: Context): string {
  const cfIp = c.req.header("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;
  const xff = c.req.header("X-Forwarded-For")?.split(",")[0]?.trim();
  if (xff) return xff;
  return "local";
}

/**
 * Sliding-window in-isolate rate limiter for brute-force sensitive endpoints
 * (login, setup, invite verify/accept). Sets Retry-After header and throws 429.
 */
export function enforceRateLimit(c: Context, opts: RateLimitOptions): void {
  const now = Date.now();
  const ip = getClientIp(c);
  const key = opts.keySuffix
    ? `${opts.namespace}:${ip}:${opts.keySuffix}`
    : `${opts.namespace}:${ip}`;

  let entry = buckets.get(key);
  if (!entry) {
    if (buckets.size >= MAX_BUCKETS) {
      // Evict oldest entry to keep memory bounded
      const firstKey = buckets.keys().next().value;
      if (firstKey !== undefined) buckets.delete(firstKey);
    }
    entry = { timestamps: [] };
    buckets.set(key, entry);
  }

  const cutoff = now - opts.windowMs;
  entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

  if (entry.timestamps.length >= opts.max) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + opts.windowMs - now) / 1000));
    c.header("Retry-After", String(retryAfterSec));
    throw new HttpError(
      429,
      "RATE_LIMITED",
      `Too many requests. Please try again in ${retryAfterSec}s.`
    );
  }

  entry.timestamps.push(now);
}

export function clearRateLimitBuckets(): void {
  buckets.clear();
}
