import type { CollectionSchema, FieldMeta, SchemaSnapshot } from "@shared/types";

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function assertCollection(
  schema: SchemaSnapshot,
  name: string,
  options?: { allowSystem?: boolean }
): CollectionSchema {
  if (!options?.allowSystem && name.startsWith("_cms_")) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      `Direct item access to system collection "${name}" is forbidden.`
    );
  }
  const collection = schema.collections[name];
  if (!collection) {
    throw new HttpError(404, "COLLECTION_NOT_FOUND", `Collection "${name}" does not exist.`);
  }
  if (!options?.allowSystem && collection.isSystem) {
    throw new HttpError(
      403,
      "FORBIDDEN",
      `Direct item access to system collection "${name}" is forbidden.`
    );
  }
  return collection;
}

export function assertFields(collection: CollectionSchema, fieldNames: string[]): FieldMeta[] {
  const byName = new Map(collection.fields.map((f) => [f.name, f]));
  return fieldNames.map((name) => {
    const field = byName.get(name);
    if (!field) {
      throw new HttpError(
        400,
        "INVALID_FIELD",
        `Field "${name}" does not exist on collection "${collection.collection}".`
      );
    }
    return field;
  });
}

export function coerceFieldValue(field: FieldMeta, raw: unknown): unknown {
  if (raw === undefined) return undefined;
  if (raw === null) return null;

  switch (field.dataType) {
    case "boolean": {
      if (typeof raw === "boolean") return raw ? 1 : 0;
      if (raw === 1 || raw === "1" || raw === "true") return 1;
      if (raw === 0 || raw === "0" || raw === "false") return 0;
      throw new HttpError(400, "INVALID_PAYLOAD", `Field "${field.name}" must be a boolean.`);
    }
    case "integer": {
      if (raw === "") return field.nullable ? null : 0;
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isInteger(num)) {
        throw new HttpError(400, "INVALID_PAYLOAD", `Field "${field.name}" must be an integer.`);
      }
      return num;
    }
    case "float": {
      if (raw === "") return field.nullable ? null : 0;
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(num)) {
        throw new HttpError(400, "INVALID_PAYLOAD", `Field "${field.name}" must be a number.`);
      }
      return num;
    }
    case "json": {
      if (typeof raw === "string") {
        try {
          JSON.parse(raw);
        } catch {
          throw new HttpError(400, "INVALID_PAYLOAD", `Field "${field.name}" must be valid JSON.`);
        }
        return raw;
      }
      return JSON.stringify(raw);
    }
    default: {
      const coerced = typeof raw === "object" ? JSON.stringify(raw) : raw;
      if (field.choices && field.choices.length > 0) {
        const allowed = field.choices.map((c) => c.value);
        if (!allowed.includes(String(coerced))) {
          throw new HttpError(
            400,
            "FAILED_VALIDATION",
            `Field "${field.name}" must be one of: ${allowed.join(", ")}.`
          );
        }
      }
      return coerced;
    }
  }
}

export function hydrateFieldValue(field: FieldMeta | undefined, raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  if (!field) return raw;

  if (field.dataType === "boolean" || field.interface === "boolean") {
    if (typeof raw === "boolean") return raw;
    if (raw === 1 || raw === "1" || raw === "true") return true;
    if (raw === 0 || raw === "0" || raw === "false") return false;
    return Boolean(raw);
  }

  if (field.dataType === "json" || field.interface === "json") {
    if (typeof raw === "string") {
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
    return raw;
  }

  return raw;
}

export function hydrateRecordScalars(
  collection: CollectionSchema,
  record: Record<string, unknown>
): Record<string, unknown> {
  const fieldMap = new Map<string, FieldMeta>(collection.fields.map((f) => [f.name, f]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = hydrateFieldValue(fieldMap.get(k), v);
  }
  return out;
}

export function mapSqliteError(error: unknown): HttpError | null {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("UNIQUE constraint failed")) {
    return new HttpError(409, "RECORD_NOT_UNIQUE", message);
  }
  if (message.includes("FOREIGN KEY constraint failed")) {
    return new HttpError(400, "INVALID_FOREIGN_KEY", message);
  }
  if (message.includes("NOT NULL constraint failed")) {
    return new HttpError(400, "FAILED_VALIDATION", message);
  }
  if (message.includes("CHECK constraint failed")) {
    return new HttpError(400, "FAILED_VALIDATION", message);
  }
  return null;
}
