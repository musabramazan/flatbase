# @flatbase/core

Cloudflare-native headless CMS, relational Data Studio, multi-tenant BaaS, and 27-tool MCP server running as a single Cloudflare Worker on D1, R2, and Durable Objects.

## Quick Start

Use the 4-file starter (`flatbase-starter`) or install into any Cloudflare Worker project:

```bash
pnpm add @flatbase/core
```

Export Flatbase from your Worker entrypoint (`src/index.ts`):

```ts
export { default, RealtimeHub } from "@flatbase/core";
```

Sync prebuilt Studio assets and D1 migrations into `.flatbase/`:

```bash
npx flatbase prepare
```

Point `wrangler.jsonc` at `.flatbase/client` and `.flatbase/migrations`, then deploy:

```bash
wrangler d1 migrations apply DB --remote
wrangler deploy
```

## Upgrading

```bash
pnpm up @flatbase/core && npx flatbase prepare && wrangler d1 migrations apply DB --remote && wrangler deploy
```

Full docs: https://flatbase.dev
