<script setup lang="ts">
import type { ContentNavigationItem } from "@nuxt/content";
import { findPageBreadcrumb } from "@nuxt/content/utils";
import { mapContentNavigation } from "@nuxt/ui/utils/content";

definePageMeta({
  layout: "docs",
});

const route = useRoute();
const navigation = inject<Ref<ContentNavigationItem[] | null>>("navigation");

const normalizedPath = computed(() => {
  const p = route.path.replace(/\/+$/, "");
  return p || "/docs";
});

const { data: page } = await useAsyncData(
  () => `doc-${normalizedPath.value}`,
  () => queryCollection("docs").path(normalizedPath.value).first()
);

if (!page.value) {
  throw createError({
    statusCode: 404,
    statusMessage: "Documentation page not found",
    fatal: true,
  });
}

const { data: surround } = await useAsyncData(
  () => `doc-surround-${normalizedPath.value}`,
  () => queryCollectionItemSurroundings("docs", normalizedPath.value, { fields: ["description"] })
);

function firstLeafPath(node: ContentNavigationItem | undefined): string | undefined {
  if (!node) return undefined;
  if (node.page !== false && !node.children?.length) return node.path;
  if (node.children?.length) return firstLeafPath(node.children[0]);
  return node.path;
}

const breadcrumb = computed(() => {
  if (!navigation?.value || !page.value) return [];
  const raw = findPageBreadcrumb(navigation.value, page.value.path);
  return mapContentNavigation(raw).map((item, idx) => {
    const node = raw[idx];
    if (node?.children?.length && node.page === false) {
      return { ...item, to: firstLeafPath(node) };
    }
    return item;
  });
});

const communityLinks = [
  {
    icon: "i-simple-icons-github",
    label: "View on GitHub",
    to: "https://github.com/musabramazan/flatbase",
    target: "_blank",
  },
  {
    icon: "i-lucide-rocket",
    label: "Deploy to Cloudflare",
    to: "https://deploy.workers.cloudflare.com/?url=https://github.com/musabramazan/flatbase-starter",
    target: "_blank",
  },
];

useSeoMeta({
  title: () => page.value?.title ?? "Documentation",
  ogTitle: () => `${page.value?.title ?? "Documentation"} · Flatbase Docs`,
  description: () => page.value?.description ?? "",
  ogDescription: () => page.value?.description ?? "",
});

useHead({
  script: [
    {
      type: "application/ld+json",
      innerHTML: computed(() =>
        JSON.stringify({
          "@context": "https://schema.org",
          "@type": "TechArticle",
          headline: page.value?.title ?? "Flatbase Documentation",
          description: page.value?.description ?? "",
          url: `https://flatbase.dev${normalizedPath.value}`,
          publisher: {
            "@type": "Organization",
            name: "Flatbase",
            url: "https://flatbase.dev",
          },
        })
      ),
    },
  ],
});
</script>

<template>
  <UPage v-if="page">
    <UPageHeader
      :title="page.title"
      :description="page.description"
      :headline="page.category ?? 'Documentation'"
      :ui="{ root: 'border-0 pb-6' }"
    >
      <template v-if="breadcrumb.length" #headline>
        <UBreadcrumb :items="breadcrumb" class="mb-2" />
      </template>
    </UPageHeader>

    <UPageBody>
      <ContentRenderer :value="page" />

      <div class="my-8 h-px bg-accented/70" />

      <UContentSurround :surround="surround" />
    </UPageBody>

    <template #right>
      <UContentToc
        :links="page.body?.toc?.links ?? []"
        title="On this page"
        highlight
        :ui="{ root: 'rounded-[16px] bg-muted px-4 py-4 border-0' }"
      >
        <template #bottom>
          <div class="mt-6 space-y-3 pt-4">
            <p class="font-mono text-[11px] font-medium uppercase tracking-wider text-dimmed">
              Resources
            </p>
            <UPageLinks :links="communityLinks" />
          </div>
        </template>
      </UContentToc>
    </template>
  </UPage>
</template>
