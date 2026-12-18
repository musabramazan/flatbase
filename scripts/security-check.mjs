import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const staticOnly = process.argv.includes("--static-only");

function walkFiles(dir, extensions) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

const failures = [];

function check(label, ok, detail) {
  if (!ok) {
    failures.push(`[FAIL] ${label}: ${detail}`);
  } else {
    console.log(`[PASS] ${label}`);
  }
}

// 1. Scan Studio frontend for dangerous DOM / eval sinks
const studioFiles = walkFiles(path.join(ROOT, "src/studio"), [".vue", ".ts", ".js"]);
const dangerousFrontendMatches = [];
for (const file of studioFiles) {
  const content = fs.readFileSync(file, "utf8");
  const lines = content.split("\n");
  lines.forEach((line, idx) => {
    if (/\b(v-html|eval\(|new Function\()\b|\.(innerHTML|outerHTML)\s*=/.test(line)) {
      dangerousFrontendMatches.push(`${path.relative(ROOT, file)}:${idx + 1}`);
    }
  });
}
check(
  "No unsafe HTML/eval sinks in src/studio",
  dangerousFrontendMatches.length === 0,
  `Found at ${dangerousFrontendMatches.join(", ")}`
);

// 2. Ensure index.html has no inline script blocks (strict CSP compatibility)
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const inlineScriptMatches = [...indexHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
check(
  "No inline <script> tags in index.html",
  inlineScriptMatches.length === 0,
  "Found inline <script> tag violating script-src 'self'"
);

// 3. Verify public/_headers security headers and CSP
const headersPath = path.join(ROOT, "public/_headers");
const headersContent = fs.existsSync(headersPath) ? fs.readFileSync(headersPath, "utf8") : "";
check(
  "public/_headers defines CSP, X-Frame-Options, nosniff, and HSTS",
  headersContent.includes("Content-Security-Policy:") &&
    headersContent.includes("X-Frame-Options: DENY") &&
    headersContent.includes("X-Content-Type-Options: nosniff") &&
    headersContent.includes("Strict-Transport-Security:"),
  "Missing required security headers in public/_headers"
);

// 4. Verify CORS configuration never mixes wildcard * with Access-Control-Allow-Credentials
const workerIndex = fs.readFileSync(path.join(ROOT, "src/worker/index.ts"), "utf8");
check(
  "CORS handler separates wildcard * from Access-Control-Allow-Credentials",
  workerIndex.includes("if (isWildcard)") && !workerIndex.includes("isWildcard && entries.length === 1"),
  "Found unsafe wildcard CORS credential branch in src/worker/index.ts"
);

// 5. Verify webhooks enforce manual redirects & URL re-validation
const webhooksLib = fs.readFileSync(path.join(ROOT, "src/worker/lib/webhooks.ts"), "utf8");
check(
  "Webhook delivery disables redirect following and re-validates URL",
  webhooksLib.includes('redirect: "manual"') && webhooksLib.includes("assertValidWebhookUrl(hook.url)"),
  "Missing redirect: manual or delivery-time URL assertion in src/worker/lib/webhooks.ts"
);

// 6. Verify formatLinkHref uses protocol allowlist
const displayLib = fs.readFileSync(path.join(ROOT, "src/studio/lib/display.ts"), "utf8");
check(
  "formatLinkHref enforces safe protocol allowlist",
  displayLib.includes("SAFE_LINK_PROTOCOLS"),
  "Missing SAFE_LINK_PROTOCOLS in src/studio/lib/display.ts"
);

// 7. Verify public role escalation guard
const accessRoutes = fs.readFileSync(path.join(ROOT, "src/worker/routes/access.ts"), "utf8");
check(
  "Public role and public_policy admin escalation blocked",
  accessRoutes.includes('id === "public" && parsed.data.admin_access === true') &&
    accessRoutes.includes('id === "public_policy" && parsed.data.admin_access === true'),
  "Missing public role escalation guard in src/worker/routes/access.ts"
);

if (failures.length > 0) {
  console.error("\nSecurity static checks failed:");
  for (const f of failures) console.error(f);
  process.exit(1);
}

if (!staticOnly) {
  console.log("\nRunning security integration & regression suite (tests/security.test.ts)...");
  const res = spawnSync("pnpm", ["exec", "vitest", "run", "tests/security.test.ts"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

console.log("\nSecurity check passed.");
