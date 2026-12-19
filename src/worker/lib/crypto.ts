import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";

const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

function timingSafeEqualBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: BufferSource, b: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b);
  }
  return nodeTimingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return fromBase64(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function generateSecureToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    KEY_BYTES * 8
  );

  const hashBytes = new Uint8Array(derived);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(hashBytes)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
    return false;
  }

  const iterations = Number.parseInt(parts[1]!, 10);
  if (!Number.isFinite(iterations) || iterations <= 0 || iterations > PBKDF2_ITERATIONS) {
    return false;
  }

  const salt = fromBase64(parts[2]!);
  const expectedHash = fromBase64(parts[3]!);

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    expectedHash.length * 8
  );

  const [actualDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", derived),
    crypto.subtle.digest("SHA-256", toArrayBuffer(expectedHash)),
  ]);

  return timingSafeEqualBytes(actualDigest, expectedDigest);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

const autoJwtSecretCache = new WeakMap<D1Database, string>();

export function requireJwtSecret(env: Env): string {
  const secret = env.JWT_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("JWT_SECRET is not configured or shorter than 16 characters.");
  }
  return secret;
}

/**
 * Resolves the JWT signing secret with zero-config fallback:
 * 1. Explicit `env.JWT_SECRET` (Wrangler secret / `.dev.vars`) always takes precedence.
 * 2. If unset (e.g. 1-click "Deploy to Cloudflare"), auto-generates a 256-bit random secret
 *    once and persists it in the private `_cms_secrets` D1 table (atomic via INSERT OR IGNORE).
 */
export async function resolveJwtSecret(env: Env): Promise<string> {
  const configured = env.JWT_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }

  const cached = autoJwtSecretCache.get(env.DB);
  if (cached) return cached;

  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS _cms_secrets (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL,
       created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     )`
  ).run();

  const existing = await env.DB.prepare(`SELECT value FROM _cms_secrets WHERE key = 'jwt_secret'`)
    .first<{ value: string }>();
  if (existing?.value && existing.value.length >= 16) {
    autoJwtSecretCache.set(env.DB, existing.value);
    return existing.value;
  }

  const generated = generateSecureToken(32);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO _cms_secrets (key, value) VALUES ('jwt_secret', ?)`
  )
    .bind(generated)
    .run();

  const finalRow = await env.DB.prepare(`SELECT value FROM _cms_secrets WHERE key = 'jwt_secret'`)
    .first<{ value: string }>();
  const resolved = finalRow?.value ?? generated;
  autoJwtSecretCache.set(env.DB, resolved);
  return resolved;
}

export async function signJwt(
  payload: Record<string, unknown>,
  secret: string,
  expiresInSeconds: number
): Promise<{ token: string; expiresAt: number }> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + expiresInSeconds;

  const headerSegment = toBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payloadSegment = toBase64Url(
    encoder.encode(
      JSON.stringify({
        ...payload,
        iat: now,
        exp,
      })
    )
  );

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  const sigSegment = toBase64Url(new Uint8Array(signature));

  return {
    token: `${signingInput}.${sigSegment}`,
    expiresAt: exp * 1000,
  };
}

export async function verifyJwt<T extends Record<string, unknown>>(
  token: string,
  secret: string
): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }

  const [headerSegment, payloadSegment, sigSegment] = parts as [string, string, string];
  const signingInput = `${headerSegment}.${payloadSegment}`;

  let header: { alg?: string; typ?: string };
  try {
    header = JSON.parse(decoder.decode(fromBase64Url(headerSegment))) as { alg?: string; typ?: string };
  } catch {
    return null;
  }

  if (header.alg !== "HS256") {
    return null;
  }

  let signature: Uint8Array;
  try {
    signature = fromBase64Url(sigSegment);
  } catch {
    return null;
  }

  const key = await importHmacKey(secret);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    toArrayBuffer(signature),
    encoder.encode(signingInput)
  );

  if (!valid) {
    return null;
  }

  try {
    const payload = JSON.parse(decoder.decode(fromBase64Url(payloadSegment))) as T & {
      exp?: unknown;
      sub?: unknown;
    };
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= now) {
      return null;
    }
    if (typeof payload.sub !== "string" || payload.sub.length === 0) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

const SECRETS_HKDF_SALT = encoder.encode("yunus-env-secrets-salt-v1");
const SECRETS_HKDF_INFO = encoder.encode("yunus-env-secrets-v1");

async function deriveSecretsAesKey(env: Env): Promise<CryptoKey> {
  const dedicated = (env as unknown as Record<string, string | undefined>).SECRETS_ENCRYPTION_KEY?.trim();
  const rootSecret =
    dedicated && dedicated.length >= 16 ? dedicated : await resolveJwtSecret(env);

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(rootSecret),
    "HKDF",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: SECRETS_HKDF_SALT,
      info: SECRETS_HKDF_INFO,
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptSecretValue(
  env: Env,
  plaintext: string
): Promise<{ ciphertext: string; iv: string }> {
  const key = await deriveSecretsAesKey(env);
  const ivBytes = new Uint8Array(12);
  crypto.getRandomValues(ivBytes);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(ivBytes) },
    key,
    encoder.encode(plaintext)
  );
  return {
    ciphertext: toBase64(new Uint8Array(encrypted)),
    iv: toBase64(ivBytes),
  };
}

export async function decryptSecretValue(
  env: Env,
  ciphertext: string,
  iv: string
): Promise<string> {
  const key = await deriveSecretsAesKey(env);
  const ivBytes = fromBase64(iv);
  const cipherBytes = fromBase64(ciphertext);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(ivBytes) },
    key,
    toArrayBuffer(cipherBytes)
  );
  return decoder.decode(decrypted);
}
