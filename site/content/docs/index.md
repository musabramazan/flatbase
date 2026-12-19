---
title: Yunus Documentation
description: Complete guides and API reference for Yunus — the Cloudflare-native headless CMS, Data Studio, and multi-tenant BaaS.
category: Documentation
navigation: false
---

Welcome to the **Yunus** documentation. Yunus turns **Cloudflare Workers**, **D1 (SQLite)**, **R2**, and **Durable Objects** into a complete headless CMS, relational Data Studio, and multi-tenant Backend-as-a-Service — with zero external databases or vendor lock-in.

::callout{icon="i-lucide-zap" color="primary"}
**New to Yunus?** Start with the [Quickstart](/docs/getting-started/quickstart) to run locally in under two minutes, or jump straight to [Deploy to Cloudflare](/docs/getting-started/deployment) for 1-click provisioning.
::

## Explore by Topic

### Getting Started
- [Introduction & Architecture](/docs/getting-started/introduction) — How Yunus maps onto Workers, D1, R2, and Durable Objects.
- [Quickstart (Local Dev)](/docs/getting-started/quickstart) — Clone, migrate local D1, seed optional demo data, and launch Studio.
- [Deploy to Cloudflare](/docs/getting-started/deployment) — 1-click Cloudflare deploy, `deploy:setup` CLI, secrets, and CORS.

### Data & Studio
- [Studio Guide](/docs/data-and-studio/studio-guide) — Table, Cards, Kanban, and Calendar views, Markdown editor, bookmarks, themes, and bulk CSV/JSON tools.
- [Schema Studio & Live DDL](/docs/data-and-studio/schema-and-ddl) — Visual ERD, table/column editing, SQL Console, and portable JSON snapshots.
- [Relational REST API](/docs/data-and-studio/rest-api) — Nested M2O/O2M/M2M hydration, full filter AST, operators, aggregations, and error schemas.
- [Typed SDK & OpenAPI](/docs/data-and-studio/sdk-and-openapi) — Auto-generated TypeScript types, zero-dependency client SDK, and RBAC-scoped OpenAPI 3.1.

### Auth & Security
- [Authentication & Sessions](/docs/auth-and-security/authentication) — JWT access tokens, `HttpOnly` refresh rotation, Scoped API keys, invites, and rate limiting.
- [RBAC & Visual Rule Builder](/docs/auth-and-security/rbac-and-rules) — Roles, policies, field allowlists, visual row-level rules, and quick templates.
- [Opt-In Multi-Tenancy](/docs/auth-and-security/multi-tenancy) — Automatic `$CURRENT_TENANT` isolation, anti-spoofing write guards, and instant tenant suspension.

### Platform & Edge
- [Files & R2 Storage](/docs/platform/files-and-r2) — Public/private visibility, expiring signed URLs, and 3-step >25 MB streamed uploads.
- [Realtime (Durable Objects)](/docs/platform/realtime) — Short-lived tickets, WebSocket Hibernation protocol, and SDK `subscribe()`.
- [Flows, Cron & Webhooks](/docs/platform/flows-and-webhooks) — Event/schedule/manual automation pipelines, SSRF checks, and HMAC-SHA256 webhook verification.
- [Revisions & Audit Log](/docs/platform/revisions-and-audit) — Record version history, one-click rollback, and chronological activity tracking.

### AI & MCP
- [Built-in MCP Server](/docs/ai-and-mcp/mcp-server) — Streamable HTTP `/api/mcp` endpoint, all 8 RBAC-enforced tool schemas, and client configs.
