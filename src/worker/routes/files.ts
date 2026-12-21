import { Hono } from "hono";
import { z } from "zod";
import type { CmsFile, CmsFolder } from "@shared/types";
import { logActivity } from "../lib/activity";
import { resolveJwtSecret, signJwt, verifyJwt } from "../lib/crypto";
import { escapeLike } from "../lib/query";
import { enforceRateLimit } from "../lib/rate-limit";
import { createR2PresignedPutUrl, getR2PresignConfig } from "../lib/r2-presign";
import { hasMultitenancy } from "../lib/tenants";
import { dispatchWebhooks } from "../lib/webhooks";
import { HttpError } from "../lib/db";
import { type AppContext, type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const fileRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB multipart buffer limit
const MAX_PUBLISHABLE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB limit for publishable uploads
const MAX_PRESIGN_BYTES = 250 * 1024 * 1024; // 250 MB direct/streamed upload limit
const ACTIVE_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/javascript",
  "application/javascript",
  "text/xml",
  "application/xml",
]);
const ACTIVE_FILE_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".xhtml",
  ".svg",
  ".js",
  ".mjs",
  ".cjs",
  ".xml",
]);

interface RawFileRow {
  id: string;
  storage_key: string;
  filename_download: string;
  title: string | null;
  type: string;
  filesize: number;
  folder: string | null;
  description: string | null;
  tags: string | null;
  tenant_id?: string | null;
  visibility?: "public" | "private";
  uploaded_by: string | null;
  uploaded_on: string;
  modified_on: string;
}

const createFolderSchema = z.object({
  name: z.string().trim().min(1, "Folder name is required.").max(120),
  parent: z.string().trim().min(1).nullable().optional(),
});

const patchFileSchema = z.object({
  title: z.string().trim().max(255).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  folder: z.string().trim().min(1).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(25).optional(),
  filename_download: z.string().trim().min(1).max(180).optional(),
  visibility: z.enum(["public", "private"]).optional(),
});

const presignSchema = z.object({
  filename: z.string().trim().min(1).max(180),
  content_type: z.string().trim().min(1).max(120).default("application/octet-stream"),
  filesize: z.number().int().min(1).max(MAX_PRESIGN_BYTES),
  title: z.string().trim().max(255).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  folder: z.string().trim().min(1).nullable().optional(),
  visibility: z.enum(["public", "private"]).default("public"),
});

const completeUploadSchema = z.object({
  ticket: z.string().min(10),
});

const signAssetSchema = z.object({
  expires_in: z.number().int().min(30).max(3600).default(300),
  download: z.boolean().optional(),
  filename: z.string().trim().min(1).max(180).optional(),
});

function sanitizeFilename(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() ?? "";
  const cleaned = base
    .replace(/\0/g, "")
    .replace(/[\r\n"]/g, "")
    .trim();
  if (!cleaned) return "upload.bin";
  if (cleaned.length <= 180) return cleaned;
  const dotIdx = cleaned.lastIndexOf(".");
  if (dotIdx > 0 && cleaned.length - dotIdx <= 16) {
    const ext = cleaned.slice(dotIdx);
    return `${cleaned.slice(0, 180 - ext.length)}${ext}`;
  }
  return cleaned.slice(0, 180);
}

function parseTagsJson(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function parseFormTags(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      // fall through to CSV parse
    }
  }
  return trimmed
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function serializeFileRow(row: RawFileRow): CmsFile {
  return {
    id: row.id,
    storage_key: row.storage_key,
    filename_download: row.filename_download,
    title: row.title,
    type: row.type,
    filesize: row.filesize,
    folder: row.folder,
    description: row.description,
    tags: parseTagsJson(row.tags),
    tenant_id: row.tenant_id ?? null,
    visibility: row.visibility ?? "public",
    uploaded_by: row.uploaded_by,
    uploaded_on: row.uploaded_on,
    modified_on: row.modified_on,
    url: `/api/assets/${row.id}`,
  };
}

function parsePagination(rawLimit: string | undefined, rawOffset: string | undefined) {
  let limit = 50;
  if (rawLimit !== undefined) {
    const parsed = Number.parseInt(rawLimit, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'limit' must be >= 1.");
    }
    limit = Math.min(parsed, 100);
  }
  let offset = 0;
  if (rawOffset !== undefined) {
    const parsed = Number.parseInt(rawOffset, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'offset' must be >= 0.");
    }
    offset = parsed;
  }
  return { limit, offset };
}

function normalizeEtag(etag: string): string {
  return etag.replace(/^W\//i, "").trim();
}

// ---------- FOLDERS ----------

fileRoutes.get("/folders", requireAuth, async (c) => {
  const res = await c.env.DB.prepare(
    "SELECT id, name, parent, created_at FROM _cms_folders ORDER BY name ASC"
  ).all<CmsFolder>();
  return c.json({ data: res.results ?? [] });
});

fileRoutes.post("/folders", requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createFolderSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid folder payload."
    );
  }

  if (parsed.data.parent) {
    const parentRow = await c.env.DB.prepare("SELECT id FROM _cms_folders WHERE id = ?")
      .bind(parsed.data.parent)
      .first<{ id: string }>();
    if (!parentRow) {
      throw new HttpError(400, "INVALID_PAYLOAD", `Parent folder "${parsed.data.parent}" not found.`);
    }
  }

  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO _cms_folders (id, name, parent) VALUES (?, ?, ?)")
    .bind(id, parsed.data.name, parsed.data.parent ?? null)
    .run();

  const created = await c.env.DB.prepare(
    "SELECT id, name, parent, created_at FROM _cms_folders WHERE id = ?"
  )
    .bind(id)
    .first<CmsFolder>();

  return c.json({ data: created }, 201);
});

fileRoutes.delete("/folders/:id", requireAuth, requireAdmin, async (c) => {
  const id = c.req.param("id");
  const result = await c.env.DB.prepare("DELETE FROM _cms_folders WHERE id = ?").bind(id).run();
  if ((result.meta.changes ?? 0) === 0) {
    throw new HttpError(404, "NOT_FOUND", `Folder "${id}" not found.`);
  }
  return c.json({ data: { id, deleted: true } });
});

// ---------- FILES ----------

fileRoutes.get("/files", requireAuth, async (c) => {
  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const search = c.req.query("search")?.trim() ?? "";
  const folder = c.req.query("folder")?.trim() ?? "";
  const type = c.req.query("type")?.trim() ?? "";
  const visibility = c.req.query("visibility")?.trim() ?? "";
  const mimePrefix = c.req.query("mime_prefix")?.trim() ?? "";

  const conditions: string[] = [];
  const bindings: unknown[] = [];

  const user = c.get("user")!;
  const mt = await hasMultitenancy(c.env.DB);
  if (mt && user.tenant_id && (!user.admin_access || user.scoped_tenant)) {
    conditions.push("tenant_id = ?");
    bindings.push(user.tenant_id);
  }

  if (search) {
    const pattern = `%${escapeLike(search)}%`;
    conditions.push(
      "(LOWER(COALESCE(title, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(filename_download) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(description, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(type) LIKE LOWER(?) ESCAPE '\\')"
    );
    bindings.push(pattern, pattern, pattern, pattern);
  }

  if (folder === "root") {
    conditions.push("folder IS NULL");
  } else if (folder) {
    conditions.push("folder = ?");
    bindings.push(folder);
  }

  const docExpr =
    "(type IN ('application/pdf', 'application/json') OR type LIKE 'text/%' OR type LIKE 'application/msword%' OR type LIKE 'application/vnd.openxmlformats-officedocument%')";

  if (type === "image") {
    conditions.push("type LIKE 'image/%'");
  } else if (type === "document") {
    conditions.push(docExpr);
  } else if (type === "other") {
    conditions.push(`(type NOT LIKE 'image/%' AND NOT ${docExpr})`);
  }

  if (visibility === "public" || visibility === "private") {
    conditions.push("visibility = ?");
    bindings.push(visibility);
  } else if (visibility) {
    throw new HttpError(400, "INVALID_QUERY", "Query parameter 'visibility' must be 'public' or 'private'.");
  }

  if (mimePrefix) {
    conditions.push("LOWER(type) LIKE LOWER(?) ESCAPE '\\'");
    bindings.push(`${escapeLike(mimePrefix)}%`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countStmt = c.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM _cms_files ${whereSql}`
  ).bind(...bindings);

  const listStmt = c.env.DB.prepare(
    `SELECT * FROM _cms_files ${whereSql} ORDER BY uploaded_on DESC, id DESC LIMIT ? OFFSET ?`
  ).bind(...bindings, limit, offset);

  const [countRes, listRes] = await c.env.DB.batch([countStmt, listStmt]);
  const totalCount = (countRes?.results?.[0] as { count: number } | undefined)?.count ?? 0;
  const rows = (listRes?.results ?? []) as RawFileRow[];

  return c.json({
    data: rows.map(serializeFileRow),
    meta: {
      total_count: totalCount,
      limit,
      offset,
    },
  });
});

// ---------- LARGE DIRECT / STREAMED R2 UPLOADS ----------

fileRoutes.post("/files/presign", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = presignSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", parsed.error.issues[0]?.message ?? "Invalid presign request.");
  }

  const id = crypto.randomUUID();
  const safeName = sanitizeFilename(parsed.data.filename);
  const now = new Date();
  const ym = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const storageKey = `uploads/${ym}/${id}-${safeName}`;

  const secret = await resolveJwtSecret(c.env);
  const { token: ticket } = await signJwt(
    {
      sub: user.id,
      typ: "r2_up",
      fid: id,
      key: storageKey,
      uid: user.id,
      tid: user.tenant_id ?? null,
      fn: safeName,
      ct: parsed.data.content_type,
      vis: parsed.data.visibility,
      ttl: parsed.data.title ?? null,
      dsc: parsed.data.description ?? null,
      fld: parsed.data.folder ?? null,
    },
    secret,
    900
  );

  const s3Config = getR2PresignConfig(c.env);
  if (s3Config) {
    const uploadUrl = await createR2PresignedPutUrl(s3Config, storageKey, 900);
    return c.json({
      data: {
        mode: "s3-presigned",
        method: "PUT",
        upload_url: uploadUrl,
        storage_key: storageKey,
        ticket,
        expires_in: 900,
      },
    });
  }

  const origin = new URL(c.req.url).origin;
  return c.json({
    data: {
      mode: "worker-stream",
      method: "PUT",
      upload_url: `${origin}/api/files/upload?ticket=${encodeURIComponent(ticket)}`,
      storage_key: storageKey,
      ticket,
      expires_in: 900,
    },
  });
});

fileRoutes.put("/files/upload", async (c) => {
  const ticket = c.req.query("ticket")?.trim();
  if (!ticket) {
    throw new HttpError(400, "INVALID_TOKEN", "Missing upload ticket.");
  }
  const secret = await resolveJwtSecret(c.env);
  const claims = await verifyJwt<Record<string, unknown>>(ticket, secret);
  if (!claims || claims.typ !== "r2_up" || typeof claims.key !== "string") {
    throw new HttpError(401, "INVALID_TOKEN", "Invalid or expired upload ticket.");
  }

  const storage = c.env.STORAGE;
  if (!storage) {
    throw new HttpError(503, "R2_NOT_CONFIGURED", "Cloudflare R2 storage is not enabled.");
  }

  const rawBody = c.req.raw.body;
  if (!rawBody) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Request body stream is required.");
  }

  const contentLengthRaw = c.req.header("Content-Length");
  const contentLength = contentLengthRaw ? Number.parseInt(contentLengthRaw, 10) : NaN;
  const httpMetadata = {
    contentType: typeof claims.ct === "string" ? claims.ct : "application/octet-stream",
  };

  if (Number.isFinite(contentLength) && contentLength > 0 && typeof FixedLengthStream === "function") {
    const fixed = new FixedLengthStream(contentLength);
    void rawBody.pipeTo(fixed.writable).catch(() => {});
    await storage.put(claims.key, fixed.readable, { httpMetadata });
  } else {
    const buf = await c.req.arrayBuffer();
    await storage.put(claims.key, buf, { httpMetadata });
  }

  return c.json({ data: { uploaded: true, storage_key: claims.key } });
});

fileRoutes.post("/files/complete", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = completeUploadSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Field 'ticket' is required.");
  }

  const secret = await resolveJwtSecret(c.env);
  const claims = await verifyJwt<Record<string, unknown>>(parsed.data.ticket, secret);
  if (
    !claims ||
    claims.typ !== "r2_up" ||
    typeof claims.key !== "string" ||
    typeof claims.fid !== "string" ||
    claims.uid !== user.id
  ) {
    throw new HttpError(401, "INVALID_TOKEN", "Invalid or expired upload ticket.");
  }

  const storage = c.env.STORAGE;
  if (!storage) {
    throw new HttpError(503, "R2_NOT_CONFIGURED", "Cloudflare R2 storage is not enabled.");
  }

  const head = await storage.head(claims.key);
  if (!head) {
    throw new HttpError(404, "UPLOAD_NOT_FOUND", "Uploaded object not found in R2 storage.");
  }

  const mt = await hasMultitenancy(c.env.DB);
  const id = claims.fid;
  const safeName = typeof claims.fn === "string" ? claims.fn : "upload.bin";
  const contentType = typeof claims.ct === "string" ? claims.ct : "application/octet-stream";
  const visibility = claims.vis === "private" ? "private" : "public";
  const title = typeof claims.ttl === "string" ? claims.ttl : null;
  const description = typeof claims.dsc === "string" ? claims.dsc : null;
  const folder = typeof claims.fld === "string" ? claims.fld : null;
  const tenantId = typeof claims.tid === "string" ? claims.tid : null;

  if (mt) {
    await c.env.DB.prepare(
      `INSERT INTO _cms_files
         (id, storage_key, filename_download, title, type, filesize, folder, description, tags, uploaded_by, tenant_id, visibility)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`
    )
      .bind(id, claims.key, safeName, title, contentType, head.size, folder, description, user.id, tenantId, visibility)
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO _cms_files
         (id, storage_key, filename_download, title, type, filesize, folder, description, tags, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`
    )
      .bind(id, claims.key, safeName, title, contentType, head.size, folder, description, user.id)
      .run();
  }

  const created = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();
  const serialized = serializeFileRow(created!);

  await logActivity(c.env.DB, {
    action: "upload",
    collection: "_cms_files",
    item: id,
    user,
    payload: { filename: safeName, filesize: head.size, visibility },
  });

  return c.json({ data: serialized }, 201);
});

fileRoutes.post("/files/:id/sign", requireAuth, async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();
  if (!row) {
    throw new HttpError(404, "NOT_FOUND", `File "${id}" not found.`);
  }

  const user = c.get("user")!;
  if (!user.admin_access && row.tenant_id && row.tenant_id !== user.tenant_id) {
    throw new HttpError(403, "FORBIDDEN", "You do not have access to sign this file.");
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = signAssetSchema.safeParse(body ?? {});
  const expiresIn = parsed.success ? parsed.data.expires_in : 300;
  const signedDisp =
    parsed.success && parsed.data.download !== undefined
      ? parsed.data.download
        ? "attachment"
        : "inline"
      : undefined;
  const signedFilename =
    parsed.success && parsed.data.filename ? sanitizeFilename(parsed.data.filename) : undefined;

  const secret = await resolveJwtSecret(c.env);
  const { token: sig } = await signJwt(
    {
      sub: row.id,
      typ: "asset",
      fid: row.id,
      ...(signedDisp ? { disp: signedDisp } : {}),
      ...(signedFilename ? { fn: signedFilename } : {}),
    },
    secret,
    expiresIn
  );

  return c.json({
    data: {
      url: `/api/assets/${row.id}?sig=${encodeURIComponent(sig)}`,
      expires_in: expiresIn,
    },
  });
});

fileRoutes.get("/files/:id", requireAuth, async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();
  if (!row) {
    throw new HttpError(404, "NOT_FOUND", `File "${id}" not found.`);
  }
  const user = c.get("user")!;
  if (!user.admin_access && row.tenant_id && row.tenant_id !== user.tenant_id) {
    throw new HttpError(403, "FORBIDDEN", "You do not have access to this file.");
  }
  return c.json({ data: serializeFileRow(row) });
});

fileRoutes.post("/files", async (c) => {
  const uploader = c.get("user");
  if (!uploader) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Authentication required.");
  }
  const isPublishableUpload = c.get("apiKeyType") === "publishable";
  if (isPublishableUpload) {
    if (!c.get("apiKeyScopes")?.includes("files:upload_private")) {
      throw new HttpError(
        403,
        "INSUFFICIENT_SCOPE",
        'Publishable key requires "files:upload_private" scope to upload files.'
      );
    }
    enforceRateLimit(c, {
      namespace: "files:public_upload",
      keySuffix: uploader.tenant_id ?? "global",
      max: 15,
      windowMs: 10 * 60_000,
    });
  }

  const maxAllowedBytes = isPublishableUpload ? MAX_PUBLISHABLE_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
  const rawContentLength = c.req.header("Content-Length");
  if (rawContentLength) {
    const parsedLen = Number.parseInt(rawContentLength, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxAllowedBytes + 1024 * 1024) {
      throw new HttpError(
        400,
        "FILE_TOO_LARGE",
        `Request exceeds maximum allowed upload size of ${maxAllowedBytes / (1024 * 1024)} MB.`
      );
    }
  }
  const formData = await c.req.formData().catch(() => null);
  if (!formData) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Expected multipart/form-data upload.");
  }

  const fileEntry = formData.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    throw new HttpError(400, "INVALID_PAYLOAD", "Form field 'file' is required.");
  }

  const uploadedFile = fileEntry as File;
  if (uploadedFile.size <= 0) {
    throw new HttpError(400, "INVALID_PAYLOAD", "Uploaded file cannot be empty.");
  }
  if (uploadedFile.size > maxAllowedBytes) {
    throw new HttpError(
      400,
      "FILE_TOO_LARGE",
      `File exceeds maximum allowed size of ${maxAllowedBytes / (1024 * 1024)} MB.`
    );
  }

  const id = crypto.randomUUID();
  const safeName = sanitizeFilename(uploadedFile.name || "upload.bin");
  const storageKey = `${id}/${safeName}`;
  const contentType = uploadedFile.type || "application/octet-stream";

  if (isPublishableUpload) {
    const mimeBase = contentType.split(";")[0]!.trim().toLowerCase();
    const dotIdx = safeName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? safeName.slice(dotIdx).toLowerCase() : "";
    if (ACTIVE_CONTENT_TYPES.has(mimeBase) || ACTIVE_FILE_EXTENSIONS.has(ext)) {
      throw new HttpError(
        400,
        "UNSUPPORTED_MEDIA_TYPE",
        `File type "${mimeBase}" is not allowed for publishable uploads.`
      );
    }
  }

  const rawTitle = formData.get("title");
  const title =
    typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim().slice(0, 255) : safeName;
  const rawDescription = formData.get("description");
  const description =
    typeof rawDescription === "string" && rawDescription.trim()
      ? rawDescription.trim().slice(0, 2000)
      : null;
  const rawFolder = formData.get("folder");
  const folder =
    !isPublishableUpload &&
    typeof rawFolder === "string" &&
    rawFolder.trim() &&
    rawFolder.trim() !== "root"
      ? rawFolder.trim()
      : null;
  const tags = parseFormTags(formData.get("tags"));

  if (folder) {
    const folderExists = await c.env.DB.prepare("SELECT id FROM _cms_folders WHERE id = ?")
      .bind(folder)
      .first<{ id: string }>();
    if (!folderExists) {
      throw new HttpError(400, "INVALID_PAYLOAD", `Folder "${folder}" does not exist.`);
    }
  }

  const storage = c.env.STORAGE;
  if (!storage) {
    throw new HttpError(
      503,
      "R2_NOT_CONFIGURED",
      "Cloudflare R2 storage (STORAGE binding) is not enabled on this Worker. Enable R2 in your Cloudflare dashboard and redeploy."
    );
  }

  const buffer = await uploadedFile.arrayBuffer();
  await storage.put(storageKey, buffer, {
    httpMetadata: { contentType },
  });

  const rawVisibility = formData.get("visibility");
  const visibility = isPublishableUpload
    ? "private"
    : rawVisibility === "private"
      ? "private"
      : "public";
  const mt = await hasMultitenancy(c.env.DB);
  const uploadedBy = isPublishableUpload ? null : uploader.id;

  try {
    if (mt) {
      await c.env.DB.prepare(
        `INSERT INTO _cms_files
           (id, storage_key, filename_download, title, type, filesize, folder, description, tags, uploaded_by, tenant_id, visibility)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          id,
          storageKey,
          safeName,
          title,
          contentType,
          uploadedFile.size,
          folder,
          description,
          JSON.stringify(tags),
          uploadedBy,
          uploader.tenant_id ?? null,
          visibility
        )
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO _cms_files
           (id, storage_key, filename_download, title, type, filesize, folder, description, tags, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          id,
          storageKey,
          safeName,
          title,
          contentType,
          uploadedFile.size,
          folder,
          description,
          JSON.stringify(tags),
          uploadedBy
        )
        .run();
    }
  } catch (err) {
    await c.env.STORAGE.delete(storageKey).catch(() => {});
    throw err;
  }

  const created = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();

  const serialized = serializeFileRow(created!);
  await logActivity(c.env.DB, {
    action: "upload",
    collection: "_cms_files",
    item: id,
    user: isPublishableUpload ? null : uploader,
    payload: {
      filename: safeName,
      type: contentType,
      filesize: uploadedFile.size,
      folder,
    },
  });
  dispatchWebhooks(c, {
    action: "upload",
    collection: "_cms_files",
    item: id,
    user: uploader,
    payload: serialized,
  });

  if (isPublishableUpload) {
    return c.json(
      {
        data: {
          id: serialized.id,
          filename_download: serialized.filename_download,
          type: serialized.type,
          filesize: serialized.filesize,
          visibility: "private",
        },
      },
      201
    );
  }

  return c.json({ data: serialized }, 201);
});

fileRoutes.patch("/files/:id", requireAuth, async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();
  if (!existing) {
    throw new HttpError(404, "NOT_FOUND", `File "${id}" not found.`);
  }
  const user = c.get("user")!;
  if (!user.admin_access && existing.uploaded_by !== user.id) {
    throw new HttpError(403, "FORBIDDEN", "You can only update files you uploaded.");
  }

  const body = await c.req.json().catch(() => null);
  const parsed = patchFileSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid file metadata update."
    );
  }

  if (parsed.data.folder) {
    const folderExists = await c.env.DB.prepare("SELECT id FROM _cms_folders WHERE id = ?")
      .bind(parsed.data.folder)
      .first<{ id: string }>();
    if (!folderExists) {
      throw new HttpError(400, "INVALID_PAYLOAD", `Folder "${parsed.data.folder}" does not exist.`);
    }
  }

  const nextTitle =
    parsed.data.title !== undefined ? parsed.data.title : existing.title;
  const nextDescription =
    parsed.data.description !== undefined ? parsed.data.description : existing.description;
  const nextFolder =
    parsed.data.folder !== undefined ? parsed.data.folder : existing.folder;
  const nextTags =
    parsed.data.tags !== undefined ? JSON.stringify(parsed.data.tags) : existing.tags;
  const nextFilename =
    parsed.data.filename_download !== undefined
      ? sanitizeFilename(parsed.data.filename_download)
      : existing.filename_download;
  const nextVisibility = parsed.data.visibility ?? existing.visibility ?? "public";
  const mt = await hasMultitenancy(c.env.DB);

  if (mt) {
    await c.env.DB.prepare(
      `UPDATE _cms_files
       SET title = ?, description = ?, folder = ?, tags = ?, filename_download = ?, visibility = ?, modified_on = datetime('now')
       WHERE id = ?`
    )
      .bind(nextTitle, nextDescription, nextFolder, nextTags, nextFilename, nextVisibility, id)
      .run();
  } else {
    await c.env.DB.prepare(
      `UPDATE _cms_files
       SET title = ?, description = ?, folder = ?, tags = ?, filename_download = ?, modified_on = datetime('now')
       WHERE id = ?`
    )
      .bind(nextTitle, nextDescription, nextFolder, nextTags, nextFilename, id)
      .run();
  }

  const updated = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();

  return c.json({ data: serializeFileRow(updated!) });
});

fileRoutes.delete("/files/:id", requireAuth, async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();
  if (!existing) {
    throw new HttpError(404, "NOT_FOUND", `File "${id}" not found.`);
  }
  const user = c.get("user")!;
  if (!user.admin_access && existing.uploaded_by !== user.id) {
    throw new HttpError(403, "FORBIDDEN", "You can only delete files you uploaded.");
  }

  if (c.env.STORAGE) {
    await c.env.STORAGE.delete(existing.storage_key);
  }
  await c.env.DB.prepare("DELETE FROM _cms_files WHERE id = ?").bind(id).run();

  await logActivity(c.env.DB, {
    action: "delete",
    collection: "_cms_files",
    item: id,
    user: c.get("user"),
    payload: { filename: existing.filename_download },
  });
  dispatchWebhooks(c, {
    action: "delete",
    collection: "_cms_files",
    item: id,
    user: c.get("user"),
    payload: { filename: existing.filename_download },
  });

  return c.json({ data: { id, deleted: true } });
});

// ---------- R2 ASSET DELIVERY (PUBLIC + PRIVATE SIGNED) ----------

function parseByteRange(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | "invalid" {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";
  if (totalSize <= 0) return "invalid";

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    // Suffix range: bytes=-500 (last 500 bytes)
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart!, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize) {
      return "invalid";
    }
    if (end >= totalSize) end = totalSize - 1;
    if (end < start) return "invalid";
  }

  return { start, end };
}

async function handleAssetDelivery(c: AppContext, isHead: boolean) {
  const id = c.req.param("id")!;
  const row = await c.env.DB.prepare("SELECT * FROM _cms_files WHERE id = ?")
    .bind(id)
    .first<RawFileRow>();
  if (!row) {
    throw new HttpError(404, "NOT_FOUND", `Asset "${id}" not found.`);
  }

  let signedDisp: "inline" | "attachment" | null = null;
  let signedFilename: string | null = null;

  const sig = c.req.query("sig")?.trim();
  let sigValid = false;
  if (sig) {
    const secret = await resolveJwtSecret(c.env);
    const claims = await verifyJwt<Record<string, unknown>>(sig, secret);
    if (claims && claims.typ === "asset" && claims.fid === row.id) {
      sigValid = true;
      if (claims.disp === "inline" || claims.disp === "attachment") {
        signedDisp = claims.disp;
      }
      if (typeof claims.fn === "string" && claims.fn.trim()) {
        signedFilename = sanitizeFilename(claims.fn);
      }
    }
  }

  const isPrivate = row.visibility === "private";
  if (isPrivate) {
    let authorized = sigValid;
    if (!authorized) {
      const user = c.get("user");
      if (user && c.get("apiKeyType") !== "publishable") {
        if (user.admin_access && !user.scoped_tenant) {
          authorized = true;
        } else if (row.tenant_id && user.tenant_id === row.tenant_id) {
          authorized = true;
        } else if (!row.tenant_id && row.uploaded_by === user.id) {
          authorized = true;
        }
      }
    }
    if (!authorized) {
      throw new HttpError(
        c.get("user") ? 403 : 401,
        "PRIVATE_ASSET",
        "This asset is private and requires authorization or a signed download URL."
      );
    }
  }

  if (!c.env.STORAGE) {
    throw new HttpError(
      503,
      "R2_NOT_CONFIGURED",
      "Cloudflare R2 storage (STORAGE binding) is not enabled on this Worker."
    );
  }

  const cacheControl = isPrivate
    ? "private, no-store"
    : "public, max-age=31536000, immutable";

  const mimeBase = (row.type || "application/octet-stream").split(";")[0]!.trim().toLowerCase();
  const forceAttachment = ACTIVE_CONTENT_TYPES.has(mimeBase);
  const requestedDisposition =
    signedDisp ?? (c.req.query("download") === "1" ? "attachment" : "inline");
  const disposition = forceAttachment ? "attachment" : requestedDisposition;
  const effectiveName = signedFilename ?? row.filename_download;
  const safeDownloadName = effectiveName.replace(/[\\;"\r\n]/g, "") || "download.bin";

  if (isHead) {
    const headObj = await c.env.STORAGE.head(row.storage_key);
    if (!headObj) {
      throw new HttpError(404, "NOT_FOUND", `Asset object missing for "${id}".`);
    }
    return new Response(null, {
      status: 200,
      headers: {
        "Content-Type": row.type || "application/octet-stream",
        "Content-Length": String(headObj.size),
        "Accept-Ranges": "bytes",
        ETag: headObj.httpEtag,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Content-Disposition": `${disposition}; filename="${safeDownloadName}"`,
      },
    });
  }

  // Handle HTTP Byte-Range requests (206 Partial Content / 416 Range Not Satisfiable)
  const rangeHeader = c.req.header("Range");
  if (rangeHeader) {
    const headObj = await c.env.STORAGE.head(row.storage_key);
    if (!headObj) {
      throw new HttpError(404, "NOT_FOUND", `Asset object missing for "${id}".`);
    }
    const parsedRange = parseByteRange(rangeHeader, headObj.size);
    if (parsedRange === "invalid") {
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${headObj.size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": cacheControl,
        },
      });
    }
    const { start, end } = parsedRange;
    const length = end - start + 1;
    const rangedObj = await c.env.STORAGE.get(row.storage_key, {
      range: { offset: start, length },
    });
    if (!rangedObj) {
      throw new HttpError(404, "NOT_FOUND", `Asset object missing for "${id}".`);
    }
    return new Response(rangedObj.body, {
      status: 206,
      headers: {
        "Content-Type": row.type || "application/octet-stream",
        "Content-Length": String(length),
        "Content-Range": `bytes ${start}-${end}/${headObj.size}`,
        "Accept-Ranges": "bytes",
        ETag: rangedObj.httpEtag,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Content-Disposition": `${disposition}; filename="${safeDownloadName}"`,
      },
    });
  }

  const obj = await c.env.STORAGE.get(row.storage_key);
  if (!obj) {
    throw new HttpError(404, "NOT_FOUND", `Asset object missing for "${id}".`);
  }

  const ifNoneMatch = c.req.header("If-None-Match");
  if (!isPrivate && ifNoneMatch && normalizeEtag(ifNoneMatch) === normalizeEtag(obj.httpEtag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: obj.httpEtag,
        "Cache-Control": cacheControl,
      },
    });
  }

  // Optional on-the-fly Cloudflare Image Resizing for raster images (?w=&h=&fit=&format=&q=)
  const rawW = c.req.query("w");
  const rawH = c.req.query("h");
  const rawFit = c.req.query("fit");
  const rawFormat = c.req.query("format");
  const rawQ = c.req.query("q");
  const wantsTransform = Boolean(rawW || rawH || rawFit || rawFormat || rawQ);
  const isTransformableRaster =
    !forceAttachment &&
    disposition === "inline" &&
    (mimeBase === "image/jpeg" ||
      mimeBase === "image/png" ||
      mimeBase === "image/webp" ||
      mimeBase === "image/avif" ||
      mimeBase === "image/gif");

  let transformStatus: "bypass" | "fallback" | null = null;
  if (wantsTransform && isTransformableRaster) {
    const parseDim = (val: string | undefined, label: string): number | undefined => {
      if (!val) return undefined;
      const n = Number.parseInt(val, 10);
      if (!Number.isFinite(n) || n < 1 || n > 4096) {
        throw new HttpError(400, "INVALID_QUERY", `Query parameter '${label}' must be between 1 and 4096.`);
      }
      return n;
    };
    const width = parseDim(rawW, "w");
    const height = parseDim(rawH, "h");
    const allowedFits = new Set(["scale-down", "contain", "cover", "crop", "pad"]);
    if (rawFit && !allowedFits.has(rawFit)) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'fit' must be one of: scale-down, contain, cover, crop, pad.");
    }
    const allowedFormats = new Set(["auto", "avif", "webp", "jpeg", "png"]);
    if (rawFormat && !allowedFormats.has(rawFormat)) {
      throw new HttpError(400, "INVALID_QUERY", "Query parameter 'format' must be one of: auto, avif, webp, jpeg, png.");
    }
    let quality: number | undefined;
    if (rawQ) {
      const qNum = Number.parseInt(rawQ, 10);
      if (!Number.isFinite(qNum) || qNum < 1 || qNum > 100) {
        throw new HttpError(400, "INVALID_QUERY", "Query parameter 'q' must be between 1 and 100.");
      }
      quality = qNum;
    }

    // Attempt Cloudflare Image Resizing on Cloudflare edge (avoid self-fetch loops in local dev)
    const isCloudflareEdge = Boolean(c.req.header("CF-Ray")) && c.req.header("X-Yunus-Raw-Asset") !== "1";
    if (isCloudflareEdge) {
      try {
        const rawUrl = new URL(c.req.url);
        rawUrl.searchParams.delete("w");
        rawUrl.searchParams.delete("h");
        rawUrl.searchParams.delete("fit");
        rawUrl.searchParams.delete("format");
        rawUrl.searchParams.delete("q");
        const cfImage: Record<string, unknown> = {};
        if (width) cfImage.width = width;
        if (height) cfImage.height = height;
        if (rawFit) cfImage.fit = rawFit;
        if (rawFormat && rawFormat !== "auto") cfImage.format = rawFormat;
        if (quality) cfImage.quality = quality;

        const transformed = await fetch(rawUrl.toString(), {
          headers: {
            "X-Yunus-Raw-Asset": "1",
            ...(c.req.header("Authorization") ? { Authorization: c.req.header("Authorization")! } : {}),
            ...(c.req.header("Accept") ? { Accept: c.req.header("Accept")! } : {}),
          },
          cf: { image: cfImage },
        } as RequestInit);

        if (transformed.ok && transformed.body) {
          const outHeaders = new Headers(transformed.headers);
          outHeaders.set("Cache-Control", cacheControl);
          outHeaders.set("X-Content-Type-Options", "nosniff");
          outHeaders.set("Content-Security-Policy", "sandbox; default-src 'none'");
          outHeaders.set("Content-Disposition", `${disposition}; filename="${safeDownloadName}"`);
          outHeaders.set("X-Yunus-Image-Transform", "applied");
          return new Response(transformed.body, { status: 200, headers: outHeaders });
        }
        transformStatus = "fallback";
      } catch {
        transformStatus = "fallback";
      }
    } else {
      transformStatus = "fallback";
    }
  }

  const responseHeaders: Record<string, string> = {
    "Content-Type": row.type || "application/octet-stream",
    "Content-Length": String(obj.size),
    "Accept-Ranges": "bytes",
    ETag: obj.httpEtag,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Content-Disposition": `${disposition}; filename="${safeDownloadName}"`,
  };
  if (transformStatus) {
    responseHeaders["X-Yunus-Image-Transform"] = transformStatus;
  }

  return new Response(obj.body, {
    status: 200,
    headers: responseHeaders,
  });
}

fileRoutes.on("HEAD", "/assets/:id", (c) => handleAssetDelivery(c, true));
fileRoutes.get("/assets/:id", (c) => handleAssetDelivery(c, false));
