<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { Check, ChevronDown, Image as ImageIcon, Pencil, Trash2 } from "lucide-vue-next";
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectViewport,
} from "reka-ui";
import type { CollectionSchema, FieldMeta } from "@shared/types";
import {
  formatNumberValue,
  formatRelativeTime,
  resolveFieldDisplay,
  sanitizeImageSrc,
  statusBadgeVariant,
} from "@/lib/display";
import { formatDisplayTemplate } from "@/lib/utils";
import type { RelationLookupMap } from "@/components/CollectionTable.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import Select from "@/components/ui/Select.vue";

interface Props {
  collection: CollectionSchema;
  items: Record<string, unknown>[];
  loading: boolean;
  totalCount: number;
  filterCount: number;
  limit: number;
  offset: number;
  selectedKeys: string[];
  relationLookups: RelationLookupMap;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  edit: [item: Record<string, unknown>];
  delete: [item: Record<string, unknown>];
  "inline-update": [payload: { item: Record<string, unknown>; field: string; value: string | null }];
  "toggle-select": [key: string];
  "update:offset": [offset: number];
  "update:limit": [limit: number];
}>();

const imageField = computed<FieldMeta | null>(
  () => props.collection.fields.find((f) => resolveFieldDisplay(f) === "image") ?? null
);

const statusField = computed<FieldMeta | null>(
  () =>
    props.collection.fields.find(
      (f) => f.name === "status" || (f.choices && f.choices.length > 0)
    ) ?? null
);

const m2oField = computed<FieldMeta | null>(
  () => props.collection.fields.find((f) => f.interface === "select-dropdown-m2o") ?? null
);

const metricField = computed<FieldMeta | null>(
  () =>
    props.collection.fields.find(
      (f) =>
        !f.isPrimaryKey &&
        f.interface !== "select-dropdown-m2o" &&
        (f.dataType === "integer" || f.dataType === "float")
    ) ?? null
);

const dateField = computed<FieldMeta | null>(() => {
  const fields = props.collection.fields;
  return (
    fields.find((f) => f.name === "published_at" && f.dataType === "datetime") ??
    fields.find((f) => f.name === "created_at" && f.dataType === "datetime") ??
    fields.find((f) => f.dataType === "datetime") ??
    null
  );
});

const subtitleField = computed<FieldMeta | null>(() => {
  const preferred = ["excerpt", "bio", "description", "email", "slug"];
  for (const name of preferred) {
    const found = props.collection.fields.find((f) => f.name === name);
    if (found) return found;
  }
  return (
    props.collection.fields.find(
      (f) =>
        !f.isPrimaryKey &&
        f.name !== "title" &&
        f.name !== "name" &&
        f.name !== imageField.value?.name &&
        (f.dataType === "string" || f.dataType === "text")
    ) ?? null
  );
});

const startIndex = computed(() => (props.filterCount === 0 ? 0 : props.offset + 1));
const endIndex = computed(() => Math.min(props.offset + props.items.length, props.filterCount));
const canPrev = computed(() => props.offset > 0);
const canNext = computed(() => props.offset + props.limit < props.filterCount);

function rowKey(item: Record<string, unknown>, idx: number): string {
  if (props.collection.primaryKey && item[props.collection.primaryKey] !== undefined) {
    return String(item[props.collection.primaryKey]);
  }
  return String(idx);
}

function cardTitle(item: Record<string, unknown>): string {
  return formatDisplayTemplate(
    props.collection.displayTemplate,
    item,
    props.collection.primaryKey ?? undefined
  );
}

function resolveRelation(fieldName: string, rawValue: unknown) {
  if (rawValue === null || rawValue === undefined) return null;
  const map = props.relationLookups[fieldName];
  if (!map) return null;
  return map[String(rawValue)] ?? null;
}
</script>

<template>
  <div class="space-y-4">
    <!-- Loading Grid -->
    <div v-if="props.loading" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <div v-for="n in 8" :key="n" class="h-44 rounded-[8px] bg-raised/60" />
    </div>

    <!-- Empty State -->
    <div
      v-else-if="props.items.length === 0"
      class="rounded-[8px] border border-line bg-surface px-6 py-14 text-center"
    >
      <p class="text-[13px] font-medium text-ink">No matching records</p>
      <p class="mt-1 text-xs text-faint">
        Adjust your search or filter, or create a new record.
      </p>
    </div>

    <!-- Cards Grid -->
    <div v-else class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <div
        v-for="(item, idx) in props.items"
        :key="rowKey(item, idx)"
        @click="emit('edit', item)"
        :class="[
          'group flex cursor-pointer flex-col overflow-hidden rounded-[8px] border bg-surface transition-colors',
          props.selectedKeys.includes(rowKey(item, idx))
            ? 'border-ink bg-subtle'
            : 'border-line hover:border-control',
        ]"
      >
        <!-- Optional Cover / Avatar Header -->
        <div
          v-if="imageField"
          class="relative flex h-32 w-full items-center justify-center overflow-hidden border-b border-rule bg-ground"
        >
          <img
            v-if="sanitizeImageSrc(item[imageField.name])"
            :src="sanitizeImageSrc(item[imageField.name])"
            :alt="cardTitle(item)"
            referrerpolicy="no-referrer"
            class="h-full w-full object-cover transition-transform duration-150 group-hover:scale-[1.02]"
          />
          <ImageIcon v-else class="h-6 w-6 text-control" />
        </div>

        <div class="flex flex-1 flex-col justify-between gap-3 p-3.5">
          <div class="space-y-1.5">
            <div class="flex items-start justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <div v-if="props.collection.primaryKey" @click.stop>
                  <Checkbox
                    :model-value="props.selectedKeys.includes(rowKey(item, idx))"
                    :aria-label="`Select record ${rowKey(item, idx)}`"
                    @update:model-value="emit('toggle-select', rowKey(item, idx))"
                  />
                </div>
                <h3 class="truncate text-[13.5px] font-medium text-ink">
                  {{ cardTitle(item) }}
                </h3>
              </div>

              <SelectRoot
                v-if="statusField && item[statusField.name] !== undefined && !statusField.readonly && statusField.choices?.length"
                :model-value="
                  item[statusField.name] === null || item[statusField.name] === undefined || item[statusField.name] === ''
                    ? undefined
                    : String(item[statusField.name])
                "
                @update:model-value="
                  (val) =>
                    emit('inline-update', {
                      item,
                      field: statusField!.name,
                      value:
                        val === undefined || val === null || val === '__flatbase_inline_null__'
                          ? null
                          : String(val),
                    })
                "
              >
                <SelectTrigger
                  :aria-label="`Change ${statusField.name}`"
                  class="inline-flex shrink-0 items-center rounded-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 cursor-pointer"
                  @click.stop
                >
                  <Badge
                    :variant="statusBadgeVariant(item[statusField.name])"
                    class="gap-0.5 pr-1 text-[10px]"
                  >
                    <span>{{ item[statusField.name] ?? "—" }}</span>
                    <ChevronDown class="h-2.5 w-2.5 opacity-60" />
                  </Badge>
                </SelectTrigger>

                <SelectPortal>
                  <SelectContent
                    position="popper"
                    :side-offset="4"
                    align="end"
                    class="z-[80] min-w-[144px] overflow-hidden rounded-[8px] border border-line bg-surface p-1 text-ink shadow-lg"
                  >
                    <SelectViewport class="max-h-56 space-y-0.5 overflow-y-auto">
                      <SelectItem
                        v-if="statusField.nullable"
                        value="__flatbase_inline_null__"
                        class="relative flex h-7 cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2 text-xs text-faint outline-none transition-colors data-[highlighted]:bg-raised data-[highlighted]:text-ink"
                      >
                        <SelectItemText>—</SelectItemText>
                        <SelectItemIndicator class="text-accent">
                          <Check class="h-3.5 w-3.5" />
                        </SelectItemIndicator>
                      </SelectItem>
                      <SelectItem
                        v-for="choice in statusField.choices"
                        :key="choice.value"
                        :value="choice.value"
                        class="relative flex h-7 cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2 text-xs text-ink outline-none transition-colors data-[highlighted]:bg-raised data-[state=checked]:font-medium"
                      >
                        <SelectItemText>{{ choice.text }}</SelectItemText>
                        <SelectItemIndicator class="text-accent">
                          <Check class="h-3.5 w-3.5" />
                        </SelectItemIndicator>
                      </SelectItem>
                    </SelectViewport>
                  </SelectContent>
                </SelectPortal>
              </SelectRoot>
              <Badge
                v-else-if="statusField && item[statusField.name] !== undefined"
                :variant="statusBadgeVariant(item[statusField.name])"
                class="shrink-0 text-[10px]"
              >
                {{ item[statusField.name] ?? "—" }}
              </Badge>
            </div>

            <p
              v-if="subtitleField && item[subtitleField.name]"
              class="line-clamp-2 text-xs leading-relaxed text-muted"
            >
              {{ String(item[subtitleField.name]) }}
            </p>
          </div>

          <div class="flex items-center justify-between gap-2 border-t border-rule pt-2.5 text-[11px] text-faint">
            <div class="flex min-w-0 items-center gap-2">
              <RouterLink
                v-if="m2oField && resolveRelation(m2oField.name, item[m2oField.name])"
                :to="`/content/${resolveRelation(m2oField.name, item[m2oField.name])!.targetCollection}`"
                @click.stop
                class="inline-flex max-w-[130px] items-center gap-1 truncate rounded bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-ink hover:bg-raised"
              >
                <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span class="truncate">
                  {{ resolveRelation(m2oField.name, item[m2oField.name])!.label }}
                </span>
              </RouterLink>
              <span
                v-else-if="metricField"
                class="font-mono tabular-nums text-muted"
              >
                {{ metricField.name }}: {{ formatNumberValue(item[metricField.name]) }}
              </span>
              <span v-else-if="dateField" class="font-mono">
                {{ formatRelativeTime(item[dateField.name]).relative }}
              </span>
            </div>

            <div
              class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100"
              @click.stop
            >
              <Button variant="ghost" size="icon" title="Edit record" @click="emit('edit', item)">
                <Pencil class="h-3 w-3 text-muted" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                title="Delete record"
                @click="emit('delete', item)"
              >
                <Trash2 class="h-3 w-3 text-negative" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Pagination Bar -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-line bg-subtle px-4 py-2 text-xs text-muted"
    >
      <div class="tabular-nums">
        <span class="font-medium text-ink">{{ startIndex }}–{{ endIndex }}</span> of
        <span class="font-medium text-ink">{{ props.filterCount }}</span>
      </div>

      <div class="flex items-center gap-2">
        <Select
          size="sm"
          aria-label="Cards per page"
          class="w-[96px]"
          :model-value="String(props.limit)"
          :options="[
            { label: '12 / page', value: '12' },
            { label: '25 / page', value: '25' },
            { label: '50 / page', value: '50' },
            { label: '100 / page', value: '100' },
          ]"
          @update:model-value="(val) => val && emit('update:limit', Number(val))"
        />

        <Button
          variant="outline"
          size="sm"
          :disabled="!canPrev"
          @click="emit('update:offset', Math.max(0, props.offset - props.limit))"
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          :disabled="!canNext"
          @click="emit('update:offset', props.offset + props.limit)"
        >
          Next
        </Button>
      </div>
    </div>
  </div>
</template>
