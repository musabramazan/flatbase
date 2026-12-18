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
  <UContainer>
    <UPage>
      <template #left>
        <UPageAside>
          <UContentNavigation :navigation="docsNavigation" highlight />
        </UPageAside>
      </template>

      <slot />
    </UPage>
  </UContainer>
</template>
