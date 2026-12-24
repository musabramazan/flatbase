<script setup lang="ts">
import { cn } from "@/lib/utils";

interface Props {
  modelValue?: string | number | null;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  required?: boolean;
  step?: string;
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  type: "text",
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

function onInput(event: Event) {
  const target = event.target as HTMLInputElement;
  emit("update:modelValue", target.value);
}
</script>

<template>
  <input
    :type="props.type"
    :value="props.modelValue ?? ''"
    :placeholder="props.placeholder"
    :disabled="props.disabled"
    :readonly="props.readonly"
    :required="props.required"
    :step="props.step"
    @input="onInput"
    :class="
      cn(
        'flex h-9 w-full rounded-[8px] border border-transparent bg-raised px-3 py-1 text-[13px] text-ink transition-colors duration-100 placeholder:text-faint hover:bg-active/60 focus-visible:border-accent/60 focus-visible:bg-ground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-50 read-only:opacity-75',
        props.class
      )
    "
  />
</template>
