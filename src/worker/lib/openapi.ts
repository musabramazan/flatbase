import type { CollectionSchema, FieldMeta, SchemaSnapshot } from "@shared/types";

function toPascalCase(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function fieldToJsonSchema(field: FieldMeta): Record<string, unknown> {
  if (field.choices && field.choices.length > 0) {
    const values = field.choices.map((c) => c.value);
    return field.nullable
      ? { type: ["string", "null"], enum: [...values, null] }
      : { type: "string", enum: values };
  }

  let baseType: "integer" | "number" | "boolean" | "string" | "object" = "string";
  let format: string | undefined;

  switch (field.dataType) {
    case "integer":
      baseType = "integer";
      break;
    case "float":
      baseType = "number";
      break;
    case "boolean":
      baseType = "boolean";
      break;
    case "datetime":
      baseType = "string";
      format = "date-time";
      break;
    case "json":
      baseType = "object";
      break;
    default:
      baseType = "string";
  }

  const schema: Record<string, unknown> = {
    type: field.nullable ? [baseType, "null"] : baseType,
  };
  if (format) {
    schema.format = format;
  }
  if (field.note) {
    schema.description = field.note;
  }
  return schema;
}

function collectionSchemas(col: CollectionSchema): {
  rowSchema: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
} {
  const rowProps: Record<string, unknown> = {};
  const inputProps: Record<string, unknown> = {};
  const inputRequired: string[] = [];

  for (const field of col.fields) {
    rowProps[field.name] = fieldToJsonSchema(field);
    if (field.isPrimaryKey && field.isAutoIncrement) continue;
    inputProps[field.name] = fieldToJsonSchema(field);
    if (field.required) {
      inputRequired.push(field.name);
    }
  }

  const rowSchema: Record<string, unknown> = {
    type: "object",
    properties: rowProps,
    required: col.fields.map((f) => f.name),
  };

  const inputSchema: Record<string, unknown> = {
    type: "object",
    properties: inputProps,
  };
  if (inputRequired.length > 0) {
    inputSchema.required = inputRequired;
  }

  return { rowSchema, inputSchema };
}

export function generateOpenApiSpec(
  schema: SchemaSnapshot,
  options: { serverUrl: string; projectName: string }
): Record<string, unknown> {
  const userCollections = Object.values(schema.collections)
    .filter((c) => !c.isSystem)
    .sort((a, b) => a.collection.localeCompare(b.collection));

  const schemas: Record<string, unknown> = {
    ErrorResponse: {
      type: "object",
      properties: {
        errors: {
          type: "array",
          items: {
            type: "object",
            properties: {
              message: { type: "string" },
              extensions: {
                type: "object",
                properties: { code: { type: "string" } },
              },
            },
          },
        },
      },
    },
  };

  const paths: Record<string, unknown> = {
    "/api/health": {
      get: {
        tags: ["System"],
        summary: "Worker and D1 health check",
        responses: {
          "200": { description: "Healthy response" },
        },
      },
    },
    "/api/auth/login": {
      post: {
        tags: ["Auth"],
        summary: "Authenticate with email & password",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email", "password"],
                properties: {
                  email: { type: "string", format: "email" },
                  password: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "JWT access token & user session" },
          "401": { description: "Invalid credentials" },
        },
      },
    },
    "/api/auth/me": {
      get: {
        tags: ["Auth"],
        summary: "Get current authenticated user",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "Current user identity" },
        },
      },
    },
    "/api/schema": {
      get: {
        tags: ["Schema"],
        summary: "Retrieve introspected D1 schema snapshot",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "SchemaSnapshot payload" },
        },
      },
    },
    "/api/files": {
      get: {
        tags: ["Files"],
        summary: "List stored R2 assets",
        security: [{ bearerAuth: [] }],
        responses: { "200": { description: "List of CmsFile items" } },
      },
      post: {
        tags: ["Files"],
        summary: "Upload a file to Cloudflare R2",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: {
                  file: { type: "string", format: "binary" },
                  folder: { type: "string" },
                  title: { type: "string" },
                  description: { type: "string" },
                },
              },
            },
          },
        },
        responses: { "201": { description: "Uploaded asset metadata" } },
      },
    },
    "/api/assets/{id}": {
      get: {
        tags: ["Files"],
        summary: "Stream R2 asset by file ID",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "download", in: "query", required: false, schema: { type: "string", enum: ["1"] } },
        ],
        responses: {
          "200": { description: "Asset binary stream" },
          "404": { description: "Asset not found" },
        },
      },
    },
  };

  const listQueryParams = [
    { name: "fields", in: "query", schema: { type: "string" }, description: "Comma-separated fields & nested relations (e.g. *,author_id.name)" },
    { name: "filter", in: "query", schema: { type: "string" }, description: "JSON filter AST (e.g. {\"status\":{\"_eq\":\"published\"}})" },
    { name: "search", in: "query", schema: { type: "string" }, description: "Case-insensitive search across string/text fields" },
    { name: "sort", in: "query", schema: { type: "string" }, description: "Comma-separated sort fields, prefix '-' for descending" },
    { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
    { name: "offset", in: "query", schema: { type: "integer", minimum: 0 } },
    { name: "aggregate", in: "query", schema: { type: "string" }, description: "JSON aggregate object or use aggregate[count]=*" },
    { name: "groupBy", in: "query", schema: { type: "string" }, description: "Comma-separated groupBy column names" },
  ];

  for (const col of userCollections) {
    const baseName = toPascalCase(col.collection);
    const rowRef = `${baseName}Row`;
    const inputRef = `${baseName}Input`;
    const { rowSchema, inputSchema } = collectionSchemas(col);

    schemas[rowRef] = rowSchema;
    schemas[inputRef] = inputSchema;

    const listPath = `/api/items/${col.collection}`;
    const itemPath = `/api/items/${col.collection}/{id}`;

    paths[listPath] = {
      get: {
        tags: [col.collection],
        summary: `List ${col.collection}`,
        security: [{ bearerAuth: [] }],
        parameters: listQueryParams,
        responses: {
          "200": {
            description: `Paginated list of ${col.collection}`,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: { type: "array", items: { $ref: `#/components/schemas/${rowRef}` } },
                    meta: {
                      type: "object",
                      properties: {
                        total_count: { type: "integer" },
                        filter_count: { type: "integer" },
                        limit: { type: "integer" },
                        offset: { type: "integer" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: [col.collection],
        summary: `Create item in ${col.collection}`,
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: `#/components/schemas/${inputRef}` },
            },
          },
        },
        responses: {
          "201": {
            description: "Created record",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: { $ref: `#/components/schemas/${rowRef}` },
                  },
                },
              },
            },
          },
        },
      },
    };

    paths[itemPath] = {
      get: {
        tags: [col.collection],
        summary: `Get ${col.collection} item by ID`,
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "fields", in: "query", schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "Single record",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: { $ref: `#/components/schemas/${rowRef}` },
                  },
                },
              },
            },
          },
          "404": { description: "Not found" },
        },
      },
      patch: {
        tags: [col.collection],
        summary: `Update ${col.collection} item`,
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: `#/components/schemas/${inputRef}` },
            },
          },
        },
        responses: {
          "200": { description: "Updated record" },
        },
      },
      delete: {
        tags: [col.collection],
        summary: `Delete ${col.collection} item`,
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "204": { description: "Deleted" },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: `${options.projectName} API`,
      version: `schema-v${schema.version}`,
      description:
        "Auto-generated OpenAPI 3.1 specification introspected directly from Flatbase Cloudflare D1 tables and relations.",
    },
    servers: [{ url: options.serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT or Static API Token",
        },
      },
      schemas,
    },
    paths,
  };
}
