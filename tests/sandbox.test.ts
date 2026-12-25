import { describe, expect, it } from "vitest";
import type { CollectionSchema } from "../src/shared/types";
import {
  buildFilterRule,
  buildSamplePayload,
  buildSandboxUrl,
  generateSnippets,
  type SandboxRequestConfig,
} from "../src/studio/lib/sandbox";

function baseConfig(overrides: Partial<SandboxRequestConfig> = {}): SandboxRequestConfig {
  return {
    method: "GET",
    collection: "posts",
    itemId: "",
    fields: "*",
    filterLogic: "_and",
    filters: [],
    search: "",
    sortField: "",
    sortDir: "asc",
    limit: 10,
    offset: 0,
    aggregateOp: "",
    aggregateField: "*",
    groupBy: "",
    bodyText: "{}",
    ...overrides,
  };
}

describe("API Sandbox query builder & snippet generator", () => {
  it("compiles single, combined, nested dot-path, _in, and _null filter rules", () => {
    expect(buildFilterRule([], "_and")).toBeNull();

    expect(
      buildFilterRule([{ id: "1", field: "status", op: "_eq", value: "published" }], "_and")
    ).toEqual({
      status: { _eq: "published" },
    });

    expect(
      buildFilterRule(
        [
          { id: "1", field: "author_id.name", op: "_icontains", value: "ada" },
          { id: "2", field: "status", op: "_in", value: "published, draft" },
          { id: "3", field: "archived_at", op: "_null", value: "" },
        ],
        "_or"
      )
    ).toEqual({
      _or: [
        { author_id: { name: { _icontains: "ada" } } },
        { status: { _in: ["published", "draft"] } },
        { archived_at: { _null: true } },
      ],
    });
  });

  it("builds list, aggregate, and single-item URLs accurately", () => {
    const listUrl = buildSandboxUrl(
      baseConfig({
        fields: "id,title,author_id.name",
        filters: [{ id: "1", field: "status", op: "_eq", value: "published" }],
        search: "cloudflare",
        sortField: "views",
        sortDir: "desc",
        limit: 25,
        offset: 50,
      })
    );
    const parsedList = new URL(`http://localhost${listUrl}`);
    expect(parsedList.pathname).toBe("/api/items/posts");
    expect(parsedList.searchParams.get("fields")).toBe("id,title,author_id.name");
    expect(JSON.parse(parsedList.searchParams.get("filter")!)).toEqual({
      status: { _eq: "published" },
    });
    expect(parsedList.searchParams.get("search")).toBe("cloudflare");
    expect(parsedList.searchParams.get("sort")).toBe("-views");
    expect(parsedList.searchParams.get("limit")).toBe("25");
    expect(parsedList.searchParams.get("offset")).toBe("50");

    const aggUrl = buildSandboxUrl(
      baseConfig({
        aggregateOp: "sum",
        aggregateField: "views",
        groupBy: "status",
      })
    );
    const parsedAgg = new URL(`http://localhost${aggUrl}`);
    expect(parsedAgg.searchParams.get("aggregate[sum]")).toBe("views");
    expect(parsedAgg.searchParams.get("groupBy")).toBe("status");
    expect(parsedAgg.searchParams.has("limit")).toBe(false);

    const singleUrl = buildSandboxUrl(
      baseConfig({
        itemId: "42",
        fields: "id,title",
        filters: [{ id: "1", field: "status", op: "_eq", value: "published" }],
      })
    );
    expect(singleUrl).toBe("/api/items/posts/42?fields=id%2Ctitle");
  });

  it("builds starter JSON payloads from collection metadata", () => {
    const mockCollection: CollectionSchema = {
      collection: "posts",
      type: "table",
      isSystem: false,
      primaryKey: "id",
      icon: null,
      note: null,
      displayTemplate: null,
      hidden: false,
      singleton: false,
      sort: 1,
      fields: [
        {
          collection: "posts",
          name: "id",
          sqlType: "INTEGER",
          dataType: "integer",
          nullable: false,
          defaultValue: null,
          isPrimaryKey: true,
          isAutoIncrement: true,
          isUnique: true,
          interface: "numeric",
          options: null,
          display: null,
          displayOptions: null,
          readonly: true,
          hidden: false,
          sort: 1,
          width: "full",
          note: null,
          required: false,
        },
        {
          collection: "posts",
          name: "status",
          sqlType: "TEXT",
          dataType: "string",
          nullable: false,
          defaultValue: "'draft'",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          choices: [
            { text: "Draft", value: "draft" },
            { text: "Published", value: "published" },
          ],
          interface: "select-dropdown",
          options: null,
          display: null,
          displayOptions: null,
          readonly: false,
          hidden: false,
          sort: 2,
          width: "half",
          note: null,
          required: true,
        },
        {
          collection: "posts",
          name: "views",
          sqlType: "INTEGER",
          dataType: "integer",
          nullable: false,
          defaultValue: "0",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          interface: "numeric",
          options: null,
          display: null,
          displayOptions: null,
          readonly: false,
          hidden: false,
          sort: 3,
          width: "half",
          note: null,
          required: true,
        },
        {
          collection: "posts",
          name: "author_id",
          sqlType: "INTEGER",
          dataType: "integer",
          nullable: true,
          defaultValue: null,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          interface: "select-dropdown-m2o",
          options: null,
          display: null,
          displayOptions: null,
          readonly: false,
          hidden: false,
          sort: 4,
          width: "half",
          note: null,
          required: false,
        },
        {
          collection: "posts",
          name: "created_at",
          sqlType: "TEXT",
          dataType: "datetime",
          nullable: false,
          defaultValue: "datetime('now')",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          interface: "datetime",
          options: null,
          display: null,
          displayOptions: null,
          readonly: true,
          hidden: false,
          sort: 5,
          width: "half",
          note: null,
          required: false,
        },
      ],
      relations: [
        {
          manyCollection: "posts",
          manyField: "author_id",
          oneCollection: "authors",
          oneField: "posts",
          onePrimaryKey: "id",
          onDelete: "SET NULL",
          onUpdate: "NO ACTION",
          junctionField: null,
        },
      ],
    };

    const sample = buildSamplePayload(mockCollection);
    expect(sample).toEqual({
      status: "draft",
      views: 0,
      author_id: 1,
    });
  });

  it("generates cURL, TypeScript, and JavaScript snippets with safe auth headers", () => {
    const publicSnippets = generateSnippets({
      origin: "http://localhost:5173",
      urlPath: "/api/items/posts?limit=10",
      method: "GET",
      authMode: "public",
      collection: "posts",
    });
    expect(publicSnippets.curl).toContain("curl 'http://localhost:5173/api/items/posts?limit=10'");
    expect(publicSnippets.curl).not.toContain("Authorization");
    expect(publicSnippets.typescript).toContain('import type { PostsRow } from "./flatbase-types";');
    expect(publicSnippets.typescript).not.toContain("Authorization");
    expect(publicSnippets.javascript).toContain('fetch("http://localhost:5173/api/items/posts?limit=10")');

    const sessionSnippets = generateSnippets({
      origin: "http://localhost:5173",
      urlPath: "/api/items/posts",
      method: "POST",
      authMode: "session",
      bodyText: '{"title":"Hello"}',
      collection: "posts",
    });
    expect(sessionSnippets.curl).toContain("Authorization: Bearer <YOUR_FLATBASE_TOKEN>");
    expect(sessionSnippets.curl).toContain("-X POST");
    expect(sessionSnippets.typescript).toContain('Authorization: "Bearer <YOUR_FLATBASE_TOKEN>"');
    expect(sessionSnippets.typescript).toContain('method: "POST"');

    const customSnippets = generateSnippets({
      origin: "http://localhost:5173",
      urlPath: "/api/items/posts/5",
      method: "PATCH",
      authMode: "token",
      customToken: "yn_static_abc",
      bodyText: '{"status":"published"}',
      collection: "posts",
    });
    expect(customSnippets.curl).toContain("Authorization: Bearer yn_static_abc");
    expect(customSnippets.javascript).toContain('Authorization: "Bearer yn_static_abc"');
  });
});
