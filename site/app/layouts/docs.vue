<script setup lang="ts">
import type { ContentNavigationItem } from "@nuxt/content";

const navigation = inject<Ref<ContentNavigationItem[] | null>>("navigation");

const docsNavigation = computed(() => {
  const root = navigation?.value ?? [];
  const docsNode = root.find((item) => item.path === "/docs");
  return docsNode?.children ?? root;
});
</script>

<template>
  <UContainer class="py-4 sm:py-6">
    <UPage :ui="{ root: 'gap-6' }">
      <template #left>
        <UPageAside :ui="{ root: 'rounded-[16px] bg-muted px-4 py-5 border-0' }">
          <UContentNavigation :navigation="docsNavigation" highlight />
        </UPageAside>
      </template>

      <div class="rounded-[16px] bg-muted/60 px-5 py-6 sm:px-8 sm:py-8">
        <slot />
      </div>
    </UPage>
  </UContainer>
</template>
