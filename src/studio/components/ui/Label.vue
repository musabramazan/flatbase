<script setup lang="ts">
import { cn } from "@/lib/utils";

interface Props {
  for?: string;
  class?: string;
}

const props = defineProps<Props>();
</script>

<template>
  <label
    :for="props.for"
    :class="cn('text-[13px] font-medium text-ink leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70', props.class)"
  >
    <slot />
  </label>
</template>
