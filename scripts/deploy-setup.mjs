#!/usr/bin/env node
/**
 * Flatbase Guided Cloudflare Deployment Script (Option 2: 1-Command CLI Deploy)
 *
 * Automates:
 *   1. Cloudflare login check (`wrangler whoami` -> `wrangler login`)
 *   2. Security static checks & Vite production build
 *   3. Cloudflare auto-provisioning + Worker deploy (`wrangler deploy`)
 *   4. Remote D1 migrations (`wrangler d1 migrations apply DB --remote`)
 *   5. Optional `JWT_SECRET` override (auto-bootstrapped in D1 if skipped)
 */
import { spawnSync } from "node:child_process";

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options,
  });
  return res.status ?? 1;
}

console.log("\n=== Flatbase — Cloudflare Workers Guided Deploy ===\n");

// 1. Verify Wrangler authentication
console.log("[1/4] Checking Cloudflare authentication...");
const whoami = spawnSync("pnpm", ["exec", "wrangler", "whoami"], {
  stdio: "pipe",
  encoding: "utf8",
  shell: process.platform === "win32",
});
if (whoami.status !== 0) {
  console.log("Not signed in to Cloudflare yet — launching browser login...");
  const loginStatus = run("pnpm", ["exec", "wrangler", "login"]);
  if (loginStatus !== 0) {
    console.error("Cloudflare login cancelled or failed.");
    process.exit(loginStatus);
  }
} else {
  console.log("Authenticated with Cloudflare.");
}

// 2. Run static security checks & build
console.log("\n[2/4] Running security static checks & building Worker + Studio...");
if (run("pnpm", ["run", "security:static"]) !== 0) process.exit(1);
if (run("pnpm", ["run", "build"]) !== 0) process.exit(1);

// 3. Deploy Worker (auto-provisions D1, R2, and Durable Objects if not yet bound)
console.log("\n[3/4] Deploying Worker & auto-provisioning Cloudflare bindings...");
if (run("pnpm", ["exec", "wrangler", "deploy"]) !== 0) {
  console.error(
    "\nDeploy failed. If R2 is not yet enabled on your Cloudflare account, enable R2 once in the Cloudflare Dashboard -> R2 Object Storage, then re-run `pnpm run deploy:setup`."
  );
  process.exit(1);
}

// 4. Apply remote D1 migrations using binding name DB
console.log("\n[4/4] Applying D1 migrations to remote database...");
if (run("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "DB", "--remote"]) !== 0) {
  console.error("\nRemote D1 migration failed. You can retry with: pnpm run db:migrate:remote");
  process.exit(1);
}

console.log(
  "\nDone! Open your live *.workers.dev URL above to complete the one-time Admin Setup.\n" +
    "Note: JWT_SECRET is auto-bootstrapped securely in D1 on first boot, or you can set an explicit override anytime with:\n" +
    "  pnpm exec wrangler secret put JWT_SECRET\n"
);
