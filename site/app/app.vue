<script setup lang="ts">
import type { NavigationMenuItem, FooterColumn } from "@nuxt/ui";

const route = useRoute();

const SITE_URL = "https://flatbase.dev";
const canonicalUrl = computed(() => {
  const clean = route.path.replace(/\/+$/, "");
  return clean ? `${SITE_URL}${clean}` : `${SITE_URL}/`;
});

useHead({
  htmlAttrs: { lang: "en" },
  link: [
    { rel: "canonical", href: canonicalUrl },
    {
      rel: "alternate",
      type: "text/plain",
      href: `${SITE_URL}/llms.txt`,
      title: "Flatbase LLM Documentation Index",
    },
  ],
  meta: [
    { property: "og:site_name", content: "Flatbase" },
    { property: "og:type", content: "website" },
    { property: "og:url", content: canonicalUrl },
    { property: "og:image", content: `${SITE_URL}/og-image.svg` },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:image", content: `${SITE_URL}/og-image.svg` },
  ],
});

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
    to: "/docs/getting-started/quickstart",
  },
  {
    label: "REST API",
    to: "/docs/data-and-studio/rest-api",
  },
  {
    label: "Multi-Tenancy",
    to: "/docs/auth-and-security/multi-tenancy",
  },
  {
    label: "MCP",
    to: "/docs/ai-and-mcp/mcp-server",
  },
]);

const footerColumns: FooterColumn[] = [
  {
    label: "Getting Started",
    children: [
      { label: "Introduction", to: "/docs/getting-started/introduction" },
      { label: "Quickstart", to: "/docs/getting-started/quickstart" },
      { label: "Deploy to Cloudflare", to: "/docs/getting-started/deployment" },
      { label: "Studio Guide", to: "/docs/data-and-studio/studio-guide" },
    ],
  },
  {
    label: "Data & Security",
    children: [
      { label: "Relational REST API", to: "/docs/data-and-studio/rest-api" },
      { label: "Schema & Typed SDK", to: "/docs/data-and-studio/sdk-and-openapi" },
      { label: "Authentication", to: "/docs/auth-and-security/authentication" },
      { label: "RBAC & Rule Builder", to: "/docs/auth-and-security/rbac-and-rules" },
      { label: "Opt-In Multi-Tenancy", to: "/docs/auth-and-security/multi-tenancy" },
    ],
  },
  {
    label: "Platform & AI",
    children: [
      { label: "Files & R2 Storage", to: "/docs/platform/files-and-r2" },
      { label: "Durable Objects Realtime", to: "/docs/platform/realtime" },
      { label: "Flows & Webhooks", to: "/docs/platform/flows-and-webhooks" },
      { label: "Built-in MCP Server", to: "/docs/ai-and-mcp/mcp-server" },
      {
        label: "GitHub Repository",
        to: "https://github.com/musabramazan/flatbase",
        target: "_blank",
      },
    ],
  },
];

const searchTerm = ref("");
</script>

<template>
  <UApp>
    <UHeader
      to="/"
      :ui="{
        root: 'border-0 bg-muted backdrop-blur-none',
      }"
    >
      <template #title>
        <div class="flex items-center gap-2.5">
          <YunusLogo />
          <span class="rounded-full bg-accented px-2 py-0.5 font-mono text-[11px] font-medium text-muted">
            v1.5.0
          </span>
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
          to="https://github.com/musabramazan/flatbase"
          target="_blank"
          aria-label="Flatbase on GitHub"
        />
        <UButton
          label="Deploy"
          color="primary"
          variant="solid"
          size="sm"
          trailing-icon="i-lucide-arrow-up-right"
          to="https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/flatbase-starter"
          target="_blank"
          class="hidden rounded-lg md:inline-flex"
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

    <UFooter :ui="{ root: 'mt-16 bg-muted border-0' }">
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
          to="https://github.com/musabramazan/flatbase"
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
