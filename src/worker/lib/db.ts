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
      if (typeof raw === "string") return raw;
      return JSON.stringify(raw);
    }
    default:
      return typeof raw === "object" ? JSON.stringify(raw) : raw;
  }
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
