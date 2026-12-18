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
}

const props = defineProps<Props>();
const emit = defineEmits<{
  "update:open": [value: boolean];
}>();
</script>

<template>
  <DialogRoot :open="props.open" @update:open="(val) => emit('update:open', val)">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-overlay" />
      <DialogContent
        class="fixed inset-y-2 right-2 z-50 flex w-full max-w-lg flex-col rounded-[10px] border border-line bg-surface shadow-xl focus:outline-none"
      >
        <div class="flex items-start justify-between border-b border-rule px-5 py-4">
          <div>
            <DialogTitle class="text-[15px] font-semibold text-ink">
              {{ props.title }}
            </DialogTitle>
            <DialogDescription v-if="props.description" class="mt-0.5 text-xs text-muted">
              {{ props.description }}
            </DialogDescription>
          </div>
          <DialogClose
            class="rounded-[6px] p-1.5 text-faint hover:bg-raised hover:text-ink focus:outline-none"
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
          class="rounded-b-[10px] border-t border-rule bg-subtle px-5 py-3"
        >
          <slot name="footer" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
