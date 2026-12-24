<script setup lang="ts">
import { Search, X } from "lucide-vue-next";
import { cn } from "@/lib/utils";

interface Props {
  modelValue?: string;
  placeholder?: string;
  size?: "sm" | "md";
  clearable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  class?: string;
  inputClass?: string;
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: "",
  placeholder: "Search...",
  size: "md",
  clearable: true,
  disabled: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

function onInput(event: Event) {
  emit("update:modelValue", (event.target as HTMLInputElement).value);
}

function clear() {
  emit("update:modelValue", "");
}
</script>

<template>
  <div :class="cn('relative flex items-center', props.class)">
    <Search
      :class="[
        'pointer-events-none absolute text-faint',
        props.size === 'sm' ? 'left-2 h-3.5 w-3.5' : 'left-2.5 h-3.5 w-3.5',
      ]"
    />
    <input
      type="text"
      :value="props.modelValue"
      :placeholder="props.placeholder"
      :disabled="props.disabled"
      :aria-label="props.ariaLabel || props.placeholder"
      @input="onInput"
      :class="
        cn(
          'w-full rounded-[8px] border border-transparent bg-raised text-ink transition-colors duration-100 placeholder:text-faint hover:bg-active/60 focus-visible:border-accent/60 focus-visible:bg-ground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-50',
          props.size === 'sm' ? 'h-7 pl-7 pr-6 text-xs' : 'h-8 pl-8 pr-7 text-[13px]',
          props.inputClass
        )
      "
    />
    <button
      v-if="props.clearable && props.modelValue"
      type="button"
      aria-label="Clear search"
      @click="clear"
      class="absolute right-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-ink"
    >
      <X class="h-3 w-3" />
    </button>
  </div>
</template>
