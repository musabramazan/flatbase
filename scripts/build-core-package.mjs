#!/usr/bin/env node
/**
 * Builds the publishable @flatbase/core npm package from the root `vite build` output
 * and `migrations/*.sql`.
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const coreDir = path.join(root, "packages", "core");

const srcWorker = path.join(root, "dist", "flatbase", "index.js");
const srcClient = path.join(root, "dist", "client");
const srcMigrations = path.join(root, "migrations");

if (!fs.existsSync(srcWorker) || !fs.existsSync(srcClient)) {
  console.error("Run `pnpm run build` before `pnpm run build:core`.");
  process.exit(1);
}

// 1. Copy compiled Worker bundle
const outWorkerDir = path.join(coreDir, "dist", "worker");
fs.rmSync(outWorkerDir, { recursive: true, force: true });
fs.mkdirSync(outWorkerDir, { recursive: true });
fs.copyFileSync(srcWorker, path.join(outWorkerDir, "index.js"));

// 2. Emit minimal TypeScript declarations for consumers
fs.writeFileSync(
  path.join(outWorkerDir, "index.d.ts"),
  `export declare class RealtimeHub {
  constructor(ctx: unknown, env: unknown);
  fetch(request: Request): Promise<Response>;
}

export declare const app: {
  fetch: (request: Request, env?: unknown, ctx?: unknown) => Promise<Response> | Response;
};

declare const worker: {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
  scheduled: (controller: { cron: string; scheduledTime: number }, env: unknown, ctx: { waitUntil: (p: Promise<unknown>) => void }) => Promise<void>;
};

export default worker;
`,
  "utf8"
);

// 3. Copy prebuilt Studio client assets (including public/_headers & /sdk/visual-editing@1.js)
const outClientDir = path.join(coreDir, "dist", "client");
fs.rmSync(outClientDir, { recursive: true, force: true });
fs.cpSync(srcClient, outClientDir, { recursive: true });

// 4. Copy SQL migrations
const outMigrationsDir = path.join(coreDir, "migrations");
fs.rmSync(outMigrationsDir, { recursive: true, force: true });
fs.mkdirSync(outMigrationsDir, { recursive: true });
for (const file of fs.readdirSync(srcMigrations).filter((f) => f.endsWith(".sql")).sort()) {
  fs.copyFileSync(path.join(srcMigrations, file), path.join(outMigrationsDir, file));
}

// 5. Keep packages/core/package.json version synced with root package.json
const corePkgPath = path.join(coreDir, "package.json");
const corePkg = JSON.parse(fs.readFileSync(corePkgPath, "utf8"));
if (corePkg.version !== rootPkg.version) {
  corePkg.version = rootPkg.version;
  fs.writeFileSync(corePkgPath, `${JSON.stringify(corePkg, null, 2)}\n`, "utf8");
}

// Ensure bin script is executable
fs.chmodSync(path.join(coreDir, "bin", "flatbase.mjs"), 0o755);

const workerKB = Math.round(fs.statSync(path.join(outWorkerDir, "index.js")).size / 1024);
const migCount = fs.readdirSync(outMigrationsDir).length;
console.log(
  `Built @flatbase/core v${corePkg.version} (worker: ${workerKB} KB, migrations: ${migCount})`
);
