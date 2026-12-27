# Flatbase Starter

Minimal 4-file starter for deploying [Flatbase](https://flatbase.dev) on Cloudflare Workers, D1, R2, and Durable Objects with zero-conflict npm upgrades.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/flatbase-starter)

## Local Development

```bash
pnpm install
pnpm run db:migrate:local
pnpm dev
```

## Updating Flatbase (Zero Merge Conflicts)

Update via CLI:

```bash
pnpm run update
```

Or merge the automated Dependabot PR bumping `@flatbase/core` — Cloudflare Workers Builds will run `pnpm run build` + `pnpm run deploy` automatically.
