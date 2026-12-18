import type { CollectionSchema } from "@shared/types";

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "object" ? JSON.stringify(value) : String(value);
  const str = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeRowsToCsv(
  rows: Record<string, unknown>[],
  columns: string[]
): string {
  const header = columns.map(escapeCsvCell).join(",");
  const lines = rows.map((row) => columns.map((col) => escapeCsvCell(row[col])).join(","));
  return [header, ...lines].join("\r\n");
}

function splitCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentCell);
      currentCell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else if (ch === "\n") {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

export function parseCsvText(text: string): Array<Record<string, string>> {
  const matrix = splitCsvLines(text.trim());
  if (matrix.length < 2) return [];

  const headers = matrix[0]!.map((h) => h.trim());
  const records: Array<Record<string, string>> = [];

  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i]!;
    const obj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      const header = headers[j];
      if (!header) continue;
      obj[header] = row[j] ?? "";
    }
    records.push(obj);
  }

  return records;
}

export function coerceImportRow(
  raw: Record<string, unknown>,
  collection: CollectionSchema
): Record<string, unknown> {
  const fieldByName = new Map(collection.fields.map((f) => [f.name, f]));
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    const field = fieldByName.get(key);
    if (!field) continue;
    if (field.isPrimaryKey && field.isAutoIncrement) continue;

    if (value === undefined || value === null || value === "") {
      if (field.nullable) {
        out[key] = null;
      }
      continue;
    }

    if (field.dataType === "integer") {
      const num = typeof value === "number" ? value : Number.parseInt(String(value), 10);
      if (Number.isFinite(num)) out[key] = num;
      continue;
    }

    if (field.dataType === "float") {
      const num = typeof value === "number" ? value : Number.parseFloat(String(value));
      if (Number.isFinite(num)) out[key] = num;
      continue;
    }

    if (field.dataType === "boolean") {
      if (typeof value === "boolean") {
        out[key] = value ? 1 : 0;
      } else {
        const lower = String(value).trim().toLowerCase();
        out[key] = lower === "1" || lower === "true" || lower === "yes" ? 1 : 0;
      }
      continue;
    }

    out[key] = typeof value === "object" ? JSON.stringify(value) : value;
  }

  return out;
}
