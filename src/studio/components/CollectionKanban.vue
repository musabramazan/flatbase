<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Columns3, Plus } from "lucide-vue-next";
import type { CollectionSchema, FieldMeta } from "@shared/types";
import { formatRelativeTime } from "@/lib/display";
import { formatDisplayTemplate } from "@/lib/utils";
import type { RelationLookupMap } from "@/components/CollectionTable.vue";
import Select from "@/components/ui/Select.vue";

interface Props {
  collection: CollectionSchema;
  items: Record<string, unknown>[];
  loading: boolean;
  relationLookups: RelationLookupMap;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  edit: [item: Record<string, unknown>];
  "create-with-defaults": [defaults: Record<string, unknown>];
  "move-item": [payload: { item: Record<string, unknown>; field: string; value: string | null }];
}>();

const choiceFields = computed<FieldMeta[]>(() =>
  props.collection.fields.filter((f) => f.choices && f.choices.length > 0)
);

const selectedGroupField = ref<string>("");

watch(
  choiceFields,
  (list) => {
    if (list.length === 0) {
      selectedGroupField.value = "";
      return;
    }
    if (!list.some((f) => f.name === selectedGroupField.value)) {
      selectedGroupField.value =
        list.find((f) => f.name === "status")?.name ?? list[0]!.name;
    }
  },
  { immediate: true }
);

const groupFieldMeta = computed<FieldMeta | null>(
  () => choiceFields.value.find((f) => f.name === selectedGroupField.value) ?? null
);

const m2oField = computed<FieldMeta | null>(
  () => props.collection.fields.find((f) => f.interface === "select-dropdown-m2o") ?? null
);

const dateField = computed<FieldMeta | null>(() => {
  const fields = props.collection.fields;
  return (
    fields.find((f) => f.name === "updated_at" && f.dataType === "datetime") ??
    fields.find((f) => f.name === "created_at" && f.dataType === "datetime") ??
    fields.find((f) => f.dataType === "datetime") ??
    null
  );
});

const lanes = computed(() => {
  const field = groupFieldMeta.value;
  if (!field || !field.choices) return [];

  const knownValues = new Set(field.choices.map((c) => c.value));
  const result = field.choices.map((choice) => ({
    key: choice.value,
    label: choice.text,
    value: choice.value as string | null,
    items: props.items.filter((row) => String(row[field.name] ?? "") === choice.value),
  }));

  const unassigned = props.items.filter((row) => {
    const val = row[field.name];
    return val === null || val === undefined || !knownValues.has(String(val));
  });

  if (unassigned.length > 0) {
    result.push({
      key: "__unassigned__",
      label: "Unassigned",
      value: null,
      items: unassigned,
    });
  }

  return result;
});

const draggingItem = ref<Record<string, unknown> | null>(null);
const dragOverLane = ref<string | null>(null);

function laneDotClass(val: string | null): string {
  const str = String(val ?? "").toLowerCase();
  if (str === "published" || str === "active" || str === "done") return "bg-positive";
  if (str === "draft" || str === "review" || str === "invited") return "bg-accent";
  return "bg-faint";
}

function cardTitle(item: Record<string, unknown>): string {
  return formatDisplayTemplate(
    props.collection.displayTemplate,
    item,
    props.collection.primaryKey ?? undefined
  );
}

function rowKey(item: Record<string, unknown>, idx: number): string {
  if (props.collection.primaryKey && item[props.collection.primaryKey] !== undefined) {
    return String(item[props.collection.primaryKey]);
  }
  return String(idx);
}

function resolveRelation(fieldName: string, rawValue: unknown) {
  if (rawValue === null || rawValue === undefined) return null;
  const map = props.relationLookups[fieldName];
  if (!map) return null;
  return map[String(rawValue)] ?? null;
}

function onDragStart(item: Record<string, unknown>) {
  draggingItem.value = item;
}

function onDragEnd() {
  draggingItem.value = null;
  dragOverLane.value = null;
}

function onDropLane(targetValue: string | null) {
  const item = draggingItem.value;
  const fieldName = selectedGroupField.value;
  draggingItem.value = null;
  dragOverLane.value = null;
  if (!item || !fieldName) return;

  const currentVal = item[fieldName] === undefined ? null : item[fieldName];
  if (String(currentVal ?? "") === String(targetValue ?? "")) return;

  emit("move-item", { item, field: fieldName, value: targetValue });
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="choiceFields.length === 0" class="rounded-[8px] border border-line bg-surface px-6 py-14 text-center">
      <Columns3 class="mx-auto h-7 w-7 text-control" />
      <p class="mt-2.5 text-[13px] font-medium text-ink">Kanban requires a choice field</p>
      <p class="mt-1 max-w-sm mx-auto text-xs text-faint">
        Add a field with enum choices (such as <code class="font-mono">status</code>) in Data Model to group records into board columns.
      </p>
    </div>

    <template v-else>
      <div v-if="choiceFields.length > 1" class="flex items-center gap-2 text-xs text-muted">
        <span>Group by</span>
        <Select
          size="sm"
          aria-label="Group Kanban board by field"
          class="w-40 font-mono"
          :model-value="selectedGroupField"
          :options="choiceFields.map((f) => ({ label: f.name, value: f.name }))"
          @update:model-value="(val) => val && (selectedGroupField = val)"
        />
      </div>

      <div v-if="props.loading" class="grid gap-3.5 sm:grid-cols-3">
        <div v-for="n in 3" :key="n" class="h-64 rounded-[8px] bg-raised/60" />
      </div>

      <div v-else class="flex gap-3.5 overflow-x-auto pb-2">
        <div
          v-for="lane in lanes"
          :key="lane.key"
          @dragover.prevent="dragOverLane = lane.key"
          @dragleave="dragOverLane === lane.key && (dragOverLane = null)"
          @drop.prevent="onDropLane(lane.value)"
          :class="[
            'flex min-h-[340px] w-[290px] shrink-0 flex-col rounded-[8px] border bg-subtle transition-colors',
            dragOverLane === lane.key ? 'border-accent bg-accent-soft' : 'border-line',
          ]"
        >
          <!-- Column Header -->
          <div class="flex items-center justify-between border-b border-rule px-3 py-2.5">
            <div class="flex items-center gap-2">
              <span :class="['h-2 w-2 rounded-full', laneDotClass(lane.value)]" />
              <span class="text-xs font-semibold text-ink">{{ lane.label }}</span>
              <span class="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted">
                {{ lane.items.length }}
              </span>
            </div>

            <button
              v-if="lane.value !== null"
              type="button"
              :title="`New ${lane.label} record`"
              @click="emit('create-with-defaults', { [selectedGroupField]: lane.value })"
              class="flex h-6 w-6 items-center justify-center rounded-[6px] text-faint hover:bg-raised hover:text-ink cursor-pointer"
            >
              <Plus class="h-3.5 w-3.5" />
            </button>
          </div>

          <!-- Cards -->
          <div class="flex-1 space-y-2 p-2.5">
            <div
              v-if="lane.items.length === 0"
              class="rounded-[6px] border border-dashed border-line px-3 py-6 text-center text-[11px] text-faint"
            >
              Drop cards here
            </div>

            <div
              v-for="(item, idx) in lane.items"
              :key="rowKey(item, idx)"
              draggable="true"
              @dragstart="onDragStart(item)"
              @dragend="onDragEnd"
              @click="emit('edit', item)"
              class="cursor-pointer rounded-[6px] border border-line bg-surface p-3 transition-colors hover:border-control"
            >
              <p class="text-[13px] font-medium leading-snug text-ink">
                {{ cardTitle(item) }}
              </p>

              <div class="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-faint">
                <span
                  v-if="m2oField && resolveRelation(m2oField.name, item[m2oField.name])"
                  class="inline-flex max-w-[140px] items-center gap-1 truncate rounded bg-subtle px-1.5 py-0.5 text-[10.5px] font-medium text-muted"
                >
                  <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                  <span class="truncate">
                    {{ resolveRelation(m2oField.name, item[m2oField.name])!.label }}
                  </span>
                </span>
                <span v-else-if="props.collection.primaryKey" class="font-mono text-[10.5px]">
                  #{{ item[props.collection.primaryKey] }}
                </span>

                <span v-if="dateField && item[dateField.name]" class="font-mono text-[10.5px]">
                  {{ formatRelativeTime(item[dateField.name]).relative }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
