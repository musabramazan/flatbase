<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ExternalLink,
  Pencil,
  Trash2,
} from "lucide-vue-next";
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
  formatDatetime,
  formatLinkHref,
  formatNumberValue,
  formatRelativeTime,
  isHexColor,
  resolveFieldDisplay,
  sanitizeImageSrc,
  statusBadgeVariant,
  summarizeJsonValue,
} from "@/lib/display";
import { humanizeName } from "@/lib/utils";
import Button from "@/components/ui/Button.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import Select from "@/components/ui/Select.vue";
import RelationHoverCard from "@/components/RelationHoverCard.vue";

export type RelationLookupMap = Record<
  string,
  Record<string, { label: string; targetCollection: string }>
>;

interface Props {
  collection: CollectionSchema;
  items: Record<string, unknown>[];
  loading: boolean;
  sortField: string;
  sortDir: "asc" | "desc";
  totalCount: number;
  filterCount: number;
  limit: number;
  offset: number;
  visibleColumns: string[];
  density: "default" | "compact";
  selectedKeys: string[];
  relationLookups: RelationLookupMap;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  sort: [field: string];
  edit: [item: Record<string, unknown>];
  delete: [item: Record<string, unknown>];
  "inline-update": [payload: { item: Record<string, unknown>; field: string; value: string | null }];
  "update:offset": [offset: number];
  "update:limit": [limit: number];
  "toggle-select": [key: string];
  "toggle-select-all": [];
}>();

const focusedIndex = ref<number>(-1);

watch(
  () => props.items,
  () => {
    focusedIndex.value = -1;
  }
);

const activeFields = computed<FieldMeta[]>(() => {
  const allowed = new Set(props.visibleColumns);
  return props.collection.fields.filter((f) => allowed.has(f.name));
});

const hasSelection = computed(() => props.selectedKeys.length > 0);

const allSelected = computed(() => {
  if (!props.collection.primaryKey || props.items.length === 0) return false;
  const pk = props.collection.primaryKey;
  return props.items.every((row) => props.selectedKeys.includes(String(row[pk])));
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

function isRightAlignedCol(field: FieldMeta): boolean {
  const display = resolveFieldDisplay(field);
  return (
    field.dataType === "integer" ||
    field.dataType === "float" ||
    display === "datetime" ||
    display === "datetime-relative"
  );
}

function statusDotClass(value: unknown): string {
  const variant = statusBadgeVariant(value);
  if (variant === "positive") return "bg-positive";
  if (variant === "warning") return "bg-warning";
  if (variant === "neutral") return "bg-faint";
  return "bg-control";
}

function formatCell(field: FieldMeta, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (field.dataType === "datetime") {
    return formatDatetime(value);
  }
  const str = String(value);
  return str.length > 56 ? `${str.slice(0, 56)}…` : str;
}

function resolveRelation(fieldName: string, rawValue: unknown) {
  if (rawValue === null || rawValue === undefined) return null;
  const map = props.relationLookups[fieldName];
  if (!map) return null;
  return map[String(rawValue)] ?? null;
}

function onKeydown(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (props.items.length === 0 || props.loading) return;
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return;
  }
  if (document.querySelector('[role="dialog"]')) return;

  if (event.key === "ArrowDown" || event.key === "j") {
    event.preventDefault();
    focusedIndex.value = Math.min(props.items.length - 1, focusedIndex.value + 1);
  } else if (event.key === "ArrowUp" || event.key === "k") {
    event.preventDefault();
    focusedIndex.value =
      focusedIndex.value <= 0 ? 0 : Math.max(0, focusedIndex.value - 1);
  } else if (event.key === "Enter" && focusedIndex.value >= 0) {
    const item = props.items[focusedIndex.value];
    if (item) {
      event.preventDefault();
      emit("edit", item);
    }
  } else if (event.key === "x" && focusedIndex.value >= 0 && props.collection.primaryKey) {
    const item = props.items[focusedIndex.value];
    if (item) {
      event.preventDefault();
      emit("toggle-select", rowKey(item, focusedIndex.value));
    }
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div class="overflow-hidden rounded-[16px] bg-surface">
    <div class="overflow-x-auto">
      <table class="w-full border-collapse text-left text-[13px]">
        <thead class="sticky top-0 z-10">
          <tr class="h-9 bg-raised text-[11px] font-medium uppercase tracking-wider text-faint">
            <th v-if="props.collection.primaryKey" class="w-9 pl-2 pr-1 align-middle">
              <div class="flex items-center">
                <Checkbox
                  :model-value="allSelected ? true : hasSelection ? 'indeterminate' : false"
                  aria-label="Select all rows"
                  :class="
                    hasSelection || allSelected ? 'opacity-100' : 'opacity-40 hover:opacity-100'
                  "
                  @update:model-value="emit('toggle-select-all')"
                />
              </div>
            </th>
            <th
              v-for="field in activeFields"
              :key="field.name"
              :title="field.name"
              :class="[
                'whitespace-nowrap px-3 font-medium select-none align-middle',
                field.isPrimaryKey ? 'w-14' : '',
                isRightAlignedCol(field) ? 'text-right' : 'text-left',
              ]"
            >
              <button
                type="button"
                :class="[
                  'group/sort inline-flex items-center gap-1 transition-colors hover:text-ink cursor-pointer',
                  isRightAlignedCol(field) && 'flex-row-reverse',
                ]"
                @click="emit('sort', field.name)"
              >
                <span>{{ field.isPrimaryKey ? "ID" : humanizeName(field.name) }}</span>
                <ArrowUp
                  v-if="props.sortField === field.name && props.sortDir === 'asc'"
                  class="h-3 w-3 text-accent"
                />
                <ArrowDown
                  v-else-if="props.sortField === field.name && props.sortDir === 'desc'"
                  class="h-3 w-3 text-accent"
                />
                <ArrowUpDown v-else class="h-3 w-3 opacity-0 transition-opacity group-hover/sort:opacity-50" />
              </button>
            </th>
            <th class="w-16 pr-2" aria-label="Row actions" />
          </tr>
        </thead>

        <tbody>
          <template v-if="props.loading">
            <tr
              v-for="rowIdx in 6"
              :key="`sk-${rowIdx}`"
              :class="props.density === 'compact' ? 'h-8' : 'h-10'"
            >
              <td v-if="props.collection.primaryKey" class="pl-2 pr-1 align-middle">
                <div class="h-3.5 w-3.5 animate-pulse rounded bg-subtle" />
              </td>
              <td
                v-for="field in activeFields"
                :key="field.name"
                class="px-3 align-middle"
              >
                <div
                  :class="[
                    'h-3 animate-pulse rounded bg-subtle',
                    field.isPrimaryKey
                      ? 'w-8'
                      : field.interface === 'select-dropdown-m2o' || resolveFieldDisplay(field) === 'badge'
                        ? 'w-20 rounded-full'
                        : isRightAlignedCol(field)
                          ? 'ml-auto w-16'
                          : rowIdx % 2 === 0
                            ? 'w-32'
                            : 'w-44',
                  ]"
                />
              </td>
              <td class="w-16 pr-2" />
            </tr>
          </template>

          <tr v-else-if="props.items.length === 0">
            <td :colspan="activeFields.length + (props.collection.primaryKey ? 2 : 1)">
              <EmptyState
                title="No matching records"
                description="Adjust your search or status filter, or create a new record."
              />
            </td>
          </tr>

          <tr
            v-else
            v-for="(item, idx) in props.items"
            :key="rowKey(item, idx)"
            :class="[
              'group transition-colors duration-100 cursor-pointer',
              props.density === 'compact' ? 'h-9' : 'h-11',
              props.selectedKeys.includes(rowKey(item, idx))
                ? 'bg-raised shadow-[inset_2px_0_0_var(--accent)]'
                : focusedIndex === idx
                  ? 'bg-raised/70 shadow-[inset_2px_0_0_var(--control)]'
                  : 'hover:bg-raised/50',
            ]"
            @mouseenter="focusedIndex = idx"
            @click="emit('edit', item)"
          >
            <td
              v-if="props.collection.primaryKey"
              class="pl-2 pr-1 align-middle"
              @click.stop
            >
              <div class="flex items-center">
                <Checkbox
                  :model-value="props.selectedKeys.includes(rowKey(item, idx))"
                  :aria-label="`Select row ${rowKey(item, idx)}`"
                  :class="
                    hasSelection || props.selectedKeys.includes(rowKey(item, idx))
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                  "
                  @update:model-value="emit('toggle-select', rowKey(item, idx))"
                />
              </div>
            </td>

            <td
              v-for="field in activeFields"
              :key="field.name"
              :class="[
                'whitespace-nowrap px-3 align-middle',
                isRightAlignedCol(field) ? 'text-right tabular-nums' : 'text-left',
              ]"
            >
              <!-- Primary key identifier -->
              <span
                v-if="field.isPrimaryKey"
                class="font-mono text-[11.5px] tabular-nums text-faint"
              >
                #{{ item[field.name] }}
              </span>

              <!-- Resolved M2O Foreign Key Chip with HoverCard Peek -->
              <template v-else-if="field.interface === 'select-dropdown-m2o'">
                <RelationHoverCard
                  v-if="resolveRelation(field.name, item[field.name]) && item[field.name] !== null && item[field.name] !== undefined"
                  :collection="resolveRelation(field.name, item[field.name])!.targetCollection"
                  :item-id="item[field.name] as string | number"
                  :label="resolveRelation(field.name, item[field.name])!.label"
                />
                <span v-else class="font-mono text-xs text-faint">
                  {{ item[field.name] ?? "—" }}
                </span>
              </template>

              <!-- Image Thumbnail Display -->
              <template v-else-if="resolveFieldDisplay(field) === 'image'">
                <div v-if="item[field.name]" class="inline-flex items-center gap-2">
                  <img
                    v-if="sanitizeImageSrc(item[field.name])"
                    :src="sanitizeImageSrc(item[field.name])"
                    :alt="field.name"
                    referrerpolicy="no-referrer"
                    class="h-6 w-6 shrink-0 rounded-[4px] border border-line bg-ground object-cover"
                  />
                  <span class="max-w-[140px] truncate font-mono text-[11px] text-faint">
                    {{ String(item[field.name]) }}
                  </span>
                </div>
                <span v-else class="text-faint">—</span>
              </template>

              <!-- Color Swatch Display -->
              <template v-else-if="resolveFieldDisplay(field) === 'color'">
                <div
                  v-if="item[field.name]"
                  class="inline-flex items-center gap-1.5 font-mono text-xs text-ink"
                >
                  <span
                    class="inline-block h-3 w-3 shrink-0 rounded-full border border-control"
                    :style="
                      isHexColor(item[field.name])
                        ? { backgroundColor: String(item[field.name]) }
                        : undefined
                    "
                  />
                  <span class="text-muted">{{ String(item[field.name]) }}</span>
                </div>
                <span v-else class="text-faint">—</span>
              </template>

              <!-- Linear-Style Status / Enum Dot Pill (inline editable when choices exist) -->
              <template v-else-if="resolveFieldDisplay(field) === 'badge'">
                <SelectRoot
                  v-if="field.choices && field.choices.length > 0 && !field.readonly && !field.isPrimaryKey"
                  :model-value="
                    item[field.name] === null || item[field.name] === undefined || item[field.name] === ''
                      ? undefined
                      : String(item[field.name])
                  "
                  @update:model-value="
                    (val) =>
                      emit('inline-update', {
                        item,
                        field: field.name,
                        value:
                          val === undefined || val === null || val === '__flatbase_inline_null__'
                            ? null
                            : String(val),
                      })
                  "
                >
                  <SelectTrigger
                    :aria-label="`Change ${field.name}`"
                    class="group/pill inline-flex h-[22px] items-center gap-1.5 rounded-full border border-line bg-surface px-2 text-[11.5px] font-medium text-ink transition-colors hover:border-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 cursor-pointer"
                    @click.stop
                  >
                    <span
                      :class="['h-1.5 w-1.5 shrink-0 rounded-full', statusDotClass(item[field.name])]"
                    />
                    <span class="capitalize">{{ item[field.name] ?? "—" }}</span>
                    <ChevronDown
                      class="h-2.5 w-2.5 text-faint opacity-0 transition-opacity group-hover/pill:opacity-100"
                    />
                  </SelectTrigger>

                  <SelectPortal>
                    <SelectContent
                      position="popper"
                      :side-offset="4"
                      align="start"
                      class="z-[80] min-w-[148px] overflow-hidden rounded-[8px] border border-line bg-surface p-1 text-ink shadow-lg"
                    >
                      <SelectViewport class="max-h-56 space-y-0.5 overflow-y-auto">
                        <SelectItem
                          v-if="field.nullable"
                          value="__flatbase_inline_null__"
                          class="relative flex h-7 cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2 text-xs text-faint outline-none transition-colors data-[highlighted]:bg-raised data-[highlighted]:text-ink"
                        >
                          <SelectItemText>—</SelectItemText>
                          <SelectItemIndicator class="text-accent">
                            <Check class="h-3.5 w-3.5" />
                          </SelectItemIndicator>
                        </SelectItem>
                        <SelectItem
                          v-for="choice in field.choices"
                          :key="choice.value"
                          :value="choice.value"
                          class="relative flex h-7 cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2 text-xs text-ink outline-none transition-colors data-[highlighted]:bg-raised data-[state=checked]:font-medium"
                        >
                          <span class="flex items-center gap-2">
                            <span
                              :class="['h-1.5 w-1.5 shrink-0 rounded-full', statusDotClass(choice.value)]"
                            />
                            <SelectItemText>{{ choice.text }}</SelectItemText>
                          </span>
                          <SelectItemIndicator class="text-accent">
                            <Check class="h-3.5 w-3.5" />
                          </SelectItemIndicator>
                        </SelectItem>
                      </SelectViewport>
                    </SelectContent>
                  </SelectPortal>
                </SelectRoot>
                <span
                  v-else
                  class="inline-flex h-[22px] items-center gap-1.5 rounded-full border border-line bg-surface px-2 text-[11.5px] font-medium text-ink"
                >
                  <span
                    :class="['h-1.5 w-1.5 shrink-0 rounded-full', statusDotClass(item[field.name])]"
                  />
                  <span class="capitalize">{{ item[field.name] ?? "—" }}</span>
                </span>
              </template>

              <!-- Boolean Indicator -->
              <span
                v-else-if="resolveFieldDisplay(field) === 'boolean'"
                class="inline-flex items-center gap-1.5 text-xs"
              >
                <span
                  :class="[
                    'h-1.5 w-1.5 rounded-full',
                    Boolean(item[field.name]) ? 'bg-positive' : 'bg-control',
                  ]"
                />
                <span :class="Boolean(item[field.name]) ? 'text-ink' : 'text-faint'">
                  {{ Boolean(item[field.name]) ? "Yes" : "No" }}
                </span>
              </span>

              <!-- Relative Datetime Display -->
              <span
                v-else-if="resolveFieldDisplay(field) === 'datetime-relative'"
                :title="formatRelativeTime(item[field.name]).full"
                class="text-[12px] tabular-nums text-faint"
              >
                {{ formatRelativeTime(item[field.name]).relative }}
              </span>

              <!-- Formatted Datetime Display -->
              <span
                v-else-if="resolveFieldDisplay(field) === 'datetime'"
                class="font-mono text-[11.5px] tabular-nums text-faint"
              >
                {{ formatDatetime(item[field.name]) }}
              </span>

              <!-- Formatted Number Display -->
              <span
                v-else-if="resolveFieldDisplay(field) === 'formatted-value'"
                class="tabular-nums text-[12.5px] text-muted"
              >
                {{ formatNumberValue(item[field.name]) }}
              </span>

              <!-- Clickable Link / Email Display -->
              <template v-else-if="resolveFieldDisplay(field) === 'link'">
                <a
                  v-if="item[field.name] && formatLinkHref(item[field.name], field.name)"
                  :href="formatLinkHref(item[field.name], field.name)"
                  target="_blank"
                  rel="noopener noreferrer"
                  @click.stop
                  class="inline-flex max-w-[200px] items-center gap-1 font-mono text-xs text-muted hover:text-accent"
                >
                  <span class="truncate">{{ String(item[field.name]) }}</span>
                  <ExternalLink class="h-3 w-3 shrink-0 opacity-60" />
                </a>
                <span
                  v-else-if="item[field.name]"
                  class="inline-block max-w-[200px] truncate font-mono text-xs text-muted"
                >
                  {{ String(item[field.name]) }}
                </span>
                <span v-else class="text-faint">—</span>
              </template>

              <!-- Compact JSON Summary Pill -->
              <span
                v-else-if="resolveFieldDisplay(field) === 'json'"
                :title="summarizeJsonValue(item[field.name]).pretty"
                class="inline-flex rounded-[4px] border border-line bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-muted"
              >
                {{ summarizeJsonValue(item[field.name]).summary }}
              </span>

              <!-- Default Raw Text -->
              <span
                v-else
                :class="[
                  field.name === 'slug'
                    ? 'font-mono text-xs text-faint'
                    : field.name === 'title' || field.name === 'name'
                      ? 'block max-w-[340px] truncate font-medium text-ink'
                      : 'text-muted',
                ]"
              >
                {{ formatCell(field, item[field.name]) }}
              </span>
            </td>

            <!-- Hover-Reveal Quiet Row Actions -->
            <td class="whitespace-nowrap pl-1 pr-2 text-right align-middle" @click.stop>
              <div
                class="inline-flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
              >
                <button
                  type="button"
                  title="Edit record"
                  aria-label="Edit record"
                  class="flex h-6 w-6 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-raised hover:text-ink cursor-pointer"
                  @click="emit('edit', item)"
                >
                  <Pencil class="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title="Delete record"
                  aria-label="Delete record"
                  class="flex h-6 w-6 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-negative-bg hover:text-negative cursor-pointer"
                  @click="emit('delete', item)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Minimal Linear Footer -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 border-t border-rule px-2 py-2.5 text-[11.5px] text-faint"
    >
      <div class="flex items-center gap-3 tabular-nums">
        <span>
          <span class="font-medium text-ink">{{ startIndex }}–{{ endIndex }}</span> of
          <span class="font-medium text-ink">{{ props.filterCount }}</span>
          <span v-if="props.filterCount !== props.totalCount">
            ({{ props.totalCount }} total)
          </span>
        </span>
        <span class="hidden text-rule sm:inline">·</span>
        <span class="hidden items-center gap-1.5 sm:inline-flex">
          <kbd class="rounded border border-line bg-subtle px-1 py-px font-mono text-[10px]">j/k</kbd>
          <span>navigate</span>
          <kbd class="rounded border border-line bg-subtle px-1 py-px font-mono text-[10px]">↵</kbd>
          <span>open</span>
          <kbd class="rounded border border-line bg-subtle px-1 py-px font-mono text-[10px]">x</kbd>
          <span>select</span>
        </span>
      </div>

      <div class="flex items-center gap-1.5">
        <Select
          size="sm"
          aria-label="Rows per page"
          class="w-[96px]"
          :model-value="String(props.limit)"
          :options="[
            { label: '10 / page', value: '10' },
            { label: '25 / page', value: '25' },
            { label: '50 / page', value: '50' },
            { label: '100 / page', value: '100' },
          ]"
          @update:model-value="(val) => val && emit('update:limit', Number(val))"
        />

        <Button
          variant="ghost"
          size="sm"
          :disabled="!canPrev"
          @click="emit('update:offset', Math.max(0, props.offset - props.limit))"
        >
          Previous
        </Button>
        <Button
          variant="ghost"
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
