<script setup lang="ts">
import { computed } from "vue";
import { type VariantProps, cva } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium leading-tight",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-ink",
        neutral: "bg-neutral-bg text-neutral-ink",
        secondary: "bg-neutral-bg text-neutral-ink",
        outline: "border border-line bg-surface text-muted",
        accent: "border border-accent-border bg-accent-soft text-accent-ink",
        positive: "bg-positive-bg text-positive-ink",
        success: "bg-positive-bg text-positive-ink",
        warning: "bg-warning-bg text-warning-ink",
        negative: "bg-negative-bg text-negative-ink",
        destructive: "bg-negative-bg text-negative-ink",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  }
);

type BadgeVariants = VariantProps<typeof badgeVariants>;

interface Props {
  variant?: BadgeVariants["variant"];
  dot?: boolean;
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  variant: "neutral",
  dot: false,
});

const dotColorClass = computed(() => {
  switch (props.variant) {
    case "positive":
    case "success":
      return "bg-positive";
    case "warning":
      return "bg-warning";
    case "negative":
    case "destructive":
      return "bg-negative";
    case "accent":
      return "bg-accent";
    case "default":
      return "bg-primary";
    default:
      return "bg-faint";
  }
});
</script>

<template>
  <span
    :class="
      cn(
        props.dot
          ? 'inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-rule bg-surface px-1.5 py-0.5 text-[11px] font-medium leading-tight text-ink'
          : badgeVariants({ variant: props.variant }),
        props.class
      )
    "
  >
    <span v-if="props.dot" :class="['h-1.5 w-1.5 shrink-0 rounded-full', dotColorClass]" />
    <slot />
  </span>
</template>
