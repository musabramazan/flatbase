<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import { Plus, Trash2 } from "lucide-vue-next";
import type { SupportedSqlType } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import Button from "@/components/ui/Button.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Select from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Switch from "@/components/ui/Switch.vue";

interface Props {
  open: boolean;
}

interface DraftField {
  id: string;
  field: string;
  sqlType: SupportedSqlType;
  nullable: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  created: [collectionName: string, sql: string[]];
}>();

const schemaStore = useSchemaStore();

const form = reactive({
  collection: "",
  primaryKeyType: "autoincrement" as "autoincrement" | "uuid",
  note: "",
  displayTemplate: "",
  includeStatus: true,
  includeTimestamps: true,
});

const initialFields = ref<DraftField[]>([]);
const saving = ref(false);
const errorMessage = ref<string | null>(null);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    form.collection = "";
    form.primaryKeyType = "autoincrement";
    form.note = "";
    form.displayTemplate = "";
    form.includeStatus = true;
    form.includeTimestamps = true;
    initialFields.value = [
      { id: crypto.randomUUID(), field: "title", sqlType: "TEXT", nullable: false },
    ];
    errorMessage.value = null;
  }
);

function addInitialField() {
  initialFields.value.push({
    id: crypto.randomUUID(),
    field: "",
    sqlType: "TEXT",
    nullable: true,
  });
}

function removeInitialField(id: string) {
  initialFields.value = initialFields.value.filter((f) => f.id !== id);
}

async function handleCreate() {
  saving.value = true;
  errorMessage.value = null;
  try {
    const cleanFields = initialFields.value
      .filter((f) => f.field.trim() !== "")
      .map((f) => ({
        field: f.field.trim(),
        sqlType: f.sqlType,
        nullable: f.nullable,
      }));

    const res = await apiFetch<{ data: { collection: string }; sql: string[] }>(
      "/api/collections",
      {
        method: "POST",
        body: JSON.stringify({
          collection: form.collection.trim(),
          primaryKeyType: form.primaryKeyType,
          note: form.note.trim() || null,
          displayTemplate: form.displayTemplate.trim() || null,
          includeStatus: form.includeStatus,
          includeTimestamps: form.includeTimestamps,
          fields: cleanFields,
        }),
      }
    );

    await schemaStore.fetchSchema(true);
    emit("update:open", false);
    emit("created", res.data.collection, res.sql);
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to create collection.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Sheet
    :open="props.open"
    title="New Collection"
    description="Create a pure SQLite table directly in your D1 database."
    @update:open="(val) => emit('update:open', val)"
  >
    <form id="create-collection-form" class="space-y-4" @submit.prevent="handleCreate">
      <div
        v-if="errorMessage"
        class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
      >
        {{ errorMessage }}
      </div>

      <div class="space-y-1.5">
        <Label>Table name (snake_case)</Label>
        <Input
          v-model="form.collection"
          placeholder="projects"
          class="font-mono"
          required
        />
      </div>

      <div class="space-y-1.5">
        <Label>Primary key strategy</Label>
        <Select
          v-model="form.primaryKeyType"
          :options="[
            { label: 'Auto-increment Integer (id INTEGER PRIMARY KEY AUTOINCREMENT)', value: 'autoincrement' },
            { label: 'UUID / Text Key (id TEXT PRIMARY KEY)', value: 'uuid' },
          ]"
        />
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1.5">
          <Label>Display template</Label>
          <Input v-model="form.displayTemplate" placeholder="{{title}}" class="font-mono" />
        </div>
        <div class="space-y-1.5">
          <Label>Note</Label>
          <Input v-model="form.note" placeholder="Optional description" />
        </div>
      </div>

      <div class="space-y-2 rounded-[8px] border border-line bg-subtle p-3">
        <p class="text-[11px] font-medium text-faint">Starter columns</p>
        <div class="flex items-center justify-between text-xs">
          <span class="text-ink">Include <code class="font-mono">status</code> (draft / published / archived)</span>
          <Switch v-model="form.includeStatus" />
        </div>
        <div class="flex items-center justify-between text-xs">
          <span class="text-ink">Include <code class="font-mono">created_at</code> & <code class="font-mono">updated_at</code></span>
          <Switch v-model="form.includeTimestamps" />
        </div>
      </div>

      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <Label>Initial columns</Label>
          <Button variant="outline" size="sm" @click="addInitialField">
            <Plus class="h-3 w-3" />
            <span>Add column</span>
          </Button>
        </div>

        <div class="space-y-2">
          <div
            v-for="f in initialFields"
            :key="f.id"
            class="flex items-center gap-2"
          >
            <Input
              v-model="f.field"
              placeholder="column_name"
              class="min-w-0 flex-1 font-mono"
            />
            <Select
              aria-label="Column SQLite type"
              class="w-28 font-mono text-xs"
              :model-value="f.sqlType"
              :options="[
                { label: 'TEXT', value: 'TEXT' },
                { label: 'INTEGER', value: 'INTEGER' },
                { label: 'REAL', value: 'REAL' },
                { label: 'BOOLEAN', value: 'BOOLEAN' },
              ]"
              @update:model-value="(val) => val && (f.sqlType = val as SupportedSqlType)"
            />
            <label class="flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
              <Checkbox v-model="f.nullable" aria-label="Nullable" />
              <span>Null</span>
            </label>
            <Button
              variant="ghost"
              size="icon"
              title="Remove column"
              @click="removeInitialField(f.id)"
            >
              <Trash2 class="h-3.5 w-3.5 text-muted" />
            </Button>
          </div>
        </div>
      </div>
    </form>

    <template #footer>
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="emit('update:open', false)">Cancel</Button>
        <Button type="submit" form="create-collection-form" :disabled="saving">
          {{ saving ? "Creating..." : "Create Table" }}
        </Button>
      </div>
    </template>
  </Sheet>
</template>
