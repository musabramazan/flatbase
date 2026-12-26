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
const REFRESH_GRACE_WINDOW_MS = 15_000; // 15s rotation grace window for concurrent SSR/BFF refreshes
const REFRESH_COOKIE_NAME = "flatbase_refresh";
const LEGACY_REFRESH_COOKIE_NAME = "yunus_refresh";

const rotationGraceCache = new WeakMap<D1Database, boolean>();

async function hasRotationGraceColumns(db: D1Database): Promise<boolean> {
  if (rotationGraceCache.get(db) === true) return true;
  try {
    const res = await db.prepare("PRAGMA table_info(_cms_sessions)").all<{ name: string }>();
    const names = new Set((res.results ?? []).map((r) => r.name));
    const ok = names.has("rotated_at") && names.has("replaced_by_session_id");
    if (ok) rotationGraceCache.set(db, true);
    return ok;
  } catch {
    return false;
  }
}

const setupSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  first_name: z.string().trim().max(100).optional(),
  last_name: z.string().trim().max(100).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
  mode: z.enum(["cookie", "json"]).optional(),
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
  rotated_at?: string | null;
  replaced_by_session_id?: string | null;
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

function getRefreshCookie(c: Context<{ Bindings: Env; Variables: AppVariables }>): string | undefined {
  return getCookie(c, REFRESH_COOKIE_NAME) ?? getCookie(c, LEGACY_REFRESH_COOKIE_NAME);
}

function clearRefreshCookie(c: Context<{ Bindings: Env; Variables: AppVariables }>) {
  const isHttps = c.req.url.startsWith("https://");
  for (const name of [REFRESH_COOKIE_NAME, LEGACY_REFRESH_COOKIE_NAME]) {
    deleteCookie(c, name, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isHttps,
      path: "/api/auth",
    });
  }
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
    { typ: "access", sub: user.id, role: user.role_id, admin: user.admin_access },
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
    projectName: settingsRow?.project_name ?? "Flatbase",
    defaultTheme: settingsRow?.default_theme ?? "paper",
  });
});

authRoutes.post("/setup", async (c) => {
  const existing = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM _cms_users").first<{
    count: number;
  }>();
  if ((existing?.count ?? 0) > 0) {
    throw new HttpError(409, "ALREADY_INITIALIZED", "Flatbase is already initialized.");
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
      throw new HttpError(409, "ALREADY_INITIALIZED", "Flatbase is already initialized.");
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

  const isJsonMode = parsed.data.mode === "json";
  if (!isJsonMode) {
    setRefreshCookie(c, refreshToken);
  }
  await logActivity(c.env.DB, {
    action: "login",
    collection: "_cms_users",
    item: user.id,
    user,
    comment: "User signed in",
  });
  return c.json(
    isJsonMode
      ? { access_token: accessToken, expires: expiresAt, refresh_token: refreshToken, user }
      : { access_token: accessToken, expires: expiresAt, user }
  );
});

authRoutes.post("/refresh", async (c) => {
  assertCookieOriginSafe(c);
  const cookieToken = getRefreshCookie(c);
  const body = (await c.req.json().catch(() => null)) as {
    refresh_token?: unknown;
    mode?: unknown;
  } | null;

  const usedCookie = Boolean(cookieToken);
  let rawToken = cookieToken;
  if (!rawToken && body && typeof body.refresh_token === "string") {
    rawToken = body.refresh_token;
  }

  if (!rawToken) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh token missing.");
  }

  if (usedCookie && body?.mode === "json") {
    throw new HttpError(
      400,
      "INVALID_PAYLOAD",
      'Cannot use mode="json" when authenticating with an HttpOnly refresh cookie.'
    );
  }
  const isJsonMode = !usedCookie && body?.mode === "json";
  const tokenHash = await sha256Hex(rawToken);
  const hasGrace = await hasRotationGraceColumns(c.env.DB);

  const session = await c.env.DB.prepare(
    hasGrace
      ? "SELECT id, user_id, expires_at, rotated_at, replaced_by_session_id FROM _cms_sessions WHERE token_hash = ?"
      : "SELECT id, user_id, expires_at FROM _cms_sessions WHERE token_hash = ?"
  )
    .bind(tokenHash)
    .first<SessionRow>();

  if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
    if (session) {
      await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ?").bind(session.id).run();
    }
    if (!isJsonMode) clearRefreshCookie(c);
    throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh session expired or invalid.");
  }

  const handleGracefulReuse = async (rotatedSession: SessionRow) => {
    const rotatedMs = rotatedSession.rotated_at
      ? new Date(rotatedSession.rotated_at).getTime()
      : 0;
    const withinGrace =
      rotatedMs > 0 && Date.now() - rotatedMs <= REFRESH_GRACE_WINDOW_MS;

    if (withinGrace && rotatedSession.replaced_by_session_id) {
      const replacement = await c.env.DB.prepare(
        "SELECT id, expires_at FROM _cms_sessions WHERE id = ?"
      )
        .bind(rotatedSession.replaced_by_session_id)
        .first<{ id: string; expires_at: string }>();

      if (replacement && new Date(replacement.expires_at).getTime() > Date.now()) {
        const user = await loadUserById(c.env.DB, rotatedSession.user_id);
        if (!user) {
          if (!isJsonMode) clearRefreshCookie(c);
          throw new HttpError(401, "INVALID_CREDENTIALS", "User account is inactive.");
        }
        const secret = await resolveJwtSecret(c.env);
        const { token: accessToken, expiresAt } = await signJwt(
          { typ: "access", sub: user.id, role: user.role_id, admin: user.admin_access },
          secret,
          ACCESS_TTL_SECONDS
        );
        return c.json({
          access_token: accessToken,
          expires: expiresAt,
          user,
          rotated_grace: true,
        });
      }
    }

    // Outside grace window (possible replay) — revoke rotated session & replacement
    await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ? OR id = ?")
      .bind(rotatedSession.id, rotatedSession.replaced_by_session_id ?? "")
      .run();
    if (!isJsonMode) clearRefreshCookie(c);
    throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh session already used.");
  };

  if (hasGrace && session.rotated_at) {
    return handleGracefulReuse(session);
  }

  const user = await loadUserById(c.env.DB, session.user_id);
  if (!user) {
    await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ?").bind(session.id).run();
    if (!isJsonMode) clearRefreshCookie(c);
    throw new HttpError(401, "INVALID_CREDENTIALS", "User account is inactive.");
  }

  const newRefreshToken = generateSecureToken(32);
  const newRefreshHash = await sha256Hex(newRefreshToken);
  const newSessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000).toISOString();

  if (hasGrace) {
    const marked = await c.env.DB.prepare(
      `UPDATE _cms_sessions
       SET rotated_at = ?, replaced_by_session_id = ?
       WHERE id = ? AND rotated_at IS NULL`
    )
      .bind(nowIso, newSessionId, session.id)
      .run();

    if ((marked.meta?.changes ?? 0) !== 1) {
      // Another isolate rotated this session just milliseconds ago; check grace window
      const latest = await c.env.DB.prepare(
        "SELECT id, user_id, expires_at, rotated_at, replaced_by_session_id FROM _cms_sessions WHERE id = ?"
      )
        .bind(session.id)
        .first<SessionRow>();
      if (latest && latest.rotated_at) {
        return handleGracefulReuse(latest);
      }
      if (!isJsonMode) clearRefreshCookie(c);
      throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh session already used.");
    }

    const graceCutoffIso = new Date(Date.now() - REFRESH_GRACE_WINDOW_MS * 2).toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO _cms_sessions (id, user_id, token_hash, expires_at, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(
        newSessionId,
        user.id,
        newRefreshHash,
        expiresAtIso,
        c.req.header("CF-Connecting-IP") ?? null,
        c.req.header("User-Agent") ?? null
      ),
      c.env.DB.prepare(
        "DELETE FROM _cms_sessions WHERE rotated_at IS NOT NULL AND rotated_at < ?"
      ).bind(graceCutoffIso),
    ]);
  } else {
    const consumed = await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ?")
      .bind(session.id)
      .run();
    if ((consumed.meta?.changes ?? 0) !== 1) {
      if (!isJsonMode) clearRefreshCookie(c);
      throw new HttpError(401, "INVALID_CREDENTIALS", "Refresh session already used.");
    }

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
  }

  const secret = await resolveJwtSecret(c.env);
  const { token: accessToken, expiresAt } = await signJwt(
    { typ: "access", sub: user.id, role: user.role_id, admin: user.admin_access },
    secret,
    ACCESS_TTL_SECONDS
  );

  if (!isJsonMode) {
    setRefreshCookie(c, newRefreshToken);
  }
  return c.json(
    isJsonMode
      ? { access_token: accessToken, expires: expiresAt, refresh_token: newRefreshToken, user }
      : { access_token: accessToken, expires: expiresAt, user }
  );
});

authRoutes.post("/logout", async (c) => {
  assertCookieOriginSafe(c);
  let rawToken = getRefreshCookie(c);
  if (!rawToken) {
    const body = (await c.req.json().catch(() => null)) as { refresh_token?: unknown } | null;
    if (body && typeof body.refresh_token === "string" && body.refresh_token.trim()) {
      rawToken = body.refresh_token.trim();
    }
  }
  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    const hasGrace = await hasRotationGraceColumns(c.env.DB);
    if (hasGrace) {
      const existing = await c.env.DB.prepare(
        "SELECT id, replaced_by_session_id FROM _cms_sessions WHERE token_hash = ?"
      )
        .bind(tokenHash)
        .first<{ id: string; replaced_by_session_id: string | null }>();
      if (existing) {
        await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ? OR id = ?")
          .bind(existing.id, existing.replaced_by_session_id ?? "")
          .run();
      }
    } else {
      await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE token_hash = ?")
        .bind(tokenHash)
        .run();
    }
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

authRoutes.get("/sessions", requireAuth, async (c) => {
  const user = c.get("user")!;
  const showAll = user.admin_access && c.req.query("all") === "1";
  const hasGrace = await hasRotationGraceColumns(c.env.DB);
  const activeClause = hasGrace
    ? "s.expires_at > datetime('now') AND s.rotated_at IS NULL"
    : "s.expires_at > datetime('now')";

  const sql = showAll
    ? `SELECT s.id, s.user_id, u.email AS user_email, s.ip, s.user_agent, s.expires_at, s.created_at
       FROM _cms_sessions s
       LEFT JOIN _cms_users u ON u.id = s.user_id
       WHERE ${activeClause}
       ORDER BY s.created_at DESC
       LIMIT 100`
    : `SELECT s.id, s.user_id, u.email AS user_email, s.ip, s.user_agent, s.expires_at, s.created_at
       FROM _cms_sessions s
       LEFT JOIN _cms_users u ON u.id = s.user_id
       WHERE s.user_id = ? AND ${activeClause}
       ORDER BY s.created_at DESC
       LIMIT 50`;

  const res = showAll
    ? await c.env.DB.prepare(sql).all()
    : await c.env.DB.prepare(sql).bind(user.id).all();

  return c.json({ data: res.results ?? [] });
});

authRoutes.delete("/sessions/:id", requireAuth, async (c) => {
  const user = c.get("user")!;
  const sessionId = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT id, user_id FROM _cms_sessions WHERE id = ?")
    .bind(sessionId)
    .first<{ id: string; user_id: string }>();

  if (!existing) {
    throw new HttpError(404, "ITEM_NOT_FOUND", `Session "${sessionId}" not found.`);
  }
  if (!user.admin_access && existing.user_id !== user.id) {
    throw new HttpError(403, "FORBIDDEN", "You can only revoke your own sessions.");
  }

  await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE id = ?").bind(sessionId).run();
  return c.json({ data: { id: sessionId, revoked: true } });
});

authRoutes.delete("/sessions", requireAuth, async (c) => {
  const user = c.get("user")!;
  const res = await c.env.DB.prepare("DELETE FROM _cms_sessions WHERE user_id = ?")
    .bind(user.id)
    .run();
  return c.json({ data: { revoked: res.meta?.changes ?? 0 } });
});

// ---------- PASSWORD RESET (SINGLE-USE HASHED TOKENS) ----------

const PASSWORD_RESET_TTL_SECONDS = 30 * 60; // 30 minutes

const passwordResetRequestSchema = z.object({
  email: z.string().trim().email().max(255),
});

const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(16).max(256),
  password: z.string().min(8).max(128),
});

authRoutes.post("/password-reset/request", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = passwordResetRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", "Valid email is required.");
  }

  const email = parsed.data.email.toLowerCase();
  enforceRateLimit(c, {
    namespace: "auth:password_reset",
    max: 5,
    windowMs: 15 * 60_000,
    keySuffix: email,
  });

  const caller = c.get("user");
  const isAdminCaller = Boolean(caller?.admin_access);

  const userRow = await c.env.DB.prepare(
    "SELECT id, email, status, tenant_id FROM _cms_users WHERE lower(email) = ?"
  )
    .bind(email)
    .first<{ id: string; email: string; status: string; tenant_id?: string | null }>();

  if (!userRow || userRow.status !== "active") {
    // Never leak whether an account exists to unauthenticated/non-admin callers
    return c.json({ data: { ok: true } });
  }

  // Scoped admins (X-Flatbase-Tenant) can only initiate resets for users in their scoped tenant
  if (caller?.scoped_tenant && (!caller.tenant_id || userRow.tenant_id !== caller.tenant_id)) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      "Scoped tenant keys can only request password resets for users in their own tenant."
    );
  }

  const rawToken = generateSecureToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const resetId = crypto.randomUUID();
  const expiresAtIso = new Date(Date.now() + PASSWORD_RESET_TTL_SECONDS * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO _cms_password_resets (id, user_id, token_hash, expires_at)
     VALUES (?, ?, ?, ?)`
  )
    .bind(resetId, userRow.id, tokenHash, expiresAtIso)
    .run();

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_users",
    item: userRow.id,
    user: caller,
    comment: "Password reset requested",
  });

  // Only admin/server BFF callers receive the raw token to dispatch branded emails
  if (isAdminCaller) {
    return c.json({
      data: {
        ok: true,
        reset_token: rawToken,
        expires_at: expiresAtIso,
      },
    });
  }

  return c.json({ data: { ok: true } });
});

authRoutes.post("/password-reset/confirm", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = passwordResetConfirmSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Valid reset token and password (min 8 chars) are required."
    );
  }

  enforceRateLimit(c, {
    namespace: "auth:password_reset_confirm",
    max: 10,
    windowMs: 15 * 60_000,
  });

  const tokenHash = await sha256Hex(parsed.data.token);
  const resetRow = await c.env.DB.prepare(
    `SELECT id, user_id, expires_at, used_at
     FROM _cms_password_resets
     WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first<{ id: string; user_id: string; expires_at: string; used_at: string | null }>();

  if (
    !resetRow ||
    resetRow.used_at !== null ||
    new Date(resetRow.expires_at).getTime() <= Date.now()
  ) {
    throw new HttpError(400, "INVALID_TOKEN", "Password reset token is invalid or expired.");
  }

  // Atomically mark token as used to prevent double-spend races
  const consumed = await c.env.DB.prepare(
    `UPDATE _cms_password_resets
     SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ? AND used_at IS NULL`
  )
    .bind(resetRow.id)
    .run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    throw new HttpError(400, "INVALID_TOKEN", "Password reset token has already been used.");
  }

  const newHash = await hashPassword(parsed.data.password);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE _cms_users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`
    ).bind(newHash, resetRow.user_id),
    c.env.DB.prepare(`DELETE FROM _cms_sessions WHERE user_id = ?`).bind(resetRow.user_id),
    c.env.DB.prepare(
      `UPDATE _cms_password_resets SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ? AND used_at IS NULL`
    ).bind(resetRow.user_id),
  ]);

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_users",
    item: resetRow.user_id,
    user: null,
    comment: "Password reset completed (all sessions revoked)",
  });

  return c.json({ data: { ok: true } });
});

// ---------- SELF-SERVICE PASSWORD CHANGE ----------

const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(128),
  new_password: z.string().min(8).max(128),
  revoke_other_sessions: z.boolean().optional(),
});

authRoutes.post("/change-password", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Current password and new password (min 8 chars) are required."
    );
  }

  enforceRateLimit(c, {
    namespace: "auth:change_password",
    max: 10,
    windowMs: 15 * 60_000,
    keySuffix: user.id,
  });

  const userRow = await c.env.DB.prepare(
    `SELECT id, password_hash FROM _cms_users WHERE id = ? AND status = 'active'`
  )
    .bind(user.id)
    .first<{ id: string; password_hash: string }>();

  if (!userRow) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "User account is inactive.");
  }

  const valid = await verifyPassword(parsed.data.current_password, userRow.password_hash);
  if (!valid) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Current password is incorrect.");
  }

  const nextHash = await hashPassword(parsed.data.new_password);
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE _cms_users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`
    ).bind(nextHash, user.id),
  ];

  if (parsed.data.revoke_other_sessions) {
    const cookieToken = getRefreshCookie(c);
    if (cookieToken) {
      const keepHash = await sha256Hex(cookieToken);
      stmts.push(
        c.env.DB.prepare(`DELETE FROM _cms_sessions WHERE user_id = ? AND token_hash != ?`).bind(
          user.id,
          keepHash
        )
      );
    } else {
      stmts.push(c.env.DB.prepare(`DELETE FROM _cms_sessions WHERE user_id = ?`).bind(user.id));
    }
  }

  await c.env.DB.batch(stmts);

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_users",
    item: user.id,
    user,
    comment: parsed.data.revoke_other_sessions
      ? "Password changed (other sessions revoked)"
      : "Password changed",
  });

  return c.json({ data: { ok: true } });
});

// ---------- EMAIL VERIFICATION (SINGLE-USE HASHED TOKENS) ----------

const EMAIL_VERIFY_TTL_SECONDS = 24 * 60 * 60; // 24 hours

const emailVerifyRequestSchema = z
  .object({
    email: z.string().trim().email().max(255).optional(),
  })
  .optional();

const emailVerifyConfirmSchema = z.object({
  token: z.string().trim().min(16).max(256),
});

authRoutes.post("/email-verify/request", async (c) => {
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = emailVerifyRequestSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", "Valid email is required.");
  }

  const caller = c.get("user");
  const isAdminCaller = Boolean(caller?.admin_access);
  const targetEmail = (parsed.data?.email ?? caller?.email ?? "").trim().toLowerCase();

  if (!targetEmail) {
    throw new HttpError(400, "FAILED_VALIDATION", "Email is required.");
  }

  enforceRateLimit(c, {
    namespace: "auth:email_verify",
    max: 5,
    windowMs: 15 * 60_000,
    keySuffix: targetEmail,
  });

  // Non-admin callers may only request verification for their own email (or anonymously without leaking existence)
  if (caller && !isAdminCaller && caller.email.toLowerCase() !== targetEmail) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      "You can only request email verification for your own account."
    );
  }

  const userRow = await c.env.DB.prepare(
    `SELECT id, email, status, tenant_id FROM _cms_users WHERE lower(email) = ?`
  )
    .bind(targetEmail)
    .first<{ id: string; email: string; status: string; tenant_id?: string | null }>();

  if (!userRow || userRow.status !== "active") {
    return c.json({ data: { ok: true } });
  }

  if (caller?.scoped_tenant && (!caller.tenant_id || userRow.tenant_id !== caller.tenant_id)) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      "Scoped tenant keys can only request email verification for users in their own tenant."
    );
  }

  const rawToken = generateSecureToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const verifyId = crypto.randomUUID();
  const expiresAtIso = new Date(Date.now() + EMAIL_VERIFY_TTL_SECONDS * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO _cms_email_verifications (id, user_id, token_hash, expires_at)
     VALUES (?, ?, ?, ?)`
  )
    .bind(verifyId, userRow.id, tokenHash, expiresAtIso)
    .run();

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_users",
    item: userRow.id,
    user: caller,
    comment: "Email verification requested",
  });

  if (isAdminCaller) {
    return c.json({
      data: {
        ok: true,
        verification_token: rawToken,
        expires_at: expiresAtIso,
      },
    });
  }

  return c.json({ data: { ok: true } });
});

authRoutes.post("/email-verify/confirm", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = emailVerifyConfirmSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Valid verification token is required."
    );
  }

  enforceRateLimit(c, {
    namespace: "auth:email_verify_confirm",
    max: 10,
    windowMs: 15 * 60_000,
  });

  const tokenHash = await sha256Hex(parsed.data.token);
  const row = await c.env.DB.prepare(
    `SELECT id, user_id, expires_at
     FROM _cms_email_verifications
     WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first<{ id: string; user_id: string; expires_at: string }>();

  if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(400, "INVALID_TOKEN", "Email verification token is invalid or expired.");
  }

  const verifiedAtIso = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE _cms_users
       SET email_verified_at = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).bind(verifiedAtIso, row.user_id),
    c.env.DB.prepare(`DELETE FROM _cms_email_verifications WHERE user_id = ?`).bind(row.user_id),
  ]);

  await logActivity(c.env.DB, {
    action: "update",
    collection: "_cms_users",
    item: row.user_id,
    user: null,
    comment: "Email verified",
  });

  return c.json({ data: { ok: true, email_verified_at: verifiedAtIso } });
});
