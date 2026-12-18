<script setup lang="ts">
import { CheckboxIndicator, CheckboxRoot } from "reka-ui";
import { Check, Minus } from "lucide-vue-next";
import { cn } from "@/lib/utils";

interface Props {
  modelValue?: boolean | "indeterminate";
  disabled?: boolean;
  ariaLabel?: string;
  class?: string;
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: false,
  disabled: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

function handleUpdate(val: boolean | "indeterminate") {
  emit("update:modelValue", val === true);
}
</script>

<template>
  <CheckboxRoot
    :model-value="props.modelValue"
    :disabled="props.disabled"
    :aria-label="props.ariaLabel"
    @update:model-value="handleUpdate"
    :class="
      cn(
        'peer inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-control bg-surface text-primary-ink transition-colors hover:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
        props.class
      )
    "
  >
    <CheckboxIndicator class="flex items-center justify-center text-current">
      <Minus v-if="props.modelValue === 'indeterminate'" class="h-2.5 w-2.5 stroke-[2.5]" />
      <Check v-else class="h-2.5 w-2.5 stroke-[2.5]" />
    </CheckboxIndicator>
  </CheckboxRoot>
</template>
