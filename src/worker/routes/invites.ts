import { Hono } from "hono";
import { z } from "zod";
import { generateSecureToken, hashPassword, resolveJwtSecret, sha256Hex, signJwt } from "../lib/crypto";
import { HttpError } from "../lib/db";
import { enforceRateLimit } from "../lib/rate-limit";
import { logActivity } from "../lib/activity";
import { hasMultitenancy } from "../lib/tenants";
import { loadUserById, requireAdmin, type AppVariables } from "../middleware/auth";

export const inviteRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const createInviteSchema = z.object({
  email: z.string().trim().email().max(255),
  role_id: z.string().min(1),
  tenant_id: z.string().trim().min(1).nullable().optional(),
  expires_in_days: z.number().int().min(1).max(30).default(7),
});

const acceptInviteSchema = z.object({
  token: z.string().min(10),
  password: z.string().min(8).max(128),
  first_name: z.string().trim().max(80).optional(),
  last_name: z.string().trim().max(80).optional(),
});

interface InviteRow {
  id: string;
  email: string;
  role_id: string;
  role_name: string;
  invited_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

inviteRoutes.get("/", requireAdmin, async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT i.id, i.email, i.role_id, r.name AS role_name, i.invited_by,
            i.expires_at, i.accepted_at, i.created_at
     FROM _cms_user_invites i
     JOIN _cms_roles r ON r.id = i.role_id
     ORDER BY i.created_at DESC`
  ).all<InviteRow>();

  return c.json({ data: rows.results ?? [] });
});

inviteRoutes.post("/", requireAdmin, async (c) => {
  const admin = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = createInviteSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid invite payload.");
  }

  const email = parsed.data.email.toLowerCase();
  if (parsed.data.role_id === "public") {
    throw new HttpError(400, "INVALID_ROLE", "Cannot invite a user to the Public role.");
  }

  const role = await c.env.DB.prepare(`SELECT id, name FROM _cms_roles WHERE id = ?`)
    .bind(parsed.data.role_id)
    .first<{ id: string; name: string }>();
  if (!role) {
    throw new HttpError(404, "ROLE_NOT_FOUND", "Selected role does not exist.");
  }

  const existingUser = await c.env.DB.prepare(`SELECT id FROM _cms_users WHERE lower(email) = ?`)
    .bind(email)
    .first<{ id: string }>();
  if (existingUser) {
    throw new HttpError(409, "USER_EXISTS", `A user with email "${email}" already exists.`);
  }

  const id = crypto.randomUUID();
  const plaintext = `yun_inv_${generateSecureToken(24)}`;
  const tokenHash = await sha256Hex(plaintext);
  const expiresAt = new Date(Date.now() + parsed.data.expires_in_days * 86_400_000).toISOString();

  const mt = await hasMultitenancy(c.env.DB);
  if (mt) {
    await c.env.DB.prepare(
      `INSERT INTO _cms_user_invites (id, email, role_id, tenant_id, invited_by, token_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, email, role.id, parsed.data.tenant_id ?? null, admin.id, tokenHash, expiresAt)
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO _cms_user_invites (id, email, role_id, invited_by, token_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(id, email, role.id, admin.id, tokenHash, expiresAt)
      .run();
  }

  const origin = new URL(c.req.url).origin;
  const inviteUrl = `${origin}/invite?token=${encodeURIComponent(plaintext)}`;

  return c.json(
    {
      data: {
        id,
        email,
        role_id: role.id,
        role_name: role.name,
        expires_at: expiresAt,
        invite_token: plaintext,
        invite_url: inviteUrl,
      },
    },
    201
  );
});

inviteRoutes.delete("/:id", requireAdmin, async (c) => {
  const id = c.req.param("id");
  const result = await c.env.DB.prepare(`DELETE FROM _cms_user_invites WHERE id = ?`).bind(id).run();
  if ((result.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "INVITE_NOT_FOUND", "Invite not found.");
  }
  return c.body(null, 204);
});

inviteRoutes.get("/verify", async (c) => {
  enforceRateLimit(c, { namespace: "invite:verify", max: 30, windowMs: 60_000 });
  const token = c.req.query("token")?.trim();
  if (!token) {
    throw new HttpError(400, "INVALID_TOKEN", "Invite token is required.");
  }
  const tokenHash = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    `SELECT i.id, i.email, i.role_id, r.name AS role_name, i.expires_at, i.accepted_at
     FROM _cms_user_invites i
     JOIN _cms_roles r ON r.id = i.role_id
     WHERE i.token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      id: string;
      email: string;
      role_id: string;
      role_name: string;
      expires_at: string;
      accepted_at: string | null;
    }>();

  if (!row || row.accepted_at || new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(400, "INVALID_TOKEN", "This invite link is invalid or has expired.");
  }

  return c.json({
    data: {
      email: row.email,
      role_name: row.role_name,
      expires_at: row.expires_at,
    },
  });
});

inviteRoutes.post("/accept", async (c) => {
  enforceRateLimit(c, { namespace: "invite:accept", max: 10, windowMs: 60_000 });
  const body = await c.req.json().catch(() => null);
  const parsed = acceptInviteSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid accept payload.");
  }

  const tokenHash = await sha256Hex(parsed.data.token.trim());
  const mt = await hasMultitenancy(c.env.DB);
  const inviteSql = mt
    ? `SELECT id, email, role_id, tenant_id, expires_at, accepted_at
       FROM _cms_user_invites WHERE token_hash = ?`
    : `SELECT id, email, role_id, expires_at, accepted_at
       FROM _cms_user_invites WHERE token_hash = ?`;
  const invite = await c.env.DB.prepare(inviteSql)
    .bind(tokenHash)
    .first<{
      id: string;
      email: string;
      role_id: string;
      tenant_id?: string | null;
      expires_at: string;
      accepted_at: string | null;
    }>();

  if (!invite || invite.accepted_at || new Date(invite.expires_at).getTime() <= Date.now()) {
    throw new HttpError(400, "INVALID_TOKEN", "This invite link is invalid or has expired.");
  }

  const existing = await c.env.DB.prepare(`SELECT id FROM _cms_users WHERE lower(email) = ?`)
    .bind(invite.email.toLowerCase())
    .first<{ id: string }>();
  if (existing) {
    throw new HttpError(409, "USER_EXISTS", "An account with this email already exists.");
  }

  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(parsed.data.password);

  if (mt) {
    await c.env.DB.prepare(
      `INSERT INTO _cms_users (id, email, password_hash, first_name, last_name, role_id, tenant_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
    )
      .bind(
        userId,
        invite.email.toLowerCase(),
        passwordHash,
        parsed.data.first_name || null,
        parsed.data.last_name || null,
        invite.role_id,
        invite.tenant_id ?? null
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO _cms_users (id, email, password_hash, first_name, last_name, role_id, status)
       VALUES (?, ?, ?, ?, ?, ?, 'active')`
    )
      .bind(
        userId,
        invite.email.toLowerCase(),
        passwordHash,
        parsed.data.first_name || null,
        parsed.data.last_name || null,
        invite.role_id
      )
      .run();
  }

  await c.env.DB.prepare(
    `UPDATE _cms_user_invites SET accepted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
  )
    .bind(invite.id)
    .run();

  const user = await loadUserById(c.env.DB, userId);
  if (!user) {
    throw new HttpError(500, "INTERNAL_SERVER_ERROR", "Failed to load created user.");
  }

  await logActivity(c.env.DB, {
    action: "create",
    collection: "_cms_users",
    item: user.id,
    user,
    comment: "Accepted workspace invite",
  });

  const secret = await resolveJwtSecret(c.env);
  const { token: accessToken } = await signJwt({ sub: user.id, role: user.role_id }, secret, 900);

  return c.json(
    {
      data: {
        access_token: accessToken,
        user,
      },
    },
    201
  );
});
