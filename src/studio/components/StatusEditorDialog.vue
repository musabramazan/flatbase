<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ArrowDown, ArrowUp, Plus, Star, Trash2 } from "lucide-vue-next";
import type { CollectionSchema, FieldMeta } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { statusBadgeVariant } from "@/lib/display";
import { useSchemaStore } from "@/stores/schema";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Select from "@/components/ui/Select.vue";

interface Props {
  open: boolean;
  collection: CollectionSchema;
  field: FieldMeta;
}

interface StatusRow {
  id: string;
  originalValue: string | null;
  value: string;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [payload: { remap: Record<string, string>; choices: string[] }];
}>();

const schemaStore = useSchemaStore();

const rows = ref<StatusRow[]>([]);
const defaultRowId = ref<string>("");
const fallbackRowId = ref<string>("");
const newStatusValue = ref("");
const saving = ref(false);
const errorMessage = ref<string | null>(null);

function parseDefaultLiteral(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^'((?:''|[^'])*)'$/);
  if (match) return match[1]!.replace(/''/g, "'");
  return trimmed;
}

function dotClassForValue(value: string): string {
  const variant = statusBadgeVariant(value);
  if (variant === "positive") return "bg-positive";
  if (variant === "warning") return "bg-warning";
  if (variant === "neutral") return "bg-faint";
  return "bg-faint";
}

watch(
  () => [props.open, props.collection.collection, props.field.name],
  () => {
    if (!props.open) return;
    errorMessage.value = null;
    newStatusValue.value = "";
    const choices = props.field.choices ?? [];
    rows.value = choices.map((choice) => ({
      id: crypto.randomUUID(),
      originalValue: choice.value,
      value: choice.value,
    }));

    const currentDefault = parseDefaultLiteral(props.field.defaultValue);
    const matchingDefault = rows.value.find((r) => r.value === currentDefault);
    defaultRowId.value = matchingDefault?.id ?? rows.value[0]?.id ?? "";
    fallbackRowId.value = defaultRowId.value;
  },
  { immediate: true }
);

const removedOriginals = computed(() => {
  const activeOriginals = new Set(
    rows.value.map((r) => r.originalValue).filter((v): v is string => v !== null)
  );
  return (props.field.choices ?? [])
    .map((c) => c.value)
    .filter((v) => !activeOriginals.has(v));
});

function addStatus() {
  const trimmed = newStatusValue.value.trim();
  if (!trimmed) return;
  if (rows.value.some((r) => r.value.trim() === trimmed)) {
    errorMessage.value = `Status "${trimmed}" already exists.`;
    return;
  }
  errorMessage.value = null;
  const newRow: StatusRow = {
    id: crypto.randomUUID(),
    originalValue: null,
    value: trimmed,
  };
  rows.value.push(newRow);
  if (!defaultRowId.value) defaultRowId.value = newRow.id;
  if (!fallbackRowId.value) fallbackRowId.value = newRow.id;
  newStatusValue.value = "";
}

function moveRow(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= rows.value.length) return;
  const copy = [...rows.value];
  const [moved] = copy.splice(index, 1);
  if (!moved) return;
  copy.splice(target, 0, moved);
  rows.value = copy;
}

function removeRow(id: string) {
  if (rows.value.length <= 1) return;
  rows.value = rows.value.filter((r) => r.id !== id);
  if (defaultRowId.value === id) {
    defaultRowId.value = rows.value[0]?.id ?? "";
  }
  if (fallbackRowId.value === id) {
    fallbackRowId.value = defaultRowId.value || rows.value[0]?.id || "";
  }
}

async function handleSave() {
  errorMessage.value = null;
  const cleaned = rows.value.map((r) => ({
    ...r,
    trimmed: r.value.trim(),
  }));

  if (cleaned.length === 0) {
    errorMessage.value = "At least one status value is required.";
    return;
  }
  if (cleaned.some((r) => !r.trimmed)) {
    errorMessage.value = "Status values cannot be empty.";
    return;
  }
  const uniqueSet = new Set(cleaned.map((r) => r.trimmed));
  if (uniqueSet.size !== cleaned.length) {
    errorMessage.value = "Status values must be unique.";
    return;
  }

  const nextChoices = cleaned.map((r) => r.trimmed);
  const defaultRow = cleaned.find((r) => r.id === defaultRowId.value) ?? cleaned[0]!;
  const fallbackRow =
    cleaned.find((r) => r.id === fallbackRowId.value) ?? defaultRow;

  const choiceRemap: Record<string, string> = {};
  for (const row of cleaned) {
    if (row.originalValue !== null && row.originalValue !== row.trimmed) {
      choiceRemap[row.originalValue] = row.trimmed;
    }
  }
  for (const removed of removedOriginals.value) {
    choiceRemap[removed] = fallbackRow.trimmed;
  }

  saving.value = true;
  try {
    await apiFetch(`/api/fields/${props.collection.collection}/${props.field.name}`, {
      method: "PATCH",
      body: JSON.stringify({
        choices: nextChoices,
        defaultValue: defaultRow.trimmed,
        choiceRemap,
      }),
    });
    await schemaStore.fetchSchema(true);
    emit("update:open", false);
    emit("saved", { remap: choiceRemap, choices: nextChoices });
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save statuses.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog
    :open="props.open"
    :title="`Edit ${props.field.name} statuses`"
    :description="`Add, rename, reorder, or remove allowed choices for ${props.collection.collection}.${props.field.name}.`"
    @update:open="(val) => emit('update:open', val)"
  >
    <form class="space-y-4" @submit.prevent="handleSave">
      <div
        v-if="errorMessage"
        class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
      >
        {{ errorMessage }}
      </div>

      <div class="max-h-64 space-y-2 overflow-y-auto pr-0.5">
        <div
          v-for="(row, idx) in rows"
          :key="row.id"
          class="flex items-center gap-1.5"
        >
          <span
            :class="['h-2 w-2 shrink-0 rounded-full', dotClassForValue(row.value)]"
            aria-hidden="true"
          />
          <Input
            v-model="row.value"
            placeholder="status_value"
            class="h-8 flex-1 font-mono text-xs"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Move up"
            :disabled="idx === 0"
            @click="moveRow(idx, -1)"
          >
            <ArrowUp class="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Move down"
            :disabled="idx === rows.length - 1"
            @click="moveRow(idx, 1)"
          >
            <ArrowDown class="h-3.5 w-3.5" />
          </Button>
          <button
            type="button"
            :title="defaultRowId === row.id ? 'Default for new items' : 'Set as default'"
            :class="[
              'inline-flex h-8 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition-colors cursor-pointer',
              defaultRowId === row.id
                ? 'border-accent/40 bg-accent-soft text-accent-ink'
                : 'border-line bg-surface text-faint hover:text-ink',
            ]"
            @click="defaultRowId = row.id"
          >
            <Star class="h-3 w-3" />
            <span>Default</span>
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Remove status"
            :disabled="rows.length <= 1"
            @click="removeRow(row.id)"
          >
            <Trash2 class="h-3.5 w-3.5 text-negative" />
          </Button>
        </div>
      </div>

      <!-- Add New Status -->
      <div class="flex items-center gap-2 border-t border-rule pt-3">
        <Input
          v-model="newStatusValue"
          placeholder="Add status (e.g. in_review)"
          class="h-8 flex-1 font-mono text-xs"
          @keydown.enter.prevent="addStatus"
        />
        <Button type="button" variant="outline" size="sm" @click="addStatus">
          <Plus class="h-3.5 w-3.5" />
          <span>Add</span>
        </Button>
      </div>

      <!-- Fallback Reassignment for Removed Statuses -->
      <div
        v-if="removedOriginals.length > 0"
        class="space-y-2 rounded-[8px] border border-accent-border bg-accent-soft p-3 text-xs text-accent-ink"
      >
        <p>
          Records currently set to
          <span class="font-mono font-medium">{{ removedOriginals.join(", ") }}</span>
          will be reassigned on save to:
        </p>
        <Select
          aria-label="Fallback status"
          class="border-accent-border font-mono text-xs"
          :model-value="fallbackRowId"
          :options="rows.map((row) => ({ label: row.value.trim() || '(untitled)', value: row.id }))"
          @update:model-value="(val) => val && (fallbackRowId = val)"
        />
      </div>

      <div class="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" @click="emit('update:open', false)">
          Cancel
        </Button>
        <Button type="submit" :disabled="saving">
          {{ saving ? "Saving..." : "Save statuses" }}
        </Button>
      </div>
    </form>
  </Dialog>
</template>
