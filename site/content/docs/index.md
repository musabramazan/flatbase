---
title: Flatbase Documentation
description: Guides and API reference for Flatbase v1.3.0 — the Cloudflare-native headless CMS, Data Studio, multi-tenant BaaS, and 25-tool MCP server.
category: Documentation
navigation: false
---

**Flatbase** runs a headless CMS, relational Data Studio, multi-tenant BaaS, and native MCP server directly on **Cloudflare Workers**, **D1 (SQLite)**, **R2**, and **Durable Objects**. Your application tables stay plain SQLite with no external database or ORM lock-in.

::callout{icon="i-lucide-zap" color="primary"}
**Getting started** — Run locally in under two minutes with the [Quickstart](/docs/getting-started/quickstart), or provision Workers, D1, R2, and Durable Objects via [Deploy to Cloudflare](/docs/getting-started/deployment).
::

## Explore by topic

### Getting started
- [Introduction & Architecture](/docs/getting-started/introduction) — How Flatbase maps onto Workers, D1, R2, and Durable Objects.
- [Quickstart (Local Dev)](/docs/getting-started/quickstart) — Clone, migrate local D1, seed optional demo data, and launch Studio.
- [Deploy to Cloudflare](/docs/getting-started/deployment) — One-click Cloudflare deploy, `deploy:setup` CLI, secrets, and CORS.

### Data & Studio
- [Studio Guide](/docs/data-and-studio/studio-guide) — Table, Cards, Kanban, and Calendar views, Markdown editor, bookmarks, themes, and bulk CSV/JSON tools.
- [Schema Studio & Live DDL](/docs/data-and-studio/schema-and-ddl) — Visual ERD, table/column editing, SQL Console, and portable JSON snapshots.
- [Relational REST API](/docs/data-and-studio/rest-api) — Nested M2O/O2M/M2M hydration, filter AST, SQL aggregations, `/api/batch` writes and queries, and `ETag` optimistic concurrency.
- [Typed SDK & OpenAPI](/docs/data-and-studio/sdk-and-openapi) — Auto-generated TypeScript types, zero-dependency client SDK, and RBAC-scoped OpenAPI 3.1.

### Auth & security
- [Authentication & Sessions](/docs/auth-and-security/authentication) — JWT access tokens, `HttpOnly` refresh rotation with BFF grace window, session revocation, password reset, scoped and publishable keys, invites, and rate limiting.
- [RBAC & Visual Rule Builder](/docs/auth-and-security/rbac-and-rules) — Roles, policies, field allowlists, visual row-level rules, and quick templates.
- [Opt-In Multi-Tenancy](/docs/auth-and-security/multi-tenancy) — Automatic `$CURRENT_TENANT` isolation, `X-Flatbase-Tenant` header switching, anti-spoofing write guards, tenant usage metrics, and instant 403 suspension.

### Platform & edge
- [Files & R2 Storage](/docs/platform/files-and-r2) — Public/private visibility, signed URLs with tamper-proof disposition, R2 multipart uploads up to 5 GB, HTTP Byte-Range (`206`) streaming, and zero-buffer ZIP archives.
- [Realtime (Durable Objects)](/docs/platform/realtime) — 30-second signed tickets, server-side tenant and field-filtered WebSocket Hibernation channels, and SDK `subscribe()`.
- [Flows, Cron & Webhooks](/docs/platform/flows-and-webhooks) — Event/schedule/manual automation pipelines, SSRF checks, delivery retries, and HMAC-SHA256 webhook verification.
- [Revisions & Audit Log](/docs/platform/revisions-and-audit) — Record version history, one-click rollback, D1→R2 backups, and chronological activity tracking.

### AI & MCP
- [Built-in MCP Server](/docs/ai-and-mcp/mcp-server) — Streamable HTTP `/api/mcp` endpoint, all 25 RBAC-enforced JSON-RPC 2.0 tool schemas, and client configs.
