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
        class="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[10px] border border-line bg-surface p-6 shadow-lg focus:outline-none"
      >
        <div class="flex items-start justify-between gap-4">
          <div>
            <DialogTitle class="text-base font-semibold text-ink">
              {{ props.title }}
            </DialogTitle>
            <DialogDescription v-if="props.description" class="mt-1.5 text-[13px] text-muted">
              {{ props.description }}
            </DialogDescription>
          </div>
          <DialogClose
            class="rounded-[6px] p-1 text-faint hover:bg-raised hover:text-ink focus:outline-none"
            aria-label="Close"
          >
            <X class="h-4 w-4" />
          </DialogClose>
        </div>
        <div class="mt-5">
          <slot />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
