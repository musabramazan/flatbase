<script setup lang="ts">
import { cn } from "@/lib/utils";

interface Props {
  title: string;
  description?: string;
  class?: string;
}

const props = defineProps<Props>();
</script>

<template>
  <div :class="cn('flex flex-col items-center justify-center px-6 py-12 text-center', props.class)">
    <div v-if="$slots.icon" class="mb-2.5 text-control">
      <slot name="icon" />
    </div>
    <p class="text-[13px] font-medium text-ink">{{ props.title }}</p>
    <p v-if="props.description" class="mt-1 max-w-sm text-xs text-faint">
      {{ props.description }}
    </p>
    <div v-if="$slots.default" class="mt-4 flex items-center gap-2">
      <slot />
    </div>
  </div>
</template>
