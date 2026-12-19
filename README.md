# Yunus

A Cloudflare-native headless CMS, Data Studio & Multi-Tenant BaaS running on **Cloudflare Workers + D1 + R2 + Durable Objects + Workers Static Assets**, built with **Hono** and **Vue 3 + Vite + Tailwind CSS + Reka UI**.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/yunus)

## Features

- **Zero-Lock-in D1 Introspection**: Reads SQLite `sqlite_master` & `PRAGMA` metadata at runtime with optional `_cms_*` presentation overlays.
- **Filterable Relational REST API**: Nested M2O/O2M/M2M hydration (`?fields=*,author_id.name`), deep JSON filter AST (`_and`, `_or`, `_eq`, `_icontains`, `$CURRENT_USER`, `$CURRENT_TENANT`, `$NOW`), search, sort, pagination, and SQL aggregations (`?aggregate[count]=*&groupBy=status`).
- **Role-Based Access Control (RBAC) & Visual Rule Builder**: Roles, policies, field-level allowlists, a visual **Custom Rule Builder** (with plain-English summaries, quick templates, and bidirectional JSON view), multiple named **Scoped API Keys** (`read` / `write` / `*`), single-use **User Invites**, and sliding-window auth rate limiting.
- **Opt-In Multi-Tenancy**: Works out of the box as a single-tenant CMS when no tenants exist, and scales to multi-tenant BaaS with `_cms_tenants`, automatic `$CURRENT_TENANT` isolation, anti-spoofing write enforcement, instant tenant suspension (`403 TENANT_SUSPENDED`), and tenant-scoped Realtime rooms.
- **Realtime Subscriptions (Durable Objects)**: Per-collection (and per-tenant) WebSocket Hibernation hub (`/api/realtime/:collection`) with short-lived tickets, live auto-updating Studio views, and `client.subscribe()` support in the generated SDK.
- **Flows & Automations (`/flows`)**: Visual automation pipelines triggered by collection events, Cron schedules, or manual runs, with SSRF-checked `http_request`, `create_item`, `update_item`, and `log` operations plus run logs.
- **Built-in MCP Server (`/api/mcp`)**: Native Streamable HTTP Model Context Protocol (JSON-RPC 2.0) endpoint exposing 21 RBAC- and scope-enforced tools across Data, Analytics, Typed SDK Codegen, and guarded Admin Builder tiers so AI agents (Claude, Cursor, Windsurf, Antigravity) can scaffold tables, configure RBAC/tenants/flows, pull the Typed SDK, and query records safely.
- **Editorial Studio**: Linear-inspired Table, Cards, Kanban, and Calendar layouts; AST-rendered Markdown editor with live preview and inline R2 image inserts; saved filter bookmarks; 5 curated themes; and bulk CSV/JSON import & export.
- **Live Schema Studio & Codegen**: Create/drop tables, safely add/rename/rebuild/drop columns, visual SVG ERD, **SQL Console** (`/sql`), **API Sandbox** (`/sandbox`), portable JSON snapshot diff/apply, TypeScript types (`/api/schema/types.ts`), zero-dependency **Typed Client SDK** (`/api/schema/sdk.ts`), and live **OpenAPI 3.1** (`/api/openapi.json`).
- **Cloudflare R2 Media Library (`/files`)**: Public and private assets with signed expiring URLs (`POST /api/files/:id/sign`), direct streamed uploads for >25 MB files (`presign` → `upload` → `complete`), folders, metadata/tags, inline R2 asset pickers, and cached `/api/assets/:id` delivery.
- **Audit Log, Revisions & Webhooks**: Chronological activity audit log (`/activity`), record version snapshots + one-click rollback (`_cms_revisions`), and non-blocking `waitUntil` HMAC-SHA256 signed webhooks (`/webhooks`) with SSRF protection.

## Studio Routes

- `/` — Workspace Overview, KPIs & Quick Links
- `/content/:collection` — Data Grid, Cards/Kanban/Calendar views, saved filters, bulk actions, CSV/JSON export & import, item & revision history drawer
- `/schema` — Visual ERD, Table Inspector, Live DDL drawers, TypeScript / Typed SDK / SQL / Snapshot export
- `/access` — Roles, Policies, Visual Custom Rule Builder, Users, Invites & Tenants
- `/flows` — Event, Schedule & Manual Automations + Run Logs
- `/sql` — Ad-hoc D1 SQLite Console with read-only guard
- `/sandbox` — Interactive REST Query Builder, RBAC auth-mode switcher & cURL/TS/JS snippets
- `/files` — Cloudflare R2 File & Media Library (public/private visibility, signed URLs, large uploads)
- `/activity` — Admin Activity Audit Log
- `/webhooks` — HMAC-signed Event Webhooks & Delivery History
- `/settings` & `/settings/tokens` — Workspace Settings, Theme Picker, Scoped API Keys & MCP Client Config
- `/invite` — Single-use User Invite acceptance flow

## Local Development

1. Install dependencies (Node.js 20.18+ and pnpm):
   ```bash
   pnpm install
   ```

2. Copy environment variables (`.dev.vars` is pre-configured for local dev):
   ```bash
   cp .dev.vars.example .dev.vars
   ```

3. Apply D1 migrations locally:
   ```bash
   pnpm run db:migrate:local
   ```

4. *(Optional)* Seed the example blog schema (`authors`, `posts`, `tags`, `post_tags`):
   ```bash
   pnpm run db:seed:demo
   ```

5. Start the unified Vite + Cloudflare Workers dev server:
   ```bash
   pnpm dev
   ```
   - Studio & API: `http://localhost:5173`
   - Cloudflare Local Explorer: `http://localhost:5173/cdn-cgi/local/explorer`

## Production Deployment (Cloudflare Workers)

### Option 1 — 1-Click Deploy (No CLI)
1. Click the **Deploy to Cloudflare** button at the top of this README and sign in with your Cloudflare & GitHub accounts.
2. Cloudflare automatically provisions the **D1** database (`DB`), **R2** bucket (`STORAGE`), and **Durable Object** (`REALTIME_HUB`), runs remote D1 migrations, and deploys the Worker.
3. Open your new `https://yunus.<account>.workers.dev` URL to create your initial Admin account.

> **Zero-config secrets:** If `JWT_SECRET` is not set as a Worker secret, Yunus automatically generates a 256-bit random secret on first boot and stores it in the private `_cms_secrets` table in D1.

### Option 2 — 1-Command CLI Deploy (Developers)
Run the guided setup & deploy script (handles `wrangler login`, security checks, build, auto-provisioning, and remote D1 migrations):
```bash
pnpm run deploy:setup
```

For subsequent deploys:
```bash
pnpm run deploy
```

Optional production secrets (recommended for enterprise / multi-environment setups):
```bash
pnpm exec wrangler secret put JWT_SECRET
# Optional CORS allowlist for external frontends (comma-separated origins):
pnpm exec wrangler secret put ALLOWED_ORIGINS
```

## Scripts

- `pnpm dev` — Start local Vite + Cloudflare Workers dev server
- `pnpm run typecheck` — Run TypeScript checks (`tsconfig.worker.json` + `tsconfig.app.json`)
- `pnpm run build` — Build Worker + Static Assets bundle into `dist/`
- `pnpm test` — Run Vitest unit & Miniflare integration tests
- `pnpm run security:check` — Run static security invariants + security test suite (`security:static` for static checks only)
- `pnpm run cf-typegen` — Regenerate `worker-configuration.d.ts` from `wrangler.jsonc`
- `pnpm run db:migrate:local` / `pnpm run db:migrate:remote` — Apply D1 migrations
- `pnpm run db:seed:demo` — Seed optional example tables from `examples/demo_schema.sql`
- `pnpm run db:reset:local` — Reset local D1 state and re-apply migrations
- `pnpm run deploy:setup` — Guided first-time Cloudflare provisioning & deploy
- `pnpm run deploy` — Run static security checks, build, migrate remote D1, and deploy to Cloudflare Workers

## Roadmap

- **v1.0 (Current)** — Core CMS, Relational REST API, RBAC + Visual Rule Builder, Realtime (DO), Flows, Native `/api/mcp`, Opt-In Multi-Tenancy, Private/Signed & Large R2 Uploads, Typed SDK, and 1-Click Cloudflare Deploy.
- **v1.1 — Developer Experience & Migrations** — First-class CLI (`yunus pull` / `yunus push` / `yunus types`), schema diffing between staging/prod, and publishable `@yunus/sdk` npm package.
- **v1.2 — Auth & Extensions** — OAuth / OIDC social login providers (GitHub, Google), MFA/TOTP, custom Cloudflare Worker hook extensions, and Cloudflare Images / edge transforms.
- **v2.0 — Scale & Enterprise** — Per-tenant isolated D1 database routing, full-text search (SQLite FTS5) & Vectorize semantic search, and GraphQL / live query subscriptions.
