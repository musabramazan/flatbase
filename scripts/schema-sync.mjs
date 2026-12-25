#!/usr/bin/env node
/**
 * Flatbase Schema Sync CLI
 *
 * Usage:
 *   FLATBASE_URL=https://your-worker.workers.dev FLATBASE_API_KEY=flt_k_... node scripts/schema-sync.mjs pull [file]
 *   FLATBASE_URL=https://your-worker.workers.dev FLATBASE_API_KEY=flt_k_... node scripts/schema-sync.mjs push [file] [--allow-destructive]
 *   FLATBASE_URL=https://your-worker.workers.dev FLATBASE_API_KEY=flt_k_... node scripts/schema-sync.mjs diff [file]
 *   FLATBASE_URL=https://your-worker.workers.dev FLATBASE_API_KEY=flt_k_... node scripts/schema-sync.mjs sync
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const command = args[0];
const fileArg = args.find((a, idx) => idx > 0 && !a.startsWith("--")) ?? "flatbase.schema.json";
const allowDestructive = args.includes("--allow-destructive");

const baseUrl = (process.env.FLATBASE_URL || process.env.YUNUS_URL || "").replace(/\/+$/, "");
const apiKey = process.env.FLATBASE_API_KEY || process.env.YUNUS_API_KEY || "";

function usage() {
  console.error(
    [
      "Usage:",
      "  FLATBASE_URL=<url> FLATBASE_API_KEY=<key> node scripts/schema-sync.mjs pull [flatbase.schema.json]",
      "  FLATBASE_URL=<url> FLATBASE_API_KEY=<key> node scripts/schema-sync.mjs diff [flatbase.schema.json]",
      "  FLATBASE_URL=<url> FLATBASE_API_KEY=<key> node scripts/schema-sync.mjs push [flatbase.schema.json] [--allow-destructive]",
      "  FLATBASE_URL=<url> FLATBASE_API_KEY=<key> node scripts/schema-sync.mjs sync",
    ].join("\n")
  );
  process.exit(1);
}

if (!command || !["pull", "push", "diff", "sync"].includes(command)) {
  usage();
}

if (!baseUrl || !apiKey) {
  console.error("Error: FLATBASE_URL and FLATBASE_API_KEY environment variables are required.");
  process.exit(1);
}

async function apiRequest(endpoint, options = {}) {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json?.error?.message || text || `HTTP ${res.status}`;
    throw new Error(`${res.status} ${msg}`);
  }
  return json;
}

const resolvedFile = path.resolve(process.cwd(), fileArg);

async function main() {
  if (command === "pull") {
    const res = await apiRequest("/api/schema/snapshot", { method: "GET" });
    fs.writeFileSync(resolvedFile, `${JSON.stringify(res.data, null, 2)}\n`, "utf8");
    const count = Array.isArray(res.data?.collections) ? res.data.collections.length : 0;
    console.log(`Pulled schema snapshot (${count} collections) → ${resolvedFile}`);
    return;
  }

  if (command === "sync") {
    const res = await apiRequest("/api/schema/sync", { method: "POST", body: "{}" });
    console.log(
      `Synced D1 metadata: +${res.data.syncedCollections} collections, +${res.data.syncedFields} fields (${res.data.totalCollections} total).`
    );
    return;
  }

  if (!fs.existsSync(resolvedFile)) {
    throw new Error(`Snapshot file not found: ${resolvedFile}`);
  }
  const snapshot = JSON.parse(fs.readFileSync(resolvedFile, "utf8"));

  if (command === "diff") {
    const res = await apiRequest("/api/schema/diff", {
      method: "POST",
      body: JSON.stringify(snapshot),
    });
    console.log(JSON.stringify(res.data, null, 2));
    return;
  }

  if (command === "push") {
    const res = await apiRequest("/api/schema/apply", {
      method: "POST",
      body: JSON.stringify({ snapshot, allowDestructive }),
    });
    console.log(`Applied schema snapshot from ${resolvedFile}:`);
    console.log(JSON.stringify(res.data, null, 2));
  }
}

main().catch((err) => {
  console.error(`schema-sync failed: ${err.message}`);
  process.exit(1);
});
