<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Plus, Sparkles, Trash2 } from "lucide-vue-next";
import type { CmsPermission, CollectionSchema, CrudAction, FilterRule } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { humanizeName } from "@/lib/utils";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import SegmentedControl from "@/components/ui/SegmentedControl.vue";
import Select from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Switch from "@/components/ui/Switch.vue";
import Textarea from "@/components/ui/Textarea.vue";

interface Props {
  open: boolean;
  policyId: string;
  policyName: string;
  collection: CollectionSchema | null;
  action: CrudAction;
  existing: CmsPermission | null;
}

interface VisualCondition {
  id: string;
  field: string;
  op: string;
  value: string;
}

interface VisualPreset {
  id: string;
  field: string;
  value: string;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [];
}>();

const OPERATOR_OPTIONS = [
  { label: "equals", value: "_eq" },
  { label: "not equals", value: "_neq" },
  { label: "contains", value: "_icontains" },
  { label: "in list (comma)", value: "_in" },
  { label: "not in list", value: "_nin" },
  { label: "greater than", value: "_gt" },
  { label: "less than", value: "_lt" },
  { label: "is null", value: "_null" },
  { label: "is not null", value: "_nnull" },
];

const NO_VALUE_OPS = new Set(["_null", "_nnull"]);
const DYNAMIC_VARS = ["$CURRENT_USER", "$CURRENT_TENANT", "$CURRENT_ROLE", "$NOW"];

const mode = ref<"none" | "full" | "custom">("none");
const editorMode = ref<"visual" | "json">("visual");
const allFields = ref(true);
const selectedFields = ref<string[]>([]);

// Visual builder state
const filterCombinator = ref<"_and" | "_or">("_and");
const filterRows = ref<VisualCondition[]>([]);
const validationCombinator = ref<"_and" | "_or">("_and");
const validationRows = ref<VisualCondition[]>([]);
const presetRows = ref<VisualPreset[]>([]);

// Raw JSON state (synced with visual builder or edited directly)
const permissionsJson = ref("");
const validationJson = ref("");
const presetsJson = ref("");

const saving = ref(false);
const errorMessage = ref<string | null>(null);

const showWriteFields = computed(() => props.action === "create" || props.action === "update");

const fieldOptions = computed(() =>
  (props.collection?.fields ?? []).map((f) => ({
    label: `${humanizeName(f.name)} (${f.name})`,
    value: f.name,
  }))
);

const fieldMetaMap = computed(() => {
  const map = new Map<string, CollectionSchema["fields"][number]>();
  for (const f of props.collection?.fields ?? []) {
    map.set(f.name, f);
  }
  return map;
});

const ownerFieldName = computed(() => {
  const names = (props.collection?.fields ?? []).map((f) => f.name);
  return names.find((n) => ["user_id", "owner_id", "created_by", "author_id"].includes(n)) ?? null;
});

const hasStatusField = computed(() => fieldMetaMap.value.has("status"));
const hasTenantField = computed(() => fieldMetaMap.value.has("tenant_id"));

function parseFlatRule(
  rule: FilterRule | null | undefined
): { combinator: "_and" | "_or"; rows: VisualCondition[] } | null {
  if (!rule || Object.keys(rule).length === 0) {
    return { combinator: "_and", rows: [] };
  }

  let combinator: "_and" | "_or" = "_and";
  let entries: Record<string, unknown>[] = [];

  if (Array.isArray(rule._and) && Object.keys(rule).length === 1) {
    combinator = "_and";
    entries = rule._and as Record<string, unknown>[];
  } else if (Array.isArray(rule._or) && Object.keys(rule).length === 1) {
    combinator = "_or";
    entries = rule._or as Record<string, unknown>[];
  } else {
    entries = Object.entries(rule).map(([k, v]) => ({ [k]: v }));
  }

  const rows: VisualCondition[] = [];
  for (const item of entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const keys = Object.keys(item);
    if (keys.length !== 1) return null;
    const field = keys[0]!;
    if (field === "_and" || field === "_or") return null;
    const opObj = item[field];
    if (!opObj || typeof opObj !== "object" || Array.isArray(opObj)) return null;
    const opKeys = Object.keys(opObj as Record<string, unknown>);
    if (opKeys.length !== 1) return null;
    const op = opKeys[0]!;
    if (!OPERATOR_OPTIONS.some((o) => o.value === op)) return null;
    const rawVal = (opObj as Record<string, unknown>)[op];
    const value = Array.isArray(rawVal)
      ? rawVal.map(String).join(", ")
      : rawVal === null || rawVal === undefined
        ? ""
        : String(rawVal);
    rows.push({ id: crypto.randomUUID(), field, op, value });
  }

  return { combinator, rows };
}

function buildRuleFromRows(
  rows: VisualCondition[],
  combinator: "_and" | "_or"
): FilterRule | null {
  const valid = rows.filter((r) => r.field && r.op);
  if (valid.length === 0) return null;

  const clauses = valid.map((r) => {
    let val: unknown = r.value;
    if (NO_VALUE_OPS.has(r.op)) {
      val = true;
    } else if (r.op === "_in" || r.op === "_nin") {
      val = r.value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return { [r.field]: { [r.op]: val } };
  });

  if (clauses.length === 1) return clauses[0]!;
  return { [combinator]: clauses };
}

function buildPresetsFromRows(rows: VisualPreset[]): Record<string, unknown> | null {
  const valid = rows.filter((r) => r.field);
  if (valid.length === 0) return null;
  const out: Record<string, unknown> = {};
  for (const r of valid) {
    out[r.field] = r.value;
  }
  return out;
}

function syncVisualToJson() {
  const p = buildRuleFromRows(filterRows.value, filterCombinator.value);
  permissionsJson.value = p ? JSON.stringify(p, null, 2) : "";

  const v = buildRuleFromRows(validationRows.value, validationCombinator.value);
  validationJson.value = v ? JSON.stringify(v, null, 2) : "";

  const pr = buildPresetsFromRows(presetRows.value);
  presetsJson.value = pr ? JSON.stringify(pr, null, 2) : "";
}

function switchEditorMode(next: "visual" | "json") {
  if (next === editorMode.value) return;
  errorMessage.value = null;

  if (next === "json") {
    syncVisualToJson();
    editorMode.value = "json";
    return;
  }

  // Attempting to switch JSON -> Visual
  try {
    const pObj = parseOptionalObject(permissionsJson.value, "Row Filter") as FilterRule | null;
    const vObj = parseOptionalObject(validationJson.value, "Write Validation") as FilterRule | null;
    const prObj = parseOptionalObject(presetsJson.value, "Field Presets");

    const parsedP = parseFlatRule(pObj);
    const parsedV = parseFlatRule(vObj);
    if (!parsedP || !parsedV) {
      errorMessage.value =
        "This rule uses nested JSON conditions that require JSON mode to edit.";
      return;
    }

    filterCombinator.value = parsedP.combinator;
    filterRows.value = parsedP.rows;
    validationCombinator.value = parsedV.combinator;
    validationRows.value = parsedV.rows;
    presetRows.value = prObj
      ? Object.entries(prObj).map(([field, val]) => ({
          id: crypto.randomUUID(),
          field,
          value: val === null || val === undefined ? "" : String(val),
        }))
      : [];
    editorMode.value = "visual";
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : "Invalid JSON.";
  }
}

watch(
  () => [props.open, props.policyId, props.collection?.collection, props.action, props.existing],
  () => {
    if (!props.open || !props.collection) return;
    errorMessage.value = null;

    if (!props.existing) {
      mode.value = "none";
      editorMode.value = "visual";
      allFields.value = true;
      selectedFields.value = props.collection.fields.map((f) => f.name);
      filterCombinator.value = "_and";
      filterRows.value = [];
      validationCombinator.value = "_and";
      validationRows.value = [];
      presetRows.value = [];
      permissionsJson.value = "";
      validationJson.value = "";
      presetsJson.value = "";
      return;
    }

    const hasCustomFields =
      Array.isArray(props.existing.fields) && !props.existing.fields.includes("*");
    const hasFilter = Boolean(
      props.existing.permissions && Object.keys(props.existing.permissions).length > 0
    );
    const hasValidation = Boolean(
      props.existing.validation && Object.keys(props.existing.validation).length > 0
    );
    const hasPresets = Boolean(
      props.existing.presets && Object.keys(props.existing.presets).length > 0
    );

    mode.value = hasCustomFields || hasFilter || hasValidation || hasPresets ? "custom" : "full";
    allFields.value = !hasCustomFields;
    selectedFields.value = hasCustomFields
      ? [...(props.existing.fields ?? [])]
      : props.collection.fields.map((f) => f.name);

    permissionsJson.value = hasFilter ? JSON.stringify(props.existing.permissions, null, 2) : "";
    validationJson.value = hasValidation ? JSON.stringify(props.existing.validation, null, 2) : "";
    presetsJson.value = hasPresets ? JSON.stringify(props.existing.presets, null, 2) : "";

    const parsedP = parseFlatRule(props.existing.permissions);
    const parsedV = parseFlatRule(props.existing.validation);
    if (parsedP && parsedV) {
      filterCombinator.value = parsedP.combinator;
      filterRows.value = parsedP.rows;
      validationCombinator.value = parsedV.combinator;
      validationRows.value = parsedV.rows;
      presetRows.value = hasPresets
        ? Object.entries(props.existing.presets ?? {}).map(([field, val]) => ({
            id: crypto.randomUUID(),
            field,
            value: val === null || val === undefined ? "" : String(val),
          }))
        : [];
      editorMode.value = "visual";
    } else {
      editorMode.value = "json";
    }
  },
  { immediate: true }
);

function toggleField(name: string) {
  if (selectedFields.value.includes(name)) {
    selectedFields.value = selectedFields.value.filter((f) => f !== name);
  } else {
    selectedFields.value = [...selectedFields.value, name];
  }
}

function addCondition(target: "filter" | "validation") {
  const defaultField = props.collection?.fields[0]?.name ?? "";
  const row: VisualCondition = {
    id: crypto.randomUUID(),
    field: defaultField,
    op: "_eq",
    value: "",
  };
  if (target === "filter") filterRows.value.push(row);
  else validationRows.value.push(row);
}

function removeCondition(target: "filter" | "validation", id: string) {
  if (target === "filter") {
    filterRows.value = filterRows.value.filter((r) => r.id !== id);
  } else {
    validationRows.value = validationRows.value.filter((r) => r.id !== id);
  }
}

function addPreset() {
  const defaultField = props.collection?.fields[0]?.name ?? "";
  presetRows.value.push({
    id: crypto.randomUUID(),
    field: defaultField,
    value: "",
  });
}

function removePreset(id: string) {
  presetRows.value = presetRows.value.filter((r) => r.id !== id);
}

function applyQuickTemplate(kind: "published" | "owner" | "tenant" | "draft_preset") {
  editorMode.value = "visual";
  if (kind === "published") {
    filterRows.value = [
      { id: crypto.randomUUID(), field: "status", op: "_eq", value: "published" },
    ];
  } else if (kind === "owner" && ownerFieldName.value) {
    filterRows.value = [
      { id: crypto.randomUUID(), field: ownerFieldName.value, op: "_eq", value: "$CURRENT_USER" },
    ];
  } else if (kind === "tenant") {
    filterRows.value = [
      { id: crypto.randomUUID(), field: "tenant_id", op: "_eq", value: "$CURRENT_TENANT" },
    ];
  } else if (kind === "draft_preset") {
    presetRows.value = [{ id: crypto.randomUUID(), field: "status", value: "draft" }];
  }
  syncVisualToJson();
}

const ruleSummary = computed(() => {
  if (!props.collection) return "";
  const fieldPart = allFields.value
    ? "all fields"
    : `${selectedFields.value.length} of ${props.collection.fields.length} fields`;

  if (editorMode.value === "json") {
    return `Can ${props.action} ${fieldPart} on ${props.collection.collection} using custom JSON rules.`;
  }

  const activeFilters = filterRows.value.filter((r) => r.field);
  if (activeFilters.length === 0) {
    return `Can ${props.action} ${fieldPart} across all rows of ${props.collection.collection}.`;
  }

  const joiner = filterCombinator.value === "_and" ? " AND " : " OR ";
  const parts = activeFilters.map((r) => {
    const opLabel = OPERATOR_OPTIONS.find((o) => o.value === r.op)?.label ?? r.op;
    return NO_VALUE_OPS.has(r.op)
      ? `${r.field} ${opLabel}`
      : `${r.field} ${opLabel} "${r.value || "…"}"`;
  });

  return `Can ${props.action} ${fieldPart} where ${parts.join(joiner)}.`;
});

function parseOptionalObject(raw: string, label: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

async function handleSave() {
  if (!props.collection) return;
  saving.value = true;
  errorMessage.value = null;

  try {
    if (mode.value === "none") {
      await apiFetch("/api/permissions/upsert", {
        method: "PUT",
        body: JSON.stringify({
          policy_id: props.policyId,
          collection: props.collection.collection,
          action: props.action,
          enabled: false,
        }),
      });
    } else if (mode.value === "full") {
      await apiFetch("/api/permissions/upsert", {
        method: "PUT",
        body: JSON.stringify({
          policy_id: props.policyId,
          collection: props.collection.collection,
          action: props.action,
          enabled: true,
          fields: ["*"],
          permissions: null,
          validation: null,
          presets: null,
        }),
      });
    } else {
      if (editorMode.value === "visual") {
        syncVisualToJson();
      }
      const permissions = parseOptionalObject(permissionsJson.value, "Row Filter");
      const validation = showWriteFields.value
        ? parseOptionalObject(validationJson.value, "Write Validation")
        : null;
      const presets = showWriteFields.value
        ? parseOptionalObject(presetsJson.value, "Field Presets")
        : null;

      await apiFetch("/api/permissions/upsert", {
        method: "PUT",
        body: JSON.stringify({
          policy_id: props.policyId,
          collection: props.collection.collection,
          action: props.action,
          enabled: true,
          fields: allFields.value ? ["*"] : selectedFields.value,
          permissions,
          validation,
          presets,
        }),
      });
    }

    emit("update:open", false);
    emit("saved");
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to save permission rule.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Sheet
    :open="props.open"
    :title="
      props.collection
        ? `${props.action.toUpperCase()} · ${props.collection.collection}`
        : 'Edit Permission'
    "
    :description="`Policy: ${props.policyName}`"
    @update:open="(val) => emit('update:open', val)"
  >
    <div v-if="props.collection" class="space-y-5">
      <Alert v-if="errorMessage" variant="negative">{{ errorMessage }}</Alert>

      <!-- Access Mode -->
      <div class="space-y-2">
        <Label>Access level</Label>
        <SegmentedControl
          :model-value="mode"
          class="grid w-full grid-cols-3"
          aria-label="Access level"
          :options="[
            { value: 'none', label: 'No access' },
            { value: 'full', label: 'Full access' },
            { value: 'custom', label: 'Custom rule' },
          ]"
          @update:model-value="(val) => (mode = val as 'none' | 'full' | 'custom')"
        />
      </div>

      <div v-if="mode === 'none'" class="rounded-[8px] border border-rule bg-subtle p-4 text-xs text-muted">
        This policy grants no <span class="font-mono text-ink">{{ props.action }}</span> access on
        <span class="font-mono text-ink">{{ props.collection.collection }}</span>.
      </div>

      <div
        v-else-if="mode === 'full'"
        class="rounded-[8px] border border-positive-border bg-positive-bg p-4 text-xs text-positive-ink"
      >
        Full unrestricted <span class="font-mono">{{ props.action }}</span> access on all fields and rows of
        <span class="font-mono">{{ props.collection.collection }}</span>.
      </div>

      <template v-else>
        <!-- Plain-English Summary -->
        <div class="rounded-[6px] border border-rule bg-subtle px-3 py-2.5 text-xs leading-relaxed text-ink">
          {{ ruleSummary }}
        </div>

        <!-- Quick Templates + Visual/JSON Toggle -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <Sparkles class="h-3.5 w-3.5 text-accent" />
            <button
              v-if="hasStatusField"
              type="button"
              class="rounded-[4px] border border-line bg-surface px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-control hover:text-ink cursor-pointer"
              @click="applyQuickTemplate('published')"
            >
              Published only
            </button>
            <button
              v-if="ownerFieldName"
              type="button"
              class="rounded-[4px] border border-line bg-surface px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-control hover:text-ink cursor-pointer"
              @click="applyQuickTemplate('owner')"
            >
              Own records
            </button>
            <button
              v-if="hasTenantField"
              type="button"
              class="rounded-[4px] border border-line bg-surface px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-control hover:text-ink cursor-pointer"
              @click="applyQuickTemplate('tenant')"
            >
              Same tenant
            </button>
            <button
              v-if="showWriteFields && hasStatusField"
              type="button"
              class="rounded-[4px] border border-line bg-surface px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-control hover:text-ink cursor-pointer"
              @click="applyQuickTemplate('draft_preset')"
            >
              Force draft
            </button>
          </div>

          <SegmentedControl
            :model-value="editorMode"
            size="sm"
            aria-label="Rule editor mode"
            :options="[
              { value: 'visual', label: 'Visual' },
              { value: 'json', label: 'JSON' },
            ]"
            @update:model-value="(val) => switchEditorMode(val as 'visual' | 'json')"
          />
        </div>

        <!-- Field Allowlist -->
        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <Label>Allowed fields</Label>
              <Badge v-if="!allFields" variant="neutral" class="tabular-nums text-[10px]">
                {{ selectedFields.length }} / {{ props.collection.fields.length }}
              </Badge>
            </div>
            <label class="flex items-center gap-2 text-xs text-muted cursor-pointer">
              <Switch v-model="allFields" />
              <span>All fields (*)</span>
            </label>
          </div>

          <div v-if="!allFields" class="space-y-1.5">
            <div class="flex items-center gap-2 text-[11px]">
              <button
                type="button"
                class="text-muted hover:text-ink cursor-pointer"
                @click="selectedFields = props.collection.fields.map((f) => f.name)"
              >
                Select all
              </button>
              <span class="text-control">·</span>
              <button
                type="button"
                class="text-muted hover:text-ink cursor-pointer"
                @click="selectedFields = []"
              >
                Clear
              </button>
            </div>
            <div
              class="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto rounded-[6px] border border-line bg-subtle p-2"
            >
              <label
                v-for="field in props.collection.fields"
                :key="field.name"
                class="flex items-center gap-2 rounded-[4px] px-1.5 py-1 text-xs text-ink hover:bg-surface cursor-pointer"
              >
                <Checkbox
                  :model-value="selectedFields.includes(field.name)"
                  :aria-label="`Allow field ${field.name}`"
                  @update:model-value="toggleField(field.name)"
                />
                <span class="truncate font-mono text-[11.5px]">{{ field.name }}</span>
              </label>
            </div>
          </div>
        </div>

        <!-- VISUAL BUILDER -->
        <template v-if="editorMode === 'visual'">
          <!-- Row Filter Conditions -->
          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <Label>Row filter conditions</Label>
              <SegmentedControl
                v-if="filterRows.length > 1"
                :model-value="filterCombinator"
                size="sm"
                aria-label="Filter match mode"
                :options="[
                  { value: '_and', label: 'Match ALL' },
                  { value: '_or', label: 'Match ANY' },
                ]"
                @update:model-value="(val) => (filterCombinator = val as '_and' | '_or')"
              />
            </div>

            <div v-if="filterRows.length === 0" class="rounded-[6px] border border-dashed border-line px-3 py-3 text-center text-xs text-faint">
              No row restrictions — applies to all rows in {{ props.collection.collection }}.
            </div>

            <div v-else class="space-y-2">
              <div
                v-for="row in filterRows"
                :key="row.id"
                class="space-y-1.5 rounded-[6px] border border-line bg-subtle p-2.5"
              >
                <div class="grid grid-cols-[1fr_130px_auto] items-center gap-1.5">
                  <Select
                    aria-label="Condition field"
                    :model-value="row.field"
                    :options="fieldOptions"
                    @update:model-value="(val) => val && (row.field = val)"
                  />
                  <Select
                    aria-label="Condition operator"
                    :model-value="row.op"
                    :options="OPERATOR_OPTIONS"
                    @update:model-value="(val) => val && (row.op = val)"
                  />
                  <button
                    type="button"
                    aria-label="Remove condition"
                    class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-negative-bg hover:text-negative"
                    @click="removeCondition('filter', row.id)"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>

                <template v-if="!NO_VALUE_OPS.has(row.op)">
                  <Select
                    v-if="fieldMetaMap.get(row.field)?.choices?.length && (row.op === '_eq' || row.op === '_neq')"
                    aria-label="Condition value"
                    :model-value="row.value"
                    :options="
                      (fieldMetaMap.get(row.field)?.choices ?? []).map((c) => ({
                        label: c.text,
                        value: c.value,
                      }))
                    "
                    placeholder="Select value..."
                    @update:model-value="(val) => (row.value = val ?? '')"
                  />
                  <Input
                    v-else
                    v-model="row.value"
                    :placeholder="
                      row.op === '_in' || row.op === '_nin'
                        ? 'draft, published'
                        : 'Value or $CURRENT_USER'
                    "
                    class="font-mono text-xs"
                  />
                  <div class="flex flex-wrap items-center gap-1">
                    <span class="text-[10px] text-faint">Variables:</span>
                    <button
                      v-for="v in DYNAMIC_VARS"
                      :key="v"
                      type="button"
                      class="rounded-[4px] border border-rule bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted hover:border-control hover:text-ink cursor-pointer"
                      @click="row.value = v"
                    >
                      {{ v }}
                    </button>
                  </div>
                </template>
              </div>
            </div>

            <Button variant="outline" size="sm" @click="addCondition('filter')">
              <Plus class="h-3.5 w-3.5" />
              <span>Add row condition</span>
            </Button>
          </div>

          <!-- Write Validation + Field Presets -->
          <template v-if="showWriteFields">
            <div class="space-y-2 border-t border-rule pt-4">
              <div class="flex items-center justify-between gap-2">
                <Label>Write validation rules</Label>
                <SegmentedControl
                  v-if="validationRows.length > 1"
                  :model-value="validationCombinator"
                  size="sm"
                  aria-label="Validation match mode"
                  :options="[
                    { value: '_and', label: 'Match ALL' },
                    { value: '_or', label: 'Match ANY' },
                  ]"
                  @update:model-value="(val) => (validationCombinator = val as '_and' | '_or')"
                />
              </div>

              <div v-if="validationRows.length > 0" class="space-y-2">
                <div
                  v-for="row in validationRows"
                  :key="row.id"
                  class="space-y-1.5 rounded-[6px] border border-line bg-subtle p-2.5"
                >
                  <div class="grid grid-cols-[1fr_130px_auto] items-center gap-1.5">
                    <Select
                      aria-label="Validation field"
                      :model-value="row.field"
                      :options="fieldOptions"
                      @update:model-value="(val) => val && (row.field = val)"
                    />
                    <Select
                      aria-label="Validation operator"
                      :model-value="row.op"
                      :options="OPERATOR_OPTIONS"
                      @update:model-value="(val) => val && (row.op = val)"
                    />
                    <button
                      type="button"
                      aria-label="Remove validation"
                      class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-negative-bg hover:text-negative"
                      @click="removeCondition('validation', row.id)"
                    >
                      <Trash2 class="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <Input
                    v-if="!NO_VALUE_OPS.has(row.op)"
                    v-model="row.value"
                    placeholder="Expected value..."
                    class="font-mono text-xs"
                  />
                </div>
              </div>

              <Button variant="outline" size="sm" @click="addCondition('validation')">
                <Plus class="h-3.5 w-3.5" />
                <span>Add validation rule</span>
              </Button>
            </div>

            <div class="space-y-2 border-t border-rule pt-4">
              <Label>Auto-applied field presets</Label>
              <div v-if="presetRows.length > 0" class="space-y-2">
                <div
                  v-for="row in presetRows"
                  :key="row.id"
                  class="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5 rounded-[6px] border border-line bg-subtle p-2"
                >
                  <Select
                    aria-label="Preset field"
                    :model-value="row.field"
                    :options="fieldOptions"
                    @update:model-value="(val) => val && (row.field = val)"
                  />
                  <Input
                    v-model="row.value"
                    placeholder="Value or $CURRENT_USER"
                    class="font-mono text-xs"
                  />
                  <button
                    type="button"
                    aria-label="Remove preset"
                    class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-negative-bg hover:text-negative"
                    @click="removePreset(row.id)"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <Button variant="outline" size="sm" @click="addPreset">
                <Plus class="h-3.5 w-3.5" />
                <span>Add field preset</span>
              </Button>
            </div>
          </template>
        </template>

        <!-- RAW JSON MODE -->
        <template v-else>
          <div class="space-y-1.5">
            <Label>Row filter (JSON AST)</Label>
            <Textarea
              v-model="permissionsJson"
              :rows="4"
              placeholder='{ "status": { "_eq": "published" } }'
              class="font-mono text-xs"
            />
            <p class="text-[11px] text-faint">
              Injected into SQL <code class="text-ink">WHERE</code> clauses. Leave blank for all rows.
            </p>
          </div>

          <template v-if="showWriteFields">
            <div class="space-y-1.5">
              <Label>Write validation (JSON AST)</Label>
              <Textarea
                v-model="validationJson"
                :rows="3"
                placeholder='{ "status": { "_in": ["draft", "published"] } }'
                class="font-mono text-xs"
              />
            </div>

            <div class="space-y-1.5">
              <Label>Field presets (JSON)</Label>
              <Textarea
                v-model="presetsJson"
                :rows="3"
                placeholder='{ "status": "draft" }'
                class="font-mono text-xs"
              />
            </div>
          </template>
        </template>
      </template>
    </div>

    <template #footer>
      <div class="flex items-center justify-end gap-2">
        <Button variant="outline" @click="emit('update:open', false)">Cancel</Button>
        <Button :disabled="saving" @click="handleSave">
          {{ saving ? "Saving..." : "Save Rule" }}
        </Button>
      </div>
    </template>
  </Sheet>
</template>
