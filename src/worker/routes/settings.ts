import { Hono } from "hono";
import { z } from "zod";
import type { CmsSettings } from "@shared/types";
import { logActivity } from "../lib/activity";
import { HttpError } from "../lib/db";
import {
  applyPendingSystemMigrations,
  getSystemMigrationStatus,
} from "../lib/system-migrations";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const settingsRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const themePreferenceEnum = z.enum(["system", "paper", "obsidian", "midnight", "moss", "mist"]);

const updateSettingsSchema = z
  .object({
    project_name: z.string().trim().min(1, "Project name is required.").max(80).optional(),
    default_theme: themePreferenceEnum.optional(),
  })
  .refine((val) => val.project_name !== undefined || val.default_theme !== undefined, {
    message: "Provide at least one setting to update.",
  });

settingsRoutes.get("/", requireAuth, async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT project_name, default_theme, schema_version, updated_at FROM _cms_settings WHERE id = 1"
  ).first<CmsSettings>();

  return c.json({
    data: row
      ? {
          ...row,
          default_theme: row.default_theme ?? "paper",
        }
      : {
          project_name: "Flatbase",
          default_theme: "paper",
          schema_version: 1,
          updated_at: new Date().toISOString(),
        },
  });
});

settingsRoutes.patch("/", requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "FAILED_VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid settings payload."
    );
  }

  const current = await c.env.DB.prepare(
    "SELECT project_name, default_theme FROM _cms_settings WHERE id = 1"
  ).first<{ project_name: string; default_theme: string | null }>();

  const nextName = parsed.data.project_name ?? current?.project_name ?? "Flatbase";
  const nextTheme = parsed.data.default_theme ?? current?.default_theme ?? "paper";

  await c.env.DB.prepare(
    `UPDATE _cms_settings
     SET project_name = ?, default_theme = ?, updated_at = datetime('now')
     WHERE id = 1`
  )
    .bind(nextName, nextTheme)
    .run();

  const updated = await c.env.DB.prepare(
    "SELECT project_name, default_theme, schema_version, updated_at FROM _cms_settings WHERE id = 1"
  ).first<CmsSettings>();

  return c.json({ data: updated });
});

settingsRoutes.get("/system", requireAuth, requireAdmin, async (c) => {
  const status = await getSystemMigrationStatus(c.env.DB);
  return c.json({ data: status });
});

settingsRoutes.post("/system/migrate", requireAuth, requireAdmin, async (c) => {
  const result = await applyPendingSystemMigrations(c.env.DB);
  if (result.appliedNow.length > 0) {
    await logActivity(c.env.DB, {
      action: "ddl",
      collection: "d1_migrations",
      user: c.get("user"),
      comment: `Applied system migrations: ${result.appliedNow.join(", ")}`,
      payload: { applied: result.appliedNow },
    });
  }
  return c.json({ data: result });
});
