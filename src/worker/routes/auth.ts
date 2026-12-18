import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { logActivity } from "../lib/activity";
import {
  generateSecureToken,
  hashPassword,
  resolveJwtSecret,
  sha256Hex,
  signJwt,
  verifyPassword,
} from "../lib/crypto";
import { HttpError, mapSqliteError } from "../lib/db";
import { enforceRateLimit } from "../lib/rate-limit";
import { type AppVariables, loadUserById, requireAuth } from "../middleware/auth";

const ACCESS_TTL_SECONDS = 15 * 60; // 15 minutes
const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const REFRESH_COOKIE_NAME = "yunus_refresh";

const setupSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  first_name: z.string().trim().max(100).optional(),
  last_name: z.string().trim().max(100).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

interface UserAuthRow {
  id: string;
  email: string;
  password_hash: string;
  status: "active" | "suspended" | "invited";
}

interface SessionRow {
  id: string;
  user_id: string;
  expires_at: string;
}

function setRefreshCookie(c: Context<{ Bindings: Env; Variables: AppVariables }>, token: string) {
  const isHttps = c.req.url.startsWith("https://");
  setCookie(c, REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttps,
    path: "/api/auth",
    maxAge: REFRESH_TTL_SECONDS,
  });
}

function clearRefreshCookie(c: Context<{ Bindings: Env; Variables: AppVariables }>) {
  const isHttps = c.req.url.startsWith("https://");
  deleteCookie(c, REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttps,
    path: "/api/auth",
  });
}

async function createSessionTokens(
  db: D1Database,
  userId: string,
  secret: string,
  ip: string | null,
  userAgent: string | null
) {
  const user = await loadUserById(db, userId);
  if (!user) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "User account is inactive or missing.");
  }

  const refreshToken = generateSecureToken(32);
  const refreshHash = await sha256Hex(refreshToken);
  const sessionId = crypto.randomUUID();
  const expiresAtIso = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000).toISOString();

  await db
    .prepare(
      `INSERT INTO _cms_sessions (id, user_id, token_hash, expires_at, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(sessionId, userId, refreshHash, expiresAtIso, ip, userAgent)
    .run();

  const { token: accessToken, expiresAt } = await signJwt(
    { sub: user.id, role: user.role_id, admin: user.admin_access },
    secret,
    ACCESS_TTL_SECONDS
  );

  return { accessToken, expiresAt, refreshToken, user };
}

const DUMMY_PASSWORD_HASH =
  "pbkdf2_sha256$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function assertCookieOriginSafe(c: Context<{ Bindings: Env; Variables: AppVariables }>) {
  const origin = c.req.header("Origin");
  if (origin) {
    if (origin === "null") {
      throw new HttpError(403, "FORBIDDEN", "Untrusted request origin.");
    }
    const reqOrigin = new URL(c.req.url).origin;
    if (origin === reqOrigin) return;

    const allowedRaw = (c.env as unknown as Record<string, string | undefined>).ALLOWED_ORIGINS?.trim();
    if (allowedRaw) {
      const allowedList = allowedRaw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && s !== "*");
      if (allowedList.includes(origin)) return;
    }
    throw new HttpError(403, "FORBIDDEN", "Cross-origin cookie request rejected.");
  }

  const secFetchSite = c.req.header("Sec-Fetch-Site");
  if (secFetchSite === "cross-site") {
    throw new HttpError(403, "FORBIDDEN", "Cross-site cookie request rejected.");
  }
}

export const authRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

authRoutes.get("/status", async (c) => {
  const [countRow, settingsRow] = await Promise.all([
    c.env.DB.prepare("SELECT COUNT(*) AS count FROM _cms_users").first<{ count: number }>(),
    c.env.DB.prepare("SELECT project_name, default_theme FROM _cms_settings WHERE id = 1").first<{
      project_name: string;
      default_theme: string | null;
    }>(),
  ]);

  return c.json({
    initialized: (countRow?.count ?? 0) > 0,
    projectName: settingsRow?.project_name ?? "Yunus",
    defaultTheme: settingsRow?.default_theme ?? "paper",
  });
});

authRoutes.post("/setup", async (c) => {
  const existing = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM _cms_users").first<{
    count: number;
  }>();
  if ((existing?.count ?? 0) > 0) {
    throw new HttpError(409, "ALREADY_INITIALIZED", "Yunus is already initialized.");
  }

  const body = await c.req.json().catch(() => null);
  const parsed = setupSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid setup payload."
    );
  }

  const email = parsed.data.email.toLowerCase();
  const passwordHash = await hashPassword(parsed.data.password);
  const userId = crypto.randomUUID();

  try {
    const insertRes = await c.env.DB.prepare(
      `INSERT INTO _cms_users (id, email, password_hash, first_name, last_name, role_id, status, last_access)
       SELECT ?, ?, ?, ?, ?, 'admin', 'active', datetime('now')
       WHERE NOT EXISTS (SELECT 1 FROM _cms_users)`
    )
      .bind(
        userId,
        email,
        passwordHash,
        parsed.data.first_name ?? null,
        parsed.data.last_name ?? null
      )
      .run();
    if ((insertRes.meta?.changes ?? 0) !== 1) {
      throw new HttpError(409, "ALREADY_INITIALIZED", "Yunus is already initialized.");
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const mapped = mapSqliteError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const secret = await resolveJwtSecret(c.env);
  const { accessToken, expiresAt, refreshToken, user } = await createSessionTokens(
    c.env.DB,
    userId,
    secret,
    c.req.header("CF-Connecting-IP") ?? null,
    c.req.header("User-Agent") ?? null
  );

  setRefreshCookie(c, refreshToken);
  return c.json({ access_token: accessToken, expires: expiresAt, user }, 201);
});

authRoutes.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", "Valid email and password are required.");
  }

  const email = parsed.data.email.toLowerCase();
  enforceRateLimit(c, {
    namespace: "auth:login",
    max: 15,
    windowMs: 60_000,
    keySuffix: email,
  });
  const userRow = await c.env.DB.prepare(
    "SELECT id, email, password_hash, status FROM _cms_users WHERE lower(email) = ?"
  )
    .bind(email)
    .first<UserAuthRow>();

  if (!userRow) {
    await verifyPassword(parsed.data.password, DUMMY_PASSWORD_HASH);
    throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const passwordValid = await verifyPassword(parsed.data.password, userRow.password_hash);
  if (!passwordValid) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  if (userRow.status !== "active") {
    throw new HttpError(403, "USER_SUSPENDED", "This user account is not active.");
  }

  await c.env.DB.prepare("UPDATE _cms_users SET last_access = datetime('now') WHERE id = ?")
    .bind(userRow.id)
    .run();

  const secret = await resolveJwtSecret(c.env);
  const { accessToken, expiresAt, refreshToken, user } = await createSessionTokens(
    c.env.DB,
    userRow.id,
    secret,
    c.req.header("CF-Connecting-IP") ?? null,
    c.req.header("User-Agent") ?? null
  );

  setRefreshCookie(c, refreshToken);
  await logActivity(c.env.DB, {
    action: "login",
    collection: "_cms_users",
    item: user.id,
    user,
    comment: "User signed in",
  });
  return c.json({ access_token: accessToken, expires: expiresAt, user });
});

authRoutes.post("/refresh", async (c) => {
  assertCookieOriginSafe(c);
  const cookieToken = getCookie(c, REFRESH_COOKIE_NAME);
  let rawToken = cookieToken;

  if (!rawToken) {
    const body = (await c.req.json().catch(() => null)) as { refresh_token?: unknown } | null;
    if (body && typeof body.refresh_token === "string") {
      rawToken = body.refresh_token;
    }
  }

  if (!rawToken) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh token missing.");
  }

  const tokenHash = await sha256Hex(rawToken);
  const session = await c.env.DB.prepare(
    "SELECT id, user_id, expires_at FROM _cms_sessions WHERE token_hash = ?"
  )
    .bind(tokenHash)
    .first<SessionRow>();

  if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
    if (session) {
      await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ?").bind(session.id).run();
    }
    clearRefreshCookie(c);
    throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh session expired or invalid.");
  }

  const consumed = await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ?")
    .bind(session.id)
    .run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    clearRefreshCookie(c);
    throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh session already used.");
  }

  const user = await loadUserById(c.env.DB, session.user_id);
  if (!user) {
    clearRefreshCookie(c);
    throw new HttpError(401, "INVALID_CREDENTIALS", "User account is inactive.");
  }

  const newRefreshToken = generateSecureToken(32);
  const newRefreshHash = await sha256Hex(newRefreshToken);
  const newSessionId = crypto.randomUUID();
  const expiresAtIso = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO _cms_sessions (id, user_id, token_hash, expires_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      newSessionId,
      user.id,
      newRefreshHash,
      expiresAtIso,
      c.req.header("CF-Connecting-IP") ?? null,
      c.req.header("User-Agent") ?? null
    )
    .run();

  const secret = await resolveJwtSecret(c.env);
  const { token: accessToken, expiresAt } = await signJwt(
    { sub: user.id, role: user.role_id, admin: user.admin_access },
    secret,
    ACCESS_TTL_SECONDS
  );

  setRefreshCookie(c, newRefreshToken);
  return c.json({ access_token: accessToken, expires: expiresAt, user });
});

authRoutes.post("/logout", async (c) => {
  assertCookieOriginSafe(c);
  const rawToken = getCookie(c, REFRESH_COOKIE_NAME);
  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE token_hash = ?")
      .bind(tokenHash)
      .run();
  }
  clearRefreshCookie(c);
  return c.body(null, 204);
});

authRoutes.get("/me", requireAuth, (c) => {
  return c.json({ data: c.get("user") });
});

authRoutes.post("/token", requireAuth, async (c) => {
  const user = c.get("user")!;
  const rawToken = `yun_${generateSecureToken(24)}`;
  const tokenHash = await sha256Hex(rawToken);

  await c.env.DB.prepare(
    "UPDATE _cms_users SET token_hash = ?, updated_at = datetime('now') WHERE id = ?"
  )
    .bind(tokenHash, user.id)
    .run();

  return c.json({ data: { token: rawToken } });
});
