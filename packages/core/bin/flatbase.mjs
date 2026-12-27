#!/usr/bin/env node
/**
 * Flatbase CLI (@flatbase/core)
 *
 * Commands:
 *   flatbase prepare   Sync prebuilt Studio assets & SQL migrations into .flatbase/
 *   flatbase version   Print installed @flatbase/core version
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));

const cmd = process.argv[2] || "prepare";

function copyDir(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

if (cmd === "version" || cmd === "--version" || cmd === "-v") {
  console.log(`@flatbase/core v${pkgJson.version}`);
  process.exit(0);
}

if (cmd === "prepare") {
  const cwd = process.cwd();
  const outRoot = path.join(cwd, ".flatbase");
  const srcClient = path.join(pkgRoot, "dist", "client");
  const srcMigrations = path.join(pkgRoot, "migrations");

  if (!fs.existsSync(srcClient) || !fs.existsSync(srcMigrations)) {
    console.error("Error: @flatbase/core assets or migrations missing in package.");
    process.exit(1);
  }

  copyDir(srcClient, path.join(outRoot, "client"));
  copyDir(srcMigrations, path.join(outRoot, "migrations"));

  const migrationCount = fs
    .readdirSync(path.join(outRoot, "migrations"))
    .filter((f) => f.endsWith(".sql")).length;

  console.log(
    `Flatbase v${pkgJson.version} prepared → .flatbase/client + .flatbase/migrations (${migrationCount} migrations)`
  );
  process.exit(0);
}

console.error(`Unknown command "${cmd}". Usage: flatbase <prepare|version>`);
process.exit(1);
