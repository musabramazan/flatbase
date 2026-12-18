<script setup lang="ts">
import type { Component } from "vue";
import { cn } from "@/lib/utils";

export interface SegmentedOption {
  value: string;
  label?: string;
  icon?: Component;
  title?: string;
  ariaLabel?: string;
  count?: number;
}

interface Props {
  modelValue: string;
  options: SegmentedOption[];
  size?: "sm" | "md";
  mono?: boolean;
  ariaLabel?: string;
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  size: "md",
  mono: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();
</script>

<template>
  <div
    role="tablist"
    :aria-label="props.ariaLabel"
    :class="
      cn(
        'inline-flex items-center rounded-[6px] border border-line bg-ground p-0.5',
        props.class
      )
    "
  >
    <button
      v-for="opt in props.options"
      :key="opt.value"
      type="button"
      role="tab"
      :aria-selected="props.modelValue === opt.value"
      :aria-label="opt.ariaLabel || opt.title || opt.label"
      :title="opt.title || opt.label"
      @click="emit('update:modelValue', opt.value)"
      :class="[
        'inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[4px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30',
        props.size === 'sm' ? 'h-6 px-2 text-[11px]' : 'h-7 px-2.5 text-xs',
        !opt.label && (props.size === 'sm' ? 'w-6 px-0' : 'w-7 px-0'),
        props.mono && 'font-mono',
        props.modelValue === opt.value
          ? 'bg-surface text-ink shadow-2xs'
          : 'text-muted hover:text-ink',
      ]"
    >
      <component :is="opt.icon" v-if="opt.icon" class="h-3.5 w-3.5 shrink-0" />
      <span v-if="opt.label">{{ opt.label }}</span>
      <span
        v-if="opt.count !== undefined"
        class="tabular-nums text-[10px] text-faint"
      >
        {{ opt.count }}
      </span>
    </button>
  </div>
</template>
