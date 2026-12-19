<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { Trash2 } from "lucide-vue-next";
import type {
  CollectionSchema,
  FieldDisplayType,
  FieldInterfaceType,
  FieldMeta,
  FieldValidation,
  SupportedSqlType,
} from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Select from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Switch from "@/components/ui/Switch.vue";

interface Props {
  open: boolean;
  collection: CollectionSchema | null;
  field: FieldMeta | null;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [sql: string[]];
}>();

const schemaStore = useSchemaStore();

const form = reactive({
  field: "",
  sqlType: "TEXT" as SupportedSqlType,
  nullable: true,
  isUnique: false,
  defaultValue: "",
  choicesCsv: "",
  hasFk: false,
  fkTable: "",
  fkOnDelete: "SET NULL" as "CASCADE" | "SET NULL" | "RESTRICT" | "NO ACTION",
  interfaceType: "" as FieldInterfaceType | "",
  displayType: "" as FieldDisplayType | "",
  note: "",
  readonly: false,
  hidden: false,
  required: false,
  valFormat: "" as "" | "email" | "url" | "uuid",
  valMinLength: "",
  valMaxLength: "",
  valMin: "",
  valMax: "",
  valPattern: "",
});

const saving = ref(false);
const confirmDrop = ref(false);
const errorMessage = ref<string | null>(null);

const isEdit = computed(() => Boolean(props.field));
const isPk = computed(() => Boolean(props.field?.isPrimaryKey));

const fkTargetOptions = computed(() =>
  schemaStore.userCollections.value
    .filter((c) => c.collection !== props.collection?.collection)
    .map((c) => ({ label: `${c.collection} (${c.primaryKey ?? "id"})`, value: c.collection }))
);

function mapSqlType(raw: string): SupportedSqlType {
  const upper = raw.toUpperCase();
  if (upper.includes("INT")) return "INTEGER";
  if (upper.includes("REAL") || upper.includes("FLOA") || upper.includes("DOUB")) return "REAL";
  if (upper.includes("BOOL")) return "BOOLEAN";
  return "TEXT";
}

watch(
  () => [props.open, props.collection?.collection, props.field?.name],
  () => {
    if (!props.open || !props.collection) return;
    errorMessage.value = null;
    confirmDrop.value = false;

    if (props.field) {
      form.field = props.field.name;
      form.sqlType = mapSqlType(props.field.sqlType);
      form.nullable = props.field.nullable;
      form.isUnique = props.field.isUnique;
      form.defaultValue = props.field.defaultValue ?? "";
      form.choicesCsv = props.field.choices?.map((c) => c.value).join(", ") ?? "";

      const rel = props.collection.relations.find((r) => r.manyField === props.field!.name);
      form.hasFk = Boolean(rel);
      form.fkTable = rel?.oneCollection ?? fkTargetOptions.value[0]?.value ?? "";
      form.fkOnDelete = (rel?.onDelete as typeof form.fkOnDelete) || "SET NULL";

      form.interfaceType = props.field.interface;
      form.displayType = (props.field.display as FieldDisplayType | null) || "";
      form.note = props.field.note ?? "";
      form.readonly = props.field.readonly;
      form.hidden = props.field.hidden;
      form.required = props.field.required;
      form.valFormat = props.field.validation?.format ?? "";
      form.valMinLength =
        props.field.validation?.minLength !== undefined ? String(props.field.validation.minLength) : "";
      form.valMaxLength =
        props.field.validation?.maxLength !== undefined ? String(props.field.validation.maxLength) : "";
      form.valMin =
        props.field.validation?.min !== undefined ? String(props.field.validation.min) : "";
      form.valMax =
        props.field.validation?.max !== undefined ? String(props.field.validation.max) : "";
      form.valPattern = props.field.validation?.pattern ?? "";
    } else {
      form.field = "";
      form.sqlType = "TEXT";
      form.nullable = true;
      form.isUnique = false;
      form.defaultValue = "";
      form.choicesCsv = "";
      form.hasFk = false;
      form.fkTable = fkTargetOptions.value[0]?.value ?? "";
      form.fkOnDelete = "SET NULL";
      form.interfaceType = "";
      form.displayType = "";
      form.note = "";
      form.readonly = false;
      form.hidden = false;
      form.required = false;
      form.valFormat = "";
      form.valMinLength = "";
      form.valMaxLength = "";
      form.valMin = "";
      form.valMax = "";
      form.valPattern = "";
    }
  },
  { immediate: true }
);

async function handleSave() {
  if (!props.collection) return;
  saving.value = true;
  errorMessage.value = null;

  try {
    const choices = form.choicesCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const foreignKey =
      form.hasFk && form.fkTable
        ? { table: form.fkTable, onDelete: form.fkOnDelete }
        : null;

    const validationObj: FieldValidation = {};
    if (form.valFormat) validationObj.format = form.valFormat;
    if (form.valMinLength.trim() !== "") {
      const n = Number.parseInt(form.valMinLength, 10);
      if (Number.isFinite(n) && n >= 0) validationObj.minLength = n;
    }
    if (form.valMaxLength.trim() !== "") {
      const n = Number.parseInt(form.valMaxLength, 10);
      if (Number.isFinite(n) && n >= 0) validationObj.maxLength = n;
    }
    if (form.valMin.trim() !== "") {
      const n = Number(form.valMin);
      if (Number.isFinite(n)) validationObj.min = n;
    }
    if (form.valMax.trim() !== "") {
      const n = Number(form.valMax);
      if (Number.isFinite(n)) validationObj.max = n;
    }
    if (form.valPattern.trim()) {
      validationObj.pattern = form.valPattern.trim();
    }
    const validation = Object.keys(validationObj).length > 0 ? validationObj : null;

    let sql: string[] = [];

    if (isEdit.value && props.field) {
      const payload: Record<string, unknown> = {
        interface: form.interfaceType || null,
        display: form.displayType || null,
        note: form.note.trim() || null,
        readonly: form.readonly,
        hidden: form.hidden,
        required: form.required,
        validation,
      };
      if (!isPk.value) {
        if (form.field.trim() !== props.field.name) {
          payload.newName = form.field.trim();
        }
        payload.sqlType = form.sqlType;
        payload.nullable = form.nullable;
        payload.isUnique = form.isUnique;
        payload.defaultValue = form.defaultValue.trim() || null;
        payload.choices = choices.length > 0 ? choices : null;
        payload.foreignKey = foreignKey;
      }

      const res = await apiFetch<{ sql: string[] }>(
        `/api/fields/${props.collection.collection}/${props.field.name}`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        }
      );
      sql = res.sql;
    } else {
      const res = await apiFetch<{ sql: string[] }>(
        `/api/fields/${props.collection.collection}`,
        {
          method: "POST",
          body: JSON.stringify({
            field: form.field.trim(),
            sqlType: form.sqlType,
            nullable: form.nullable,
            isUnique: form.isUnique,
            defaultValue: form.defaultValue.trim() || null,
            choices: choices.length > 0 ? choices : undefined,
            foreignKey,
            interface: form.interfaceType || null,
            display: form.displayType || null,
            note: form.note.trim() || null,
            readonly: form.readonly,
            hidden: form.hidden,
            required: form.required,
            validation,
          }),
        }
      );
      sql = res.sql;
    }

    await schemaStore.fetchSchema(true);
    emit("update:open", false);
    emit("saved", sql);
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save field.";
  } finally {
    saving.value = false;
  }
}

async function handleDrop() {
  if (!props.collection || !props.field || isPk.value) return;
  saving.value = true;
  errorMessage.value = null;
  try {
    const res = await apiFetch<{ data: { sql: string[] } }>(
      `/api/fields/${props.collection.collection}/${props.field.name}`,
      { method: "DELETE" }
    );
    await schemaStore.fetchSchema(true);
    emit("update:open", false);
    emit("saved", res.data.sql);
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to drop field.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Sheet
    :open="props.open"
    :title="
      isEdit && props.field
        ? `Edit Field · ${props.collection?.collection}.${props.field.name}`
        : `Add Field · ${props.collection?.collection}`
    "
    description="Structural edits run live D1 DDL or an atomic table rebuild."
    @update:open="(val) => emit('update:open', val)"
  >
    <form id="field-editor-form" class="space-y-4" @submit.prevent="handleSave">
      <div
        v-if="errorMessage"
        class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
      >
        {{ errorMessage }}
      </div>

      <div v-if="isPk" class="rounded-[6px] border border-accent-border bg-accent-soft px-3 py-2 text-xs text-accent-ink">
        Primary key columns cannot be renamed or altered structurally, but you can customize display metadata below.
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1.5">
          <Label>Column name</Label>
          <Input
            v-model="form.field"
            :readonly="isPk"
            placeholder="subtitle"
            class="font-mono"
            required
          />
        </div>

        <div class="space-y-1.5">
          <Label>SQLite type</Label>
          <Select
            v-model="form.sqlType"
            :disabled="isPk"
            :options="[
              { label: 'TEXT', value: 'TEXT' },
              { label: 'INTEGER', value: 'INTEGER' },
              { label: 'REAL', value: 'REAL' },
              { label: 'BOOLEAN', value: 'BOOLEAN' },
            ]"
          />
        </div>
      </div>

      <div v-if="!isPk" class="space-y-3 rounded-[8px] border border-line bg-subtle p-3">
        <div class="flex items-center justify-between text-xs">
          <span class="text-ink">Nullable</span>
          <Switch v-model="form.nullable" />
        </div>
        <div class="flex items-center justify-between text-xs">
          <span class="text-ink">Unique constraint</span>
          <Switch v-model="form.isUnique" />
        </div>
        <div class="space-y-1">
          <Label>Default value</Label>
          <Input
            v-model="form.defaultValue"
            placeholder="e.g. draft, 0, (datetime('now'))"
            class="font-mono"
          />
        </div>
        <div class="space-y-1">
          <Label>Enum choices (comma-separated CHECK constraint)</Label>
          <Input v-model="form.choicesCsv" placeholder="draft, published, archived" />
        </div>
      </div>

      <!-- Foreign Key Relation -->
      <div
        v-if="!isPk && fkTargetOptions.length > 0"
        class="space-y-2.5 rounded-[8px] border border-line bg-subtle p-3"
      >
        <div class="flex items-center justify-between text-xs">
          <span class="font-medium text-ink">Foreign key relation (M2O)</span>
          <Switch v-model="form.hasFk" />
        </div>

        <div v-if="form.hasFk" class="grid grid-cols-2 gap-2.5 pt-1">
          <div class="space-y-1">
            <Label>Target table</Label>
            <Select v-model="form.fkTable" :options="fkTargetOptions" />
          </div>
          <div class="space-y-1">
            <Label>On delete</Label>
            <Select
              v-model="form.fkOnDelete"
              :options="[
                { label: 'SET NULL', value: 'SET NULL' },
                { label: 'CASCADE', value: 'CASCADE' },
                { label: 'RESTRICT', value: 'RESTRICT' },
                { label: 'NO ACTION', value: 'NO ACTION' },
              ]"
            />
          </div>
        </div>
      </div>

      <!-- Studio Presentation Metadata -->
      <div class="space-y-3 border-t border-rule pt-3">
        <div class="flex items-center justify-between">
          <Label>Studio interface</Label>
          <Badge variant="outline" class="text-[10px]">_cms_fields</Badge>
        </div>

        <Select
          v-model="form.interfaceType"
          :nullable="true"
          placeholder="Auto-inferred from SQL type"
          :options="[
            { label: 'Text Input', value: 'input' },
            { label: 'Textarea', value: 'textarea' },
            { label: 'Numeric', value: 'numeric' },
            { label: 'Boolean Toggle', value: 'boolean' },
            { label: 'Select Dropdown', value: 'select-dropdown' },
            { label: 'Datetime', value: 'datetime' },
            { label: 'JSON Editor', value: 'json' },
            { label: 'M2O Relation Picker', value: 'select-dropdown-m2o' },
            { label: 'File Asset (R2)', value: 'file' },
            { label: 'Image Asset (R2)', value: 'file-image' },
          ]"
        />

        <div class="space-y-1.5">
          <Label>Table display</Label>
          <Select
            v-model="form.displayType"
            :nullable="true"
            placeholder="Auto-inferred from field"
            :options="[
              { label: 'Plain Text', value: 'raw' },
              { label: 'Formatted Number', value: 'formatted-value' },
              { label: 'Badge / Status', value: 'badge' },
              { label: 'Boolean Indicator', value: 'boolean' },
              { label: 'Color Swatch', value: 'color' },
              { label: 'Image Thumbnail', value: 'image' },
              { label: 'Date & Time', value: 'datetime' },
              { label: 'Relative Time', value: 'datetime-relative' },
              { label: 'Clickable Link', value: 'link' },
              { label: 'JSON Summary', value: 'json' },
            ]"
          />
        </div>

        <div class="space-y-1.5">
          <Label>Field note</Label>
          <Input v-model="form.note" placeholder="Helpful hint shown in item drawer" />
        </div>

        <div class="flex items-center justify-between text-xs">
          <span class="text-ink">Read-only in Studio</span>
          <Switch v-model="form.readonly" />
        </div>
        <div class="flex items-center justify-between text-xs">
          <span class="text-ink">Hidden from default table view</span>
          <Switch v-model="form.hidden" />
        </div>
        <div v-if="!isPk" class="flex items-center justify-between text-xs">
          <span class="text-ink">Required on create</span>
          <Switch v-model="form.required" />
        </div>
      </div>

      <!-- Field-Level Validation Rules -->
      <div v-if="!isPk" class="space-y-3 rounded-[6px] border border-line bg-subtle p-3">
        <p class="text-[11px] font-semibold uppercase tracking-wide text-faint">
          API Validation Rules
        </p>

        <div class="space-y-1.5">
          <Label>Format</Label>
          <Select
            v-model="form.valFormat"
            :nullable="true"
            placeholder="None"
            :options="[
              { label: 'Email address', value: 'email' },
              { label: 'HTTP(S) URL', value: 'url' },
              { label: 'UUID', value: 'uuid' },
            ]"
          />
        </div>

        <div v-if="form.sqlType === 'TEXT'" class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <Label>Min length</Label>
            <Input v-model="form.valMinLength" type="number" min="0" placeholder="—" />
          </div>
          <div class="space-y-1">
            <Label>Max length</Label>
            <Input v-model="form.valMaxLength" type="number" min="0" placeholder="—" />
          </div>
        </div>

        <div v-if="form.sqlType === 'INTEGER' || form.sqlType === 'REAL'" class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <Label>Min value</Label>
            <Input v-model="form.valMin" type="number" step="any" placeholder="—" />
          </div>
          <div class="space-y-1">
            <Label>Max value</Label>
            <Input v-model="form.valMax" type="number" step="any" placeholder="—" />
          </div>
        </div>

        <div v-if="form.sqlType === 'TEXT'" class="space-y-1">
          <Label>Regex pattern</Label>
          <Input v-model="form.valPattern" placeholder="e.g. ^[a-z0-9-]+$" class="font-mono text-xs" />
        </div>
      </div>

      <!-- Danger Drop Column -->
      <div
        v-if="isEdit && !isPk"
        class="border-t border-rule pt-3"
      >
        <div v-if="!confirmDrop" class="flex items-center justify-between">
          <span class="text-xs text-muted">Remove this column permanently</span>
          <Button variant="outline" size="sm" @click="confirmDrop = true">
            <Trash2 class="h-3.5 w-3.5 text-negative" />
            <span class="text-negative">Drop Column</span>
          </Button>
        </div>
        <div
          v-else
          class="flex items-center justify-between rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2"
        >
          <span class="text-xs font-medium text-negative-ink">Confirm drop {{ props.field?.name }}?</span>
          <div class="flex items-center gap-1.5">
            <Button variant="outline" size="sm" @click="confirmDrop = false">Cancel</Button>
            <Button variant="destructive" size="sm" :disabled="saving" @click="handleDrop">
              Drop
            </Button>
          </div>
        </div>
      </div>
    </form>

    <template #footer>
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="emit('update:open', false)">Cancel</Button>
        <Button type="submit" form="field-editor-form" :disabled="saving">
          {{ saving ? "Applying..." : isEdit ? "Save Field" : "Add Field" }}
        </Button>
      </div>
    </template>
  </Sheet>
</template>
