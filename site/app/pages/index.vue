<script setup lang="ts">
useSeoMeta({
  title: "Cloudflare-Native Headless CMS, Data Studio & Multi-Tenant BaaS",
  description:
    "Turn Cloudflare Workers, D1, R2, and Durable Objects into a headless CMS, Data Studio, multi-tenant BaaS, and MCP server in one click.",
});

const DEPLOY_URL =
  "https://deploy.workers.cloudflare.com/?url=https://github.com/mosaabramadan/yunus";
const REPO_URL = "https://github.com/mosaabramadan/yunus";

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

const featureCards = [
  {
    title: "Zero-Lock-In D1 Introspection",
    description:
      "Reads SQLite sqlite_master & PRAGMA metadata at runtime. Keep standard SQL migrations with optional _cms_* presentation overlays.",
    icon: "i-lucide-database",
    to: "/docs/data-and-studio/schema-and-ddl",
  },
  {
    title: "Relational REST & Aggregations",
    description:
      "Nested M2O/O2M/M2M hydration (?fields=*,author_id.name), deep filter AST, sorting, pagination, and SQL groupBy aggregations.",
    icon: "i-lucide-braces",
    to: "/docs/data-and-studio/rest-api",
  },
  {
    title: "Visual RBAC & Scoped Keys",
    description:
      "Compose roles, policies, field allowlists, and row-level rules visually or in JSON. Issue scoped API keys and single-use invites.",
    icon: "i-lucide-shield-check",
    to: "/docs/auth-and-security/rbac-and-rules",
  },
  {
    title: "Opt-In Multi-Tenancy",
    description:
      "Single-tenant out of the box when _cms_tenants is empty. Add tenants for automatic $CURRENT_TENANT isolation and instant 403 suspension.",
    icon: "i-lucide-building-2",
    to: "/docs/auth-and-security/multi-tenancy",
  },
  {
    title: "Durable Objects Realtime",
    description:
      "Per-collection and per-tenant WebSocket Hibernation hubs with short-lived tickets, live Studio updates, and SDK client.subscribe().",
    icon: "i-lucide-radio",
    to: "/docs/platform/realtime",
  },
  {
    title: "Native MCP & Private R2 Media",
    description:
      "Built-in Streamable HTTP /api/mcp server with 8 RBAC-enforced tools, plus R2 signed expiring URLs and streamed >25 MB uploads.",
    icon: "i-lucide-sparkles",
    to: "/docs/ai-and-mcp/mcp-server",
  },
];

const securityFeatures = [
  {
    title: "Visual Custom Rule Builder",
    description:
      "Build row-level predicates with one-click templates (Published only, Own records, Same tenant) and plain-English summaries.",
    icon: "i-lucide-sliders-horizontal",
  },
  {
    title: "Anti-Spoofing Write Guards",
    description:
      "Tenant-scoped writes enforce $CURRENT_TENANT automatically before SQL execution so cross-tenant leaks are impossible.",
    icon: "i-lucide-lock",
  },
  {
    title: "Built-In Auth Rate Limiting",
    description:
      "Sliding-window rate limiting on login and invite endpoints, plus automatic 256-bit JWT secret bootstrapping in D1.",
    icon: "i-lucide-gauge",
  },
];
</script>

<template>
  <div class="relative">
    <!-- Subtle Nuxt-style top hero spotlight -->
    <div
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.14),transparent_65%)]"
    />

    <UPageHero
      title="Cloudflare D1, live as a data studio"
      description="Yunus turns Cloudflare Workers, D1, R2, and Durable Objects into a headless CMS, multi-tenant BaaS, and MCP server — deployed in one click with zero external database."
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
          label: 'Read the Docs',
          to: '/docs',
          trailingIcon: 'i-lucide-arrow-right',
          size: 'lg',
          color: 'neutral',
          variant: 'subtle',
        },
      ]"
    >
      <template #headline>
        <UBadge
          label="v1.0 · 100% Cloudflare Native"
          color="primary"
          variant="subtle"
          size="md"
          icon="i-lucide-cloud"
          class="rounded-full"
        />
      </template>

      <template #footer>
        <div class="mt-6 flex flex-col items-center gap-8">
          <!-- Copyable CLI Pill -->
          <button
            type="button"
            class="inline-flex items-center gap-3 rounded-lg border border-default bg-elevated/80 px-4 py-2 font-mono text-xs text-muted hover:border-accented hover:text-highlighted transition-colors cursor-pointer"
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

          <!-- Interactive Studio / API / RBAC / Realtime / MCP Showcase -->
          <div class="w-full max-w-4xl">
            <HeroStudioPreview />
          </div>
        </div>
      </template>
    </UPageHero>

    <!-- Core Capabilities Bento Grid -->
    <UPageSection
      id="features"
      headline="Built for Cloudflare"
      title="Everything you need on the edge"
      description="No Postgres cluster to manage, no Docker containers to warm up, and no ORM lock-in. Every feature runs directly on Cloudflare primitives."
    >
      <UPageGrid>
        <UPageCard
          v-for="card in featureCards"
          :key="card.title"
          :title="card.title"
          :description="card.description"
          :icon="card.icon"
          :to="card.to"
          spotlight
        />
      </UPageGrid>
    </UPageSection>

    <!-- Interactive SQL -> Edge API Workbench -->
    <UPageSection
      headline="Zero Lock-In"
      title="Edit a SQLite table. Get an Edge API instantly."
      description="Yunus introspects your D1 tables, foreign keys, and defaults at runtime — exposing a relational REST API, OpenAPI 3.1 spec, and zero-dependency Typed SDK immediately."
    >
      <SqlToApiDemo />
    </UPageSection>

    <!-- Security & Multi-Tenancy Alternating Section -->
    <UPageSection
      headline="Access & Isolation"
      title="Single-tenant simplicity. Multi-tenant scale."
      description="Start as a clean headless CMS with zero tenant overhead. When your app grows into a multi-tenant SaaS, add tenants in _cms_tenants and let Yunus enforce isolation automatically."
      orientation="horizontal"
      :features="securityFeatures"
    >
      <div class="rounded-xl border border-default bg-elevated/70 overflow-hidden shadow-lg">
        <div
          class="flex items-center justify-between border-b border-default bg-muted/50 px-4 py-3 text-xs"
        >
          <span class="font-medium text-highlighted">Access Control · Tenants &amp; Rules</span>
          <UBadge label="Enforced in Worker" color="primary" variant="subtle" size="xs" />
        </div>

        <div class="p-4 space-y-4">
          <div class="rounded-lg border border-default bg-default/70 p-3.5 text-xs space-y-1.5">
            <div class="font-medium text-highlighted">Plain-English Rule Summary</div>
            <p class="text-muted leading-relaxed">
              Allow <span class="text-primary font-medium">read</span> on
              <span class="font-mono text-default">posts</span> where
              <span class="font-mono text-default">status = published</span> and
              <span class="font-mono text-default">tenant_id = $CURRENT_TENANT</span>.
            </p>
          </div>

          <div class="divide-y divide-default rounded-lg border border-default bg-default/50 text-xs">
            <div class="flex items-center justify-between px-3.5 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-building-2" class="size-3.5 text-muted" />
                <span class="font-mono text-default">acme-studio</span>
              </div>
              <UBadge label="Active · Isolated" color="primary" variant="subtle" size="xs" />
            </div>
            <div class="flex items-center justify-between px-3.5 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-building-2" class="size-3.5 text-muted" />
                <span class="font-mono text-default">northwind-labs</span>
              </div>
              <UBadge label="Active · Isolated" color="primary" variant="subtle" size="xs" />
            </div>
            <div class="flex items-center justify-between px-3.5 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-ban" class="size-3.5 text-error" />
                <span class="font-mono text-default">legacy-trial</span>
              </div>
              <UBadge label="Suspended · 403" color="error" variant="subtle" size="xs" />
            </div>
          </div>
        </div>
      </div>
    </UPageSection>

    <!-- Closing CTA -->
    <UPageSection>
      <UPageCTA
        title="Ready to own your data layer on Cloudflare?"
        description="Deploy Yunus to your Cloudflare account in one click with auto-provisioned D1, R2, and Durable Objects — or explore the full documentation."
        variant="subtle"
        :links="[
          {
            label: 'Deploy to Cloudflare',
            to: DEPLOY_URL,
            target: '_blank',
            icon: 'i-lucide-rocket',
            color: 'primary',
          },
          {
            label: 'Explore Docs',
            to: '/docs',
            trailingIcon: 'i-lucide-arrow-right',
            color: 'neutral',
            variant: 'outline',
          },
          {
            label: 'Star on GitHub',
            to: REPO_URL,
            target: '_blank',
            icon: 'i-simple-icons-github',
            color: 'neutral',
            variant: 'ghost',
          },
        ]"
      />
    </UPageSection>
  </div>
</template>
