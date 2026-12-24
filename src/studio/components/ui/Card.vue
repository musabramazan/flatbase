<script setup lang="ts">
import { cn } from "@/lib/utils";

interface Props {
  class?: string;
}

const props = defineProps<Props>();
</script>

<template>
  <div :class="cn('rounded-[16px] bg-surface', props.class)">
    <slot />
  </div>
</template>
