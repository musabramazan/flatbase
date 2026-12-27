<script setup lang="ts">
const SITE_URL = "https://flatbase.dev";

useSeoMeta({
  title: "Cloudflare-Native Headless CMS, Data Studio & Multi-Tenant BaaS",
  ogTitle: "Flatbase — Headless CMS, Data Studio & BaaS on Cloudflare D1",
  description:
    "Flatbase deploys as a single Cloudflare Worker on top of D1, R2, and Durable Objects. Keep plain SQLite tables and get a visual Studio, relational REST API, scoped RBAC, filtered realtime channels, and a 25-tool MCP server.",
  ogDescription:
    "Single-Worker Cloudflare D1 headless CMS, Data Studio, multi-tenant BaaS, R2 media streaming, Durable Objects realtime, and a 25-tool RBAC MCP server.",
});

const faqs = [
  {
    q: "What makes Flatbase different from Directus, PocketBase, and Supabase?",
    a: "Flatbase combines Directus-style runtime SQL introspection and a multi-view Data Studio with PocketBase's single-unit simplicity, running 100% serverlessly on Cloudflare Workers, D1, R2, and Durable Objects under the MIT license—with ~24 ms cold starts, zero external Postgres hosting, no 7-day free-tier auto-pause, and no $5M BSL commercial cap.",
  },
  {
    q: "Does Flatbase lock my Cloudflare D1 schema into an ORM or proprietary format?",
    a: "No. Flatbase introspects standard SQLite sqlite_master and PRAGMA metadata at runtime. Your application tables remain plain SQLite managed via Wrangler migrations, raw SQL, or Schema Studio; internal platform state stays isolated in _cms_* tables.",
  },
  {
    q: "How do AI coding agents like Cursor, Claude Code, and Antigravity connect to Flatbase?",
    a: "Flatbase ships a native Streamable HTTP JSON-RPC 2.0 MCP server at /api/mcp exposing 25 RBAC-enforced tools. Mint a read-only, write, or admin (*) scoped API key in one click to let agents inspect schemas, scaffold collections, configure permissions, and download the generated zero-dependency TypeScript SDK.",
  },
  {
    q: "Can Flatbase handle large video/media uploads and multi-tenant SaaS workloads?",
    a: "Yes. Flatbase supports private R2 storage with tamper-proof signed URLs, R2 multipart uploads up to 5 GB, HTTP Byte-Range (206) streaming, and zero-buffer PKZIP downloads. Multi-tenancy is opt-in: add rows to _cms_tenants to activate automatic $CURRENT_TENANT isolation, X-Flatbase-Tenant scoping, usage metrics, and instant 403 suspension.",
  },
  {
    q: "How much does it cost to run Flatbase on Cloudflare?",
    a: "Flatbase is 100% open-source under the MIT license. It runs on Cloudflare's free tier for prototyping and hobby projects, or Cloudflare's $5/month Workers Paid plan for production workloads with zero R2 egress fees.",
  },
];

useHead({
  script: [
    {
      type: "application/ld+json",
      innerHTML: JSON.stringify({
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "Flatbase",
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Cloudflare Workers",
        softwareVersion: "1.5.0",
        license: "https://opensource.org/licenses/MIT",
        url: SITE_URL,
        codeRepository: "https://github.com/musabramazan/flatbase",
        description:
          "Open-source Cloudflare-native headless CMS, relational Data Studio, multi-tenant BaaS, and 25-tool MCP server on Workers, D1 (SQLite), R2, and Durable Objects.",
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
        },
      }),
    },
    {
      type: "application/ld+json",
      innerHTML: JSON.stringify({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faqs.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.a,
          },
        })),
      }),
    },
  ],
});

const DEPLOY_URL =
  "https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/flatbase-starter";
const REPO_URL = "https://github.com/musabramazan/flatbase";

const copiedCmd = ref(false);
async function copyDeployCmd() {
  try {
    await navigator.clipboard.writeText("pnpm run deploy:setup");
    copiedCmd.value = true;
    setTimeout(() => {
      copiedCmd.value = false;
    }, 2000);
  } catch {
    // Clipboard unavailable
  }
}

const telemetryStats = [
  { label: "External databases", value: "0" },
  { label: "MCP JSON-RPC tools", value: "25" },
  { label: "R2 multipart cap", value: "5 GB" },
  { label: "Worker runtime", value: "EDGE" },
];

const featureCards = [
  {
    title: "Runtime D1 schema introspection",
    description:
      "Reads sqlite_master and batched PRAGMA metadata at runtime. Keep plain SQL migrations alongside optional _cms_* presentation overlays, live DDL editing, and a visual ERD.",
    icon: "i-lucide-database",
    to: "/docs/data-and-studio/schema-and-ddl",
  },
  {
    title: "Relational REST, batching & OCC",
    description:
      "Nested M2O, O2M, and M2M hydration (?fields=*,author_id.name), deep filter AST, SQL groupBy aggregations, /api/batch writes and queries, ETag optimistic locking, OpenAPI 3.1, and a zero-dependency TypeScript SDK.",
    icon: "i-lucide-braces",
    to: "/docs/data-and-studio/rest-api",
  },
  {
    title: "Visual RBAC & opt-in multi-tenancy",
    description:
      "Define roles, policies, field allowlists, and row-level predicates visually or in JSON. Issue scoped or publishable API keys, manage sessions and password resets, and enable $CURRENT_TENANT isolation only when you add rows to _cms_tenants.",
    icon: "i-lucide-shield-check",
    to: "/docs/auth-and-security/rbac-and-rules",
  },
  {
    title: "Filtered Durable Objects realtime",
    description:
      "Per-collection and per-tenant WebSocket Hibernation hubs with 30-second signed tickets, server-side field filtering (up to 5 RBAC-checked keys), live Studio sync, and client.subscribe() in the SDK.",
    icon: "i-lucide-radio",
    to: "/docs/platform/realtime",
  },
  {
    title: "R2 media & streaming archives",
    description:
      "Public and private R2 storage with tamper-proof signed URLs, 5 GB multipart uploads, HTTP Byte-Range (206) streaming, and zero-buffer PKZIP downloads via /api/files/archive.",
    icon: "i-lucide-hard-drive",
    to: "/docs/platform/files-and-r2",
  },
  {
    title: "25-tool MCP server (/api/mcp)",
    description:
      "Streamable HTTP JSON-RPC 2.0 endpoint exposing 25 RBAC-enforced tools for schema scaffolding, queries, aggregations, SDK generation, batch permissions, and guarded instance migrations.",
    icon: "i-lucide-sparkles",
    to: "/docs/ai-and-mcp/mcp-server",
  },
];

const securityFeatures = [
  {
    title: "Visual rule builder & SQL compilation",
    description:
      "Author row-level predicates from preset templates (Published only, Own records, Same tenant) with plain-English summaries compiled into parameterized SQLite queries before execution.",
    icon: "i-lucide-sliders-horizontal",
  },
  {
    title: "Anti-spoofing tenant write guards",
    description:
      "Tenant-scoped mutations enforce $CURRENT_TENANT and validate X-Flatbase-Tenant before SQL runs. Suspended tenants are rejected immediately with 403 TENANT_SUSPENDED.",
    icon: "i-lucide-lock",
  },
  {
    title: "Session lifecycle, resets & rate limits",
    description:
      "Sliding-window rate limiting on login, invite, and password reset routes, HttpOnly refresh rotation with BFF grace window, active session revocation, and auto-bootstrapped 256-bit JWT secrets.",
    icon: "i-lucide-gauge",
  },
];
</script>

<template>
  <div class="relative">
    <UPageHero
      title="A headless CMS and data studio directly on Cloudflare D1."
      description="Flatbase deploys as a single Cloudflare Worker on top of D1, R2, and Durable Objects. Keep plain SQLite tables and get a visual Studio, relational REST API, scoped RBAC, filtered realtime channels, and a 25-tool MCP server."
      :links="[
        {
          label: 'Deploy to Cloudflare',
          to: DEPLOY_URL,
          target: '_blank',
          icon: 'i-lucide-rocket',
          size: 'lg',
          color: 'primary',
        },
        {
          label: 'Read documentation',
          to: '/docs',
          trailingIcon: 'i-lucide-arrow-right',
          size: 'lg',
          color: 'neutral',
          variant: 'soft',
        },
      ]"
    >
      <template #headline>
        <div
          class="inline-flex items-center gap-2 rounded-full bg-elevated px-3.5 py-1.5 font-mono text-xs text-muted"
        >
          <span class="size-1.5 rounded-full bg-primary" />
          <span>v1.5.0 · Cloudflare Workers · D1 · R2 · Durable Objects</span>
        </div>
      </template>

      <template #footer>
        <div class="mt-6 flex flex-col items-center gap-8">
          <!-- Copyable CLI Pill -->
          <button
            type="button"
            aria-label="Copy setup command"
            class="inline-flex items-center gap-3 rounded-[10px] bg-elevated px-4 py-2.5 font-mono text-xs text-muted transition-colors duration-100 hover:bg-accented hover:text-highlighted cursor-pointer"
            @click="copyDeployCmd"
          >
            <span class="text-primary">$</span>
            <span>pnpm run deploy:setup</span>
            <UIcon
              :name="copiedCmd ? 'i-lucide-check' : 'i-lucide-copy'"
              class="size-3.5"
              :class="copiedCmd ? 'text-primary' : 'text-dimmed'"
            />
          </button>

          <!-- Dot-Matrix Telemetry Strip -->
          <div class="grid w-full max-w-4xl grid-cols-2 gap-3 sm:grid-cols-4">
            <div
              v-for="stat in telemetryStats"
              :key="stat.label"
              class="rounded-[12px] bg-elevated p-4 text-left"
            >
              <p class="font-mono text-[11px] uppercase tracking-wider text-dimmed">
                {{ stat.label }}
              </p>
              <p class="font-display mt-2 text-[28px] font-bold leading-none text-highlighted">
                {{ stat.value }}
              </p>
            </div>
          </div>

          <!-- Interactive Studio / API / RBAC / Realtime / MCP Showcase -->
          <div class="w-full max-w-4xl">
            <HeroStudioPreview />
          </div>
        </div>
      </template>
    </UPageHero>

    <!-- Core Capabilities Grid -->
    <UPageSection
      id="features"
      headline="CLOUDFLARE PRIMITIVES"
      title="Built directly on Workers, D1, R2, and Durable Objects"
      description="No external Postgres cluster, no sidecar containers, and no ORM layer to maintain. Everything runs inside a single Worker deployment."
    >
      <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        <NuxtLink
          v-for="card in featureCards"
          :key="card.title"
          :to="card.to"
          class="group flex flex-col rounded-[16px] bg-elevated p-6 transition-colors duration-100 hover:bg-accented"
        >
          <div
            class="flex size-10 items-center justify-center rounded-[10px] bg-muted text-primary"
          >
            <UIcon :name="card.icon" class="size-5" />
          </div>
          <h3 class="mt-4 text-[15px] font-semibold tracking-tight text-highlighted">
            {{ card.title }}
          </h3>
          <p class="mt-2 text-sm leading-relaxed text-muted">
            {{ card.description }}
          </p>
          <span
            class="mt-auto inline-flex items-center gap-1 pt-4 font-mono text-xs text-dimmed transition-colors group-hover:text-highlighted"
          >
            <span>Read docs</span>
            <UIcon name="i-lucide-arrow-right" class="size-3.5" />
          </span>
        </NuxtLink>
      </div>
    </UPageSection>

    <!-- Interactive SQL -> Edge API Workbench -->
    <UPageSection
      headline="ZERO LOCK-IN"
      title="Alter a SQLite table. Query the edge API."
      description="Flatbase introspects D1 tables, foreign keys, and defaults at runtime — exposing relational REST, /api/batch, OpenAPI 3.1, and a zero-dependency typed SDK with no build step."
    >
      <SqlToApiDemo />
    </UPageSection>

    <!-- Security & Multi-Tenancy Alternating Section -->
    <UPageSection
      headline="ACCESS & ISOLATION"
      title="Single-tenant by default. Multi-tenant when you add rows."
      description="When _cms_tenants is empty, Flatbase runs with zero tenant overhead. Add tenant records to enforce $CURRENT_TENANT scoping, X-Flatbase-Tenant resolution, usage metrics, and instant 403 suspension at the edge."
      orientation="horizontal"
      :features="securityFeatures"
    >
      <div class="overflow-hidden rounded-[16px] bg-elevated">
        <div class="flex items-center justify-between bg-accented px-4 py-3 text-xs">
          <span class="font-medium text-highlighted">Access control · Tenants and rules</span>
          <span
            class="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 font-mono text-[11px] text-highlighted"
          >
            <span class="size-1.5 rounded-full bg-primary" />
            <span>ENFORCED IN WORKER</span>
          </span>
        </div>

        <div class="space-y-4 p-4">
          <div class="space-y-1.5 rounded-[12px] bg-muted p-4 text-xs">
            <div class="font-medium text-highlighted">Plain-English rule summary</div>
            <p class="leading-relaxed text-muted">
              Allow <span class="font-medium text-primary">read</span> on
              <span class="font-mono text-highlighted">posts</span> where
              <span class="font-mono text-highlighted">status = published</span> and
              <span class="font-mono text-highlighted">tenant_id = $CURRENT_TENANT</span>.
            </p>
          </div>

          <div class="space-y-1.5 text-xs">
            <div class="flex items-center justify-between rounded-[10px] bg-muted px-3.5 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-building-2" class="size-3.5 text-dimmed" />
                <span class="font-mono text-highlighted">acme-studio</span>
              </div>
              <span class="rounded-full bg-elevated px-2.5 py-0.5 font-mono text-[11px] text-muted">
                Active · Isolated
              </span>
            </div>
            <div class="flex items-center justify-between rounded-[10px] bg-muted px-3.5 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-building-2" class="size-3.5 text-dimmed" />
                <span class="font-mono text-highlighted">northwind-labs</span>
              </div>
              <span class="rounded-full bg-elevated px-2.5 py-0.5 font-mono text-[11px] text-muted">
                Active · Isolated
              </span>
            </div>
            <div class="flex items-center justify-between rounded-[10px] bg-muted px-3.5 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-ban" class="size-3.5 text-primary" />
                <span class="font-mono text-highlighted">legacy-trial</span>
              </div>
              <span class="rounded-full bg-primary/15 px-2.5 py-0.5 font-mono text-[11px] text-primary">
                Suspended · 403
              </span>
            </div>
          </div>
        </div>
      </div>
    </UPageSection>

    <!-- Technical FAQ (SEO & AEO) -->
    <UPageSection
      headline="ARCHITECTURE FAQ"
      title="Common questions"
      description="Direct answers on Cloudflare D1 lock-in, comparisons with Directus and PocketBase, MCP agent workflows, and licensing."
    >
      <div class="grid gap-3 md:grid-cols-2">
        <div
          v-for="item in faqs"
          :key="item.q"
          class="rounded-[16px] bg-elevated p-5"
        >
          <h3 class="text-[14.5px] font-semibold tracking-tight text-highlighted">
            {{ item.q }}
          </h3>
          <p class="mt-2 text-sm leading-relaxed text-muted">
            {{ item.a }}
          </p>
        </div>
      </div>
    </UPageSection>

    <!-- Closing CTA -->
    <UPageSection>
      <div
        class="rounded-[16px] bg-elevated px-6 py-12 text-center sm:px-12 sm:py-16"
      >
        <h2 class="text-2xl font-semibold tracking-tight text-highlighted sm:text-3xl">
          Deploy on your own Cloudflare account
        </h2>
        <p class="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-muted sm:text-base">
          Provision D1, R2, and Durable Objects in one click, run migrations automatically, and
          manage your data layer without leaving Cloudflare.
        </p>
        <div class="mt-8 flex flex-wrap items-center justify-center gap-3">
          <UButton
            label="Deploy to Cloudflare"
            :to="DEPLOY_URL"
            target="_blank"
            icon="i-lucide-rocket"
            size="lg"
            color="primary"
          />
          <UButton
            label="Read documentation"
            to="/docs"
            trailing-icon="i-lucide-arrow-right"
            size="lg"
            color="neutral"
            variant="soft"
          />
          <UButton
            label="View on GitHub"
            :to="REPO_URL"
            target="_blank"
            icon="i-simple-icons-github"
            size="lg"
            color="neutral"
            variant="ghost"
          />
        </div>
      </div>
    </UPageSection>
  </div>
</template>
