<script setup lang="ts">
import { computed } from "vue";
import { Check, ChevronDown } from "lucide-vue-next";
import {
  type AcceptableValue,
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from "reka-ui";
import { cn } from "@/lib/utils";

export interface SelectOption {
  label: string;
  value: string;
}

interface Props {
  modelValue?: string | number | null;
  options: SelectOption[];
  placeholder?: string;
  nullable?: boolean;
  disabled?: boolean;
  size?: "sm" | "md";
  ariaLabel?: string;
  class?: string;
}

const EMPTY_SENTINEL = "__yunus_select_empty__";

const props = withDefaults(defineProps<Props>(), {
  placeholder: "Select an option...",
  nullable: false,
  size: "md",
});

const emit = defineEmits<{
  "update:modelValue": [value: string | null];
}>();

const hasEmptyOption = computed(() => props.options.some((opt) => opt.value === ""));

const normalizedOptions = computed(() =>
  props.options.map((opt) => ({
    label: opt.label,
    value: opt.value === "" ? EMPTY_SENTINEL : opt.value,
  }))
);

const rootValue = computed<string | undefined>(() => {
  if (props.modelValue === null || props.modelValue === undefined) {
    return undefined;
  }
  const str = String(props.modelValue);
  if (str === "") {
    return hasEmptyOption.value ? EMPTY_SENTINEL : undefined;
  }
  return str;
});

function onValueChange(val: AcceptableValue) {
  if (val === null || val === undefined) {
    emit("update:modelValue", null);
    return;
  }
  const str = String(val);
  if (str === EMPTY_SENTINEL) {
    emit("update:modelValue", hasEmptyOption.value ? "" : null);
    return;
  }
  emit("update:modelValue", str);
}
</script>

<template>
  <SelectRoot :model-value="rootValue" :disabled="props.disabled" @update:model-value="onValueChange">
    <SelectTrigger
      :aria-label="props.ariaLabel"
      :class="
        cn(
          'inline-flex w-full items-center justify-between gap-2 rounded-[6px] border border-control bg-surface text-ink leading-none transition-colors hover:border-faint/60 focus-visible:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 data-[state=open]:border-ink data-[state=open]:ring-2 data-[state=open]:ring-accent/20 data-[placeholder]:text-faint disabled:cursor-not-allowed disabled:bg-ground disabled:text-muted cursor-pointer',
          props.size === 'sm' ? 'h-7 px-2 text-xs' : 'h-8 px-2.5 text-[13px]',
          props.class
        )
      "
    >
      <SelectValue :placeholder="props.placeholder" class="truncate text-left leading-tight" />
      <SelectIcon as-child>
        <ChevronDown
          class="h-3.5 w-3.5 shrink-0 text-faint transition-transform duration-150 [[data-state=open]_&]:rotate-180"
        />
      </SelectIcon>
    </SelectTrigger>

    <SelectPortal>
      <SelectContent
        position="popper"
        :side-offset="4"
        align="start"
        class="z-[80] min-w-[var(--reka-select-trigger-width)] max-h-64 overflow-hidden rounded-[8px] border border-line bg-surface p-1 text-ink shadow-lg"
      >
        <SelectViewport class="max-h-60 space-y-0.5 overflow-y-auto">
          <SelectItem
            v-if="props.nullable && !hasEmptyOption"
            :value="EMPTY_SENTINEL"
            class="relative flex h-7 w-full cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2 text-xs text-faint outline-none transition-colors data-[highlighted]:bg-raised data-[highlighted]:text-ink"
          >
            <SelectItemText class="truncate">{{ props.placeholder }}</SelectItemText>
            <SelectItemIndicator class="inline-flex shrink-0 items-center text-accent">
              <Check class="h-3.5 w-3.5" />
            </SelectItemIndicator>
          </SelectItem>

          <SelectItem
            v-for="opt in normalizedOptions"
            :key="opt.value"
            :value="opt.value"
            class="relative flex h-7 w-full cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2 text-[13px] leading-tight text-ink outline-none transition-colors data-[highlighted]:bg-raised data-[state=checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-45"
          >
            <SelectItemText class="truncate">{{ opt.label }}</SelectItemText>
            <SelectItemIndicator class="inline-flex shrink-0 items-center text-accent">
              <Check class="h-3.5 w-3.5" />
            </SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
