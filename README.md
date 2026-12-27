<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flatbase-logo-dark.svg" />
    <img src="docs/assets/flatbase-logo.svg" alt="Flatbase" width="44" height="44" />
  </picture>
</p>

# Flatbase

A Cloudflare-native headless CMS, data studio, and multi-tenant backend for D1.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/flatbase-starter)

**[Documentation](https://flatbase.dev/)** · **[Quickstart](https://flatbase.dev/docs/getting-started/quickstart)** · **[MCP Server](https://flatbase.dev/docs/ai-and-mcp/mcp-server)** · **[Releases](https://github.com/musabramazan/flatbase/releases)**

Flatbase runs directly on top of Cloudflare Workers, D1, R2, and Durable Objects. Your SQLite tables stay plain SQLite — Flatbase introspects the live schema at runtime and gives you a Studio, a relational REST API, row-level RBAC, multi-tenancy, realtime subscriptions, and a built-in MCP server in a single Worker deploy.

![Flatbase Studio — Overview, Table/Cards/Kanban layouts, and Item Editor](docs/assets/studio-content.gif)

## Why Flatbase

- **Your database stays yours.** Create tables in Studio, write raw SQL, or run Wrangler migrations (`POST /api/schema/sync` reconciles raw SQL tables into Studio metadata). Flatbase reads `sqlite_master` and `PRAGMA` metadata directly — no proprietary storage format or ORM lock-in.
- **One deploy, zero infrastructure.** Everything ships as a single Cloudflare Worker with static assets (~24 ms startup). No containers, no external Postgres cluster, no 7-day auto-pause, and $0 R2 egress.
- **Built for both humans and coding agents.** Use Studio to manage content and schemas visually, or point Claude, Cursor, Windsurf, or Antigravity at `/api/mcp` to scaffold collections, configure RBAC rules, and pull a typed SDK.

## What's Included

| Area | Highlights |
| --- | --- |
| **Schema & Studio** | Live DDL editor (API-layer enum validation without table rebuilds), visual ERD, SQL console, table/cards/kanban/calendar layouts, Markdown editor, revisions, and collapsible icon rail |
| **API & Atomic Batching** | Relational REST API (`?fields=*,author_id.name`), JSON filter AST, SQL aggregations, `ETag`/`If-Match` optimistic concurrency, `/api/query/batch`, and atomic `/api/batch` with `increment` and rollback-safe `where` guards |
| **Codegen & GitOps** | Auto-generated OpenAPI 3.1, zero-dependency TypeScript SDK (`/api/schema/sdk.ts`) with Cloudflare Service Binding (`binding`) support, portable JSON schema snapshots, and `schema:pull` / `schema:push` / `schema:sync` CLI |
| **Auth, RBAC & Multi-Tenancy** | JWT + HttpOnly refresh rotation with BFF grace window, self-service password reset / change-password / email verification, visual RBAC rule builder, scoped & publishable (`X-Flatbase-Key`) API keys, opt-in `$CURRENT_TENANT` isolation, and atomic `POST /api/tenants/provision` |
| **Storage & Realtime** | R2 media library with public/private visibility, signed URLs, 5 GB multipart uploads, HTTP Byte-Range (`206`) streaming, zero-buffer streaming ZIP archives (`/api/files/archive`), plus field-filtered Durable Objects WebSockets |
| **Visual Editing** | Optional `@flatbase/visual-editing` (~3 KB Shadow DOM overlay + host bridge), standalone Client Editor Mode (`/edit/:siteId`), read-only preview tokens over `postMessage`, Page Switcher, Quick Drawers, RTL/Locale switcher, and 1-click Publish |
| **Automations & Ops** | Event/cron/manual Flows with `backup_d1` scheduled R2 snapshots + retention pruning, encrypted secrets, HMAC-SHA256 webhooks, D1 → R2 backups, activity audit log, and Instance Migrator (`/settings/migrate`) |
| **Native MCP (`/api/mcp`)** | 27 scope-enforced JSON-RPC tools + `cmsify_site` MCP prompt (`prompts/list`, `prompts/get`) for querying data, scaffolding schemas, wiring visual editing, managing RBAC/tenants/flows, and migrating instances |

### Schema Studio, Visual ERD & SQL Console

Inspect live D1 tables, evolve enum choices without table rebuilds, visualize foreign keys in the interactive ERD, and run SQL queries with a read-only guard.

![Schema Studio, Visual ERD, and SQL Console](docs/assets/schema-erd-sql.gif)

### MCP Connect, API Sandbox, RBAC & Instance Migrator

Mint scoped MCP keys in one click, test relational REST queries live, manage row- and field-level access rules, and migrate schema or data between instances.

![MCP Connect, API Sandbox, Access Control, and Instance Migrator](docs/assets/mcp-sandbox-ops.gif)

## Quick Start

### Deploy to Cloudflare (fastest)

Click **Deploy to Cloudflare** above. Cloudflare will provision D1, R2, and Durable Objects, run migrations, and deploy the Worker. Visit your new `*.workers.dev` URL to create the initial admin account.

> If `JWT_SECRET` isn't configured as a Worker secret, Flatbase generates a 256-bit secret on first boot and stores it in `_cms_secrets`.

### Run Locally

Requires Node.js 20.18+ and pnpm.

```bash
pnpm install
cp .dev.vars.example .dev.vars
pnpm run db:migrate:local
pnpm dev
```

Open `http://localhost:5173` to create your admin account. If you want sample tables (`authors`, `posts`, `tags`, `posts_tags`) to explore, run:

```bash
pnpm run db:seed:demo
```

### Deploy from the CLI

For a guided first-time Cloudflare setup (login, resource provisioning, migrations, and deploy):

```bash
pnpm run deploy:setup
```

Subsequent deploys:

```bash
pnpm run deploy
```

## Connecting an AI Agent (MCP)

Mint a scoped API key in **Settings → API Keys** (or use the 1-click **Connect MCP** button on the overview page), then add Flatbase to your MCP client:

```json
{
  "mcpServers": {
    "flatbase": {
      "url": "https://your-instance.workers.dev/api/mcp",
      "headers": {
        "Authorization": "Bearer flt_k_your_scoped_key"
      }
    }
  }
}
```

Read-only keys can inspect schemas, query/aggregate items, and fetch the generated TypeScript SDK. Admin `*` keys unlock schema creation, RBAC/tenant/flow setup, and guarded instance migrations.

## Tech Stack

- **Backend:** Cloudflare Workers, Hono, D1 (SQLite), R2, Durable Objects, Zod
- **Studio:** Vue 3, Vite, Tailwind CSS, Reka UI, Lucide
- **Docs:** Nuxt 4, Nuxt UI, Nuxt Content (in [`site/`](./site))

## Development Commands

```bash
pnpm dev                 # Start Workers + Studio locally on :5173
pnpm run typecheck       # Check Worker and Studio TypeScript
pnpm test                # Run Vitest + Miniflare test suite
pnpm run security:check  # Run static security checks + security tests
pnpm run build           # Production build into dist/
pnpm run schema:pull     # Pull portable JSON schema snapshot from a live instance
pnpm run schema:push     # Diff & apply a schema snapshot to a live instance
pnpm run schema:sync     # Reconcile raw D1 SQL tables into Studio metadata
```

For API reference, RBAC rules, multi-tenancy, and deployment guides, see the **[documentation](https://flatbase.dev/)**.
