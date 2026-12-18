<script setup lang="ts">
import type { NavigationMenuItem, FooterColumn } from "@nuxt/ui";

const route = useRoute();

const { data: navigation } = await useAsyncData("docs-navigation", () =>
  queryCollectionNavigation("docs")
);

const { data: searchFiles } = await useAsyncData("docs-search", () =>
  queryCollectionSearchSections("docs")
);

provide("navigation", navigation);

const headerItems = computed<NavigationMenuItem[]>(() => [
  {
    label: "Docs",
    to: "/docs",
    active: route.path.startsWith("/docs"),
  },
  {
    label: "Quickstart",
    to: "/docs/quickstart",
  },
  {
    label: "REST API",
    to: "/docs/rest-api",
  },
  {
    label: "Multi-Tenancy",
    to: "/docs/multi-tenancy",
  },
  {
    label: "MCP",
    to: "/docs/mcp",
  },
]);

const footerColumns: FooterColumn[] = [
  {
    label: "Documentation",
    children: [
      { label: "Introduction", to: "/docs" },
      { label: "Quickstart", to: "/docs/quickstart" },
      { label: "Deploy to Cloudflare", to: "/docs/deployment" },
      { label: "Schema & Typed SDK", to: "/docs/schema-sdk" },
    ],
  },
  {
    label: "Platform",
    children: [
      { label: "Relational REST API", to: "/docs/rest-api" },
      { label: "RBAC & Rule Builder", to: "/docs/rbac" },
      { label: "Opt-In Multi-Tenancy", to: "/docs/multi-tenancy" },
      { label: "Files & R2 Storage", to: "/docs/files-r2" },
    ],
  },
  {
    label: "Realtime & AI",
    children: [
      { label: "Durable Objects Realtime", to: "/docs/realtime" },
      { label: "Flows & Automations", to: "/docs/flows" },
      { label: "Built-in MCP Server", to: "/docs/mcp" },
      {
        label: "GitHub Repository",
        to: "https://github.com/mosaabramadan/yunus",
        target: "_blank",
      },
    ],
  },
];

const searchTerm = ref("");
</script>

<template>
  <UApp>
    <UHeader to="/">
      <template #title>
        <div class="flex items-center gap-2">
          <YunusLogo />
          <UBadge label="v1.0" color="primary" variant="subtle" size="xs" />
        </div>
      </template>

      <UNavigationMenu :items="headerItems" variant="link" />

      <template #right>
        <UContentSearchButton :collapsed="false" class="hidden sm:inline-flex" />
        <UContentSearchButton class="sm:hidden" />
        <UColorModeButton />
        <UButton
          icon="i-simple-icons-github"
          color="neutral"
          variant="ghost"
          to="https://github.com/mosaabramadan/yunus"
          target="_blank"
          aria-label="Yunus on GitHub"
        />
        <UButton
          label="Deploy"
          color="primary"
          variant="soft"
          size="sm"
          trailing-icon="i-lucide-arrow-up-right"
          to="https://deploy.workers.cloudflare.com/?url=https://github.com/mosaabramadan/yunus"
          target="_blank"
          class="hidden md:inline-flex"
        />
      </template>

      <template #body>
        <UNavigationMenu :items="headerItems" orientation="vertical" class="-mx-2.5" />
      </template>
    </UHeader>

    <UMain>
      <NuxtLayout>
        <NuxtPage />
      </NuxtLayout>
    </UMain>

    <USeparator />

    <UFooter>
      <template #top>
        <UContainer>
          <UFooterColumns :columns="footerColumns">
            <template #left>
              <div class="space-y-3 max-w-xs">
                <YunusLogo />
                <p class="text-sm text-muted leading-relaxed">
                  Cloudflare-native headless CMS, Data Studio, and multi-tenant BaaS running on
                  Workers, D1, R2, and Durable Objects.
                </p>
              </div>
            </template>
          </UFooterColumns>
        </UContainer>
      </template>

      <template #left>
        <p class="text-sm text-muted">
          MIT License · Built for Cloudflare Workers, D1, R2 &amp; Durable Objects.
        </p>
      </template>

      <template #right>
        <UButton
          icon="i-simple-icons-github"
          color="neutral"
          variant="ghost"
          to="https://github.com/mosaabramadan/yunus"
          target="_blank"
          aria-label="GitHub"
        />
      </template>
    </UFooter>

    <ClientOnly>
      <UContentSearch
        v-model:search-term="searchTerm"
        :files="searchFiles"
        :navigation="navigation"
        shortcut="meta_k"
        :fuse="{ resultLimit: 24 }"
      />
    </ClientOnly>
  </UApp>
</template>
