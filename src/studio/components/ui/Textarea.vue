<script setup lang="ts">
import { cn } from "@/lib/utils";

interface Props {
  modelValue?: string | null;
  placeholder?: string;
  rows?: number;
  disabled?: boolean;
  readonly?: boolean;
  required?: boolean;
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  rows: 4,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

function onInput(event: Event) {
  const target = event.target as HTMLTextAreaElement;
  emit("update:modelValue", target.value);
}
</script>

<template>
  <textarea
    :value="props.modelValue ?? ''"
    :placeholder="props.placeholder"
    :rows="props.rows"
    :disabled="props.disabled"
    :readonly="props.readonly"
    :required="props.required"
    @input="onInput"
    :class="
      cn(
        'flex w-full rounded-[6px] border border-control bg-surface px-3 py-2 text-[13px] text-ink transition-colors placeholder:text-faint focus-visible:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:bg-ground disabled:text-muted',
        props.class
      )
    "
  />
</template>
