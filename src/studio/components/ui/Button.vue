<script setup lang="ts">
import { type VariantProps, cva } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-[13px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none disabled:opacity-45 cursor-pointer active:translate-y-[0.5px]",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-ink hover:bg-primary-hover",
        accent: "bg-accent text-primary-ink hover:bg-accent-hover",
        secondary: "bg-raised text-ink hover:bg-active",
        outline: "bg-raised text-ink hover:bg-active",
        ghost: "text-muted hover:bg-raised hover:text-ink",
        destructive: "bg-negative-bg text-negative-ink hover:bg-negative hover:text-white",
      },
      size: {
        sm: "h-7 px-2.5 text-xs",
        md: "h-8 px-3 text-[13px]",
        lg: "h-9 px-4 text-sm",
        icon: "h-8 w-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
);

type ButtonVariants = VariantProps<typeof buttonVariants>;

interface Props {
  variant?: ButtonVariants["variant"];
  size?: ButtonVariants["size"];
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  type: "button",
  variant: "default",
  size: "md",
});
</script>

<template>
  <button
    :type="props.type"
    :disabled="props.disabled"
    :class="cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)"
  >
    <slot />
  </button>
</template>
