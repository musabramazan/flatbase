<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Plus } from "lucide-vue-next";
import type { CollectionSchema, FieldMeta } from "@shared/types";
import { parseDateValue } from "@/lib/display";
import { formatDisplayTemplate } from "@/lib/utils";
import Button from "@/components/ui/Button.vue";
import Select from "@/components/ui/Select.vue";

interface Props {
  collection: CollectionSchema;
  items: Record<string, unknown>[];
  loading: boolean;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  edit: [item: Record<string, unknown>];
  "create-with-defaults": [defaults: Record<string, unknown>];
}>();

const datetimeFields = computed<FieldMeta[]>(() =>
  props.collection.fields.filter((f) => f.dataType === "datetime")
);

const selectedDateField = ref<string>("");

watch(
  datetimeFields,
  (list) => {
    if (list.length === 0) {
      selectedDateField.value = "";
      return;
    }
    if (!list.some((f) => f.name === selectedDateField.value)) {
      selectedDateField.value =
        list.find((f) => f.name === "published_at")?.name ??
        list.find((f) => f.name === "created_at")?.name ??
        list[0]!.name;
    }
  },
  { immediate: true }
);

const selectedDateMeta = computed<FieldMeta | null>(
  () => datetimeFields.value.find((f) => f.name === selectedDateField.value) ?? null
);

const statusField = computed<FieldMeta | null>(
  () =>
    props.collection.fields.find(
      (f) => f.name === "status" || (f.choices && f.choices.length > 0)
    ) ?? null
);

const cursorDate = ref(new Date());

const currentYear = computed(() => cursorDate.value.getUTCFullYear());
const currentMonth = computed(() => cursorDate.value.getUTCMonth());

const monthLabel = computed(() =>
  new Date(Date.UTC(currentYear.value, currentMonth.value, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  })
);

function prevMonth() {
  cursorDate.value = new Date(Date.UTC(currentYear.value, currentMonth.value - 1, 1));
}

function nextMonth() {
  cursorDate.value = new Date(Date.UTC(currentYear.value, currentMonth.value + 1, 1));
}

function goToday() {
  cursorDate.value = new Date();
}

const itemsByDay = computed(() => {
  const map = new Map<string, Record<string, unknown>[]>();
  const fieldName = selectedDateField.value;
  if (!fieldName) return map;

  for (const item of props.items) {
    const parsed = parseDateValue(item[fieldName]);
    if (!parsed) continue;
    const key = parsed.toISOString().slice(0, 10);
    const arr = map.get(key) ?? [];
    arr.push(item);
    map.set(key, arr);
  }
  return map;
});

const unscheduledItems = computed(() => {
  const fieldName = selectedDateField.value;
  if (!fieldName) return [];
  return props.items.filter((item) => !parseDateValue(item[fieldName]));
});

const calendarCells = computed(() => {
  const year = currentYear.value;
  const month = currentMonth.value;
  const firstOfMonth = new Date(Date.UTC(year, month, 1));
  const dayOfWeek = (firstOfMonth.getUTCDay() + 6) % 7; // Monday = 0
  const startGrid = new Date(Date.UTC(year, month, 1 - dayOfWeek));
  const todayKey = new Date().toISOString().slice(0, 10);

  const cells: Array<{
    dateKey: string;
    dayNumber: number;
    inMonth: boolean;
    isToday: boolean;
    records: Record<string, unknown>[];
  }> = [];

  for (let i = 0; i < 42; i++) {
    const d = new Date(startGrid.getTime() + i * 86_400_000);
    const dateKey = d.toISOString().slice(0, 10);
    cells.push({
      dateKey,
      dayNumber: d.getUTCDate(),
      inMonth: d.getUTCMonth() === month,
      isToday: dateKey === todayKey,
      records: itemsByDay.value.get(dateKey) ?? [],
    });
  }
  return cells;
});

function itemDotClass(item: Record<string, unknown>): string {
  if (!statusField.value) return "bg-accent";
  const val = String(item[statusField.value.name] ?? "").toLowerCase();
  if (val === "published" || val === "active") return "bg-positive";
  if (val === "draft" || val === "invited") return "bg-accent";
  return "bg-faint";
}

function itemLabel(item: Record<string, unknown>): string {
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
</script>

<template>
  <div class="space-y-4">
    <div
      v-if="datetimeFields.length === 0"
      class="rounded-[8px] border border-line bg-surface px-6 py-14 text-center"
    >
      <CalendarIcon class="mx-auto h-7 w-7 text-control" />
      <p class="mt-2.5 text-[13px] font-medium text-ink">Calendar requires a datetime field</p>
      <p class="mt-1 max-w-sm mx-auto text-xs text-faint">
        Add a timestamp or date field (e.g. <code class="font-mono">published_at</code>) to plot records on a calendar.
      </p>
    </div>

    <template v-else>
      <!-- Calendar Controls -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <Button variant="outline" size="icon" aria-label="Previous month" @click="prevMonth">
            <ChevronLeft class="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" @click="goToday">Today</Button>
          <Button variant="outline" size="icon" aria-label="Next month" @click="nextMonth">
            <ChevronRight class="h-4 w-4" />
          </Button>
          <h2 class="ml-1 text-[15px] font-semibold text-ink">{{ monthLabel }}</h2>
        </div>

        <div class="flex items-center gap-2 text-xs text-muted">
          <span>Date field</span>
          <Select
            size="sm"
            aria-label="Calendar date field"
            class="w-44 font-mono"
            :model-value="selectedDateField"
            :options="datetimeFields.map((f) => ({ label: f.name, value: f.name }))"
            @update:model-value="(val) => val && (selectedDateField = val)"
          />
        </div>
      </div>

      <!-- 7-Column Month Grid -->
      <div class="overflow-hidden rounded-[8px] border border-line bg-surface">
        <div class="grid grid-cols-7 border-b border-rule bg-subtle text-[11px] font-medium text-faint">
          <div v-for="day in ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']" :key="day" class="px-2.5 py-2">
            {{ day }}
          </div>
        </div>

        <div v-if="props.loading" class="p-12 text-center text-xs text-faint">
          Loading calendar...
        </div>

        <div v-else class="grid grid-cols-7 divide-x divide-y divide-rule">
          <div
            v-for="cell in calendarCells"
            :key="cell.dateKey"
            :class="[
              'group min-h-[104px] p-1.5 transition-colors',
              cell.inMonth ? 'bg-surface' : 'bg-subtle/70 text-faint',
            ]"
          >
            <div class="mb-1 flex items-center justify-between px-1">
              <span
                :class="[
                  'inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 font-mono text-[11px]',
                  cell.isToday
                    ? 'bg-accent font-semibold text-white'
                    : cell.inMonth
                      ? 'text-muted'
                      : 'text-faint',
                ]"
              >
                {{ cell.dayNumber }}
              </span>

              <button
                v-if="selectedDateMeta && !selectedDateMeta.readonly"
                type="button"
                :title="`Create on ${cell.dateKey}`"
                @click="
                  emit('create-with-defaults', {
                    [selectedDateField]: `${cell.dateKey}T12:00:00Z`,
                  })
                "
                class="flex h-5 w-5 items-center justify-center rounded text-faint opacity-0 hover:bg-raised hover:text-ink group-hover:opacity-100 cursor-pointer"
              >
                <Plus class="h-3 w-3" />
              </button>
            </div>

            <div class="space-y-1">
              <button
                v-for="(item, idx) in cell.records.slice(0, 3)"
                :key="rowKey(item, idx)"
                type="button"
                @click="emit('edit', item)"
                class="flex w-full items-center gap-1.5 rounded-[4px] border border-rule bg-subtle px-1.5 py-0.5 text-left text-[11px] text-ink hover:border-control hover:bg-surface cursor-pointer"
              >
                <span :class="['h-1.5 w-1.5 shrink-0 rounded-full', itemDotClass(item)]" />
                <span class="truncate">{{ itemLabel(item) }}</span>
              </button>

              <p
                v-if="cell.records.length > 3"
                class="px-1 font-mono text-[10px] text-faint"
              >
                +{{ cell.records.length - 3 }} more
              </p>
            </div>
          </div>
        </div>
      </div>

      <!-- Unscheduled Strip -->
      <div
        v-if="unscheduledItems.length > 0"
        class="rounded-[8px] border border-line bg-subtle p-3"
      >
        <p class="mb-2 text-xs font-medium text-muted">
          Unscheduled ({{ unscheduledItems.length }} without {{ selectedDateField }})
        </p>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="(item, idx) in unscheduledItems"
            :key="rowKey(item, idx)"
            type="button"
            @click="emit('edit', item)"
            class="inline-flex items-center gap-1.5 rounded-[6px] border border-line bg-surface px-2.5 py-1 text-xs text-ink hover:border-control cursor-pointer"
          >
            <span :class="['h-1.5 w-1.5 rounded-full', itemDotClass(item)]" />
            <span>{{ itemLabel(item) }}</span>
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
