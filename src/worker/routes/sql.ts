import { Hono } from "hono";
import { z } from "zod";
import type { SqlQueryResponse } from "@shared/types";
import { logActivity } from "../lib/activity";
import { bumpSchemaVersion } from "../lib/ddl";
import { HttpError } from "../lib/db";
import { type AppVariables, requireAdmin, requireAuth } from "../middleware/auth";

export const sqlRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const sqlBodySchema = z.object({
  sql: z.string().trim().min(1).max(20_000),
  readOnly: z.boolean().optional(),
});

const READ_ONLY_PREFIXES = new Set(["SELECT", "WITH", "PRAGMA", "EXPLAIN"]);
const MUTATING_KEYWORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "CREATE",
  "ALTER",
  "DROP",
  "ATTACH",
  "DETACH",
  "VACUUM",
  "REINDEX",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
]);
const ALLOWED_READ_ONLY_PRAGMAS = new Set([
  "TABLE_INFO",
  "TABLE_XINFO",
  "FOREIGN_KEY_LIST",
  "INDEX_LIST",
  "INDEX_INFO",
  "TABLE_LIST",
  "DATABASE_LIST",
]);
const DDL_KEYWORD_REGEX = /\b(CREATE|ALTER|DROP)\s+(TABLE|VIEW|INDEX)\b/i;

function splitSqlStatements(rawSql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < rawSql.length; i++) {
    const ch = rawSql[i]!;
    const next = rawSql[i + 1];

    if (inLineComment) {
      current += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += "/";
        i += 1;
        inBlockComment = false;
      }
      continue;
    }

    if (!inSingle && !inDouble) {
      if (ch === "-" && next === "-") {
        current += "--";
        i += 1;
        inLineComment = true;
        continue;
      }
      if (ch === "/" && next === "*") {
        current += "/*";
        i += 1;
        inBlockComment = true;
        continue;
      }
    }

    if (ch === "'" && !inDouble) {
      current += ch;
      if (inSingle && next === "'") {
        current += "'";
        i += 1;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }

    if (ch === '"' && !inSingle) {
      current += ch;
      if (inDouble && next === '"') {
        current += '"';
        i += 1;
      } else {
        inDouble = !inDouble;
      }
      continue;
    }

    if (ch === ";" && !inSingle && !inDouble) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function tokenizeBareSql(stmt: string): { words: string[]; hasEqualsOutsideLiterals: boolean } {
  const words: string[] = [];
  let hasEqualsOutsideLiterals = false;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let buf = "";

  const flush = () => {
    if (buf) {
      words.push(buf.toUpperCase());
      buf = "";
    }
  };

  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i]!;
    const next = stmt[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        i += 1;
        inBlockComment = false;
      }
      continue;
    }

    if (!inSingle && !inDouble) {
      if (ch === "-" && next === "-") {
        flush();
        i += 1;
        inLineComment = true;
        continue;
      }
      if (ch === "/" && next === "*") {
        flush();
        i += 1;
        inBlockComment = true;
        continue;
      }
    }

    if (ch === "'" && !inDouble) {
      flush();
      if (inSingle && next === "'") {
        i += 1;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '"' && !inSingle) {
      flush();
      if (inDouble && next === '"') {
        i += 1;
      } else {
        inDouble = !inDouble;
      }
      continue;
    }

    if (inSingle || inDouble) continue;

    if (ch === "=") {
      hasEqualsOutsideLiterals = true;
    }
    if (/[A-Za-z0-9_]/.test(ch)) {
      buf += ch;
    } else {
      flush();
    }
  }
  flush();
  return { words, hasEqualsOutsideLiterals };
}

function assertReadOnlyStatements(statements: string[]): string[] {
  const nonEmpty: string[] = [];
  for (const stmt of statements) {
    const { words, hasEqualsOutsideLiterals } = tokenizeBareSql(stmt);
    if (words.length === 0) continue;
    nonEmpty.push(stmt);

    const firstWord = words[0]!;
    if (!READ_ONLY_PREFIXES.has(firstWord)) {
      throw new HttpError(
        400,
        "READ_ONLY_VIOLATION",
        `Statement "${firstWord}..." is blocked while Read-Only mode is enabled.`
      );
    }

    for (const word of words) {
      if (MUTATING_KEYWORDS.has(word)) {
        throw new HttpError(
          400,
          "READ_ONLY_VIOLATION",
          `Keyword "${word}" is blocked while Read-Only mode is enabled.`
        );
      }
    }

    if (firstWord === "PRAGMA") {
      if (hasEqualsOutsideLiterals) {
        throw new HttpError(
          400,
          "READ_ONLY_VIOLATION",
          "Mutating PRAGMA assignments are blocked while Read-Only mode is enabled."
        );
      }
      const pragmaName = words[1] ?? "";
      if (!ALLOWED_READ_ONLY_PRAGMAS.has(pragmaName)) {
        throw new HttpError(
          400,
          "READ_ONLY_VIOLATION",
          `PRAGMA "${pragmaName || "unknown"}" is not permitted in Read-Only mode.`
        );
      }
    }
  }

  if (nonEmpty.length > 1) {
    throw new HttpError(
      400,
      "READ_ONLY_VIOLATION",
      "Multiple SQL statements are not allowed while Read-Only mode is enabled."
    );
  }
  return nonEmpty;
}

sqlRoutes.post("/", requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = sqlBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "FAILED_VALIDATION", parsed.error.issues[0]?.message ?? "SQL is required.");
  }

  const rawStatements = splitSqlStatements(parsed.data.sql).filter(
    (s) => tokenizeBareSql(s).words.length > 0
  );

  if (rawStatements.length === 0) {
    throw new HttpError(400, "FAILED_VALIDATION", "No executable SQL statements found.");
  }

  const statements = parsed.data.readOnly
    ? assertReadOnlyStatements(rawStatements)
    : rawStatements;

  const start = Date.now();
  let lastRows: Record<string, unknown>[] = [];
  let rowsRead = 0;
  let rowsWritten = 0;
  let changes = 0;
  let lastRowId: number | null = null;
  let touchedSchema = false;

  try {
    for (const stmt of statements) {
      if (DDL_KEYWORD_REGEX.test(stmt)) {
        touchedSchema = true;
      }
      const res = await c.env.DB.prepare(stmt).all<Record<string, unknown>>();
      lastRows = res.results ?? [];
      rowsRead += res.meta?.rows_read ?? 0;
      rowsWritten += res.meta?.rows_written ?? 0;
      changes += res.meta?.changes ?? 0;
      if (typeof res.meta?.last_row_id === "number" && res.meta.last_row_id > 0) {
        lastRowId = res.meta.last_row_id;
      }
    }
  } catch (err) {
    throw new HttpError(
      400,
      "SQL_ERROR",
      err instanceof Error ? err.message : "SQL execution failed."
    );
  }

  if (touchedSchema) {
    await bumpSchemaVersion(c.env.DB);
  }

  await logActivity(c.env.DB, {
    action: touchedSchema ? "ddl" : "update",
    collection: "_cms_sql",
    user: c.get("user"),
    comment: parsed.data.readOnly ? "Executed read-only SQL query" : "Executed SQL statement",
    payload: {
      readOnly: Boolean(parsed.data.readOnly),
      statementCount: statements.length,
      sql: parsed.data.sql.slice(0, 500),
    },
  });

  const columns =
    lastRows.length > 0 ? Object.keys(lastRows[0]!) : [];

  const response: SqlQueryResponse = {
    columns,
    rows: lastRows,
    meta: {
      durationMs: Date.now() - start,
      rowsRead,
      rowsWritten,
      changes,
      lastRowId,
      schemaRefreshed: touchedSchema,
    },
  };

  return c.json({ data: response });
});
