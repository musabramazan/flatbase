<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flatbase-logo-dark.svg" />
    <img src="docs/assets/flatbase-logo.svg" alt="Flatbase" width="44" height="44" />
  </picture>
</p>

# Flatbase

A Cloudflare-native headless CMS, data studio, and backend for D1.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/flatbase)

**[Documentation](https://musabramazan.github.io/flatbase/)** · **[Quickstart](https://musabramazan.github.io/flatbase/docs/getting-started/quickstart)** · **[MCP Server](https://musabramazan.github.io/flatbase/docs/ai-and-mcp/mcp-server)**

Flatbase runs directly on top of Cloudflare Workers, D1, R2, and Durable Objects. Your SQLite tables stay plain SQLite — Flatbase introspects the live schema at runtime and gives you a clean Studio, a relational REST API, role-based access control, realtime subscriptions, and a built-in MCP server out of the box.

![Flatbase Studio — Overview, Table/Cards/Kanban layouts, and Item Editor](docs/assets/studio-content.gif)

## Why Flatbase

- **Your database stays yours.** Create tables in Studio, write raw SQL, or run Wrangler migrations. Flatbase reads `sqlite_master` and `PRAGMA` metadata directly — no proprietary storage format or ORM lock-in.
- **One deploy, zero infrastructure.** Everything ships as a single Cloudflare Worker with static assets. No containers, no sidecars, and no separate database proxy.
- **Built for both humans and coding agents.** Use the Studio to manage content and schemas visually, or point Claude, Cursor, Windsurf, or Antigravity at `/api/mcp` to scaffold collections, configure rules, and pull a typed SDK.

## What's Included

| Area | Highlights |
| --- | --- |
| **Schema & Studio** | Live DDL editor, visual ERD, SQL console, table/cards/kanban/calendar layouts, Markdown editor, revisions, and 5 themes |
| **API & Codegen** | Relational REST API (`?fields=*,author_id.name`), JSON filter AST, aggregations, OpenAPI 3.1, and a zero-dependency TypeScript SDK |
| **Access & Tenants** | Roles, policies, visual rule builder, scoped API keys (`read`, `write`, `*`), invites, and opt-in multi-tenancy |
| **Storage & Realtime** | R2 media library with signed URLs and large uploads, plus per-collection WebSockets via Durable Objects |
| **Automations & Ops** | Event/cron/manual Flows, HMAC-signed webhooks, activity audit log, and an Instance Migrator (`/settings/migrate`) |
| **Native MCP (`/api/mcp`)** | 23 scope-enforced JSON-RPC tools for querying data, running aggregations, generating SDKs, scaffolding schemas, and migrating instances |

### Schema Studio, Visual ERD & SQL Console

Inspect live D1 tables, visualize foreign keys in the interactive ERD, and run SQL queries with a read-only guard.

![Schema Studio, Visual ERD, and SQL Console](docs/assets/schema-erd-sql.gif)

### MCP Connect, API Sandbox, RBAC & Instance Migrator

Mint scoped MCP keys in one click, test relational REST queries live, manage access rules, and migrate schema or data between instances.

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
```

For API reference, RBAC rules, multi-tenancy, and deployment guides, see the **[documentation](https://musabramazan.github.io/flatbase/)**.
