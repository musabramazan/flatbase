<script setup lang="ts">
import { type VariantProps, cva } from "class-variance-authority";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "flex items-start gap-2.5 rounded-[6px] border px-3.5 py-2.5 text-xs leading-relaxed",
  {
    variants: {
      variant: {
        negative: "border-negative-border bg-negative-bg text-negative-ink",
        warning: "border-warning-border bg-warning-bg text-warning-ink",
        positive: "border-positive-border bg-positive-bg text-positive-ink",
        info: "border-line bg-subtle text-muted",
      },
    },
    defaultVariants: {
      variant: "info",
    },
  }
);

type AlertVariants = VariantProps<typeof alertVariants>;

interface Props {
  variant?: AlertVariants["variant"];
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  variant: "info",
});
</script>

<template>
  <div role="alert" :class="cn(alertVariants({ variant: props.variant }), props.class)">
    <slot />
  </div>
</template>
