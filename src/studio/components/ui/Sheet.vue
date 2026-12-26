<script setup lang="ts">
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { X } from "lucide-vue-next";

interface Props {
  open: boolean;
  title: string;
  description?: string;
  side?: "right" | "left";
  dimOverlay?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  side: "right",
  dimOverlay: true,
});
const emit = defineEmits<{
  "update:open": [value: boolean];
}>();
</script>

<template>
  <DialogRoot :open="props.open" @update:open="(val) => emit('update:open', val)">
    <DialogPortal>
      <DialogOverlay
        :class="[
          'fixed inset-0 z-50',
          props.dimOverlay ? 'bg-overlay' : 'bg-transparent',
        ]"
      />
      <DialogContent
        :class="[
          'fixed inset-y-3 z-50 flex w-[calc(100%-1.5rem)] max-w-lg flex-col overflow-hidden rounded-[16px] bg-subtle shadow-2xl focus:outline-none',
          props.side === 'left' ? 'left-3' : 'right-3',
        ]"
      >
        <div class="flex items-start justify-between bg-raised px-5 py-4">
          <div>
            <DialogTitle class="text-[15px] font-semibold tracking-tight text-ink">
              {{ props.title }}
            </DialogTitle>
            <DialogDescription v-if="props.description" class="mt-0.5 text-xs text-muted">
              {{ props.description }}
            </DialogDescription>
          </div>
          <DialogClose
            class="rounded-[8px] p-1.5 text-faint transition-colors hover:bg-active hover:text-ink focus:outline-none"
            aria-label="Close"
          >
            <X class="h-4 w-4" />
          </DialogClose>
        </div>

        <div class="flex-1 overflow-y-auto px-5 py-4">
          <slot />
        </div>

        <div
          v-if="$slots.footer"
          class="bg-raised px-5 py-3.5"
        >
          <slot name="footer" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
