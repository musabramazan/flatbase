<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import type { CmsFile, CmsRevision, CollectionSchema, FieldMeta, ListItemsResponse } from "@shared/types";
import { apiFetch, ApiError, getAccessToken } from "@/lib/api";
import { sanitizeImageSrc } from "@/lib/display";
import { formatDisplayTemplate, humanizeName } from "@/lib/utils";
import { useSchemaStore } from "@/stores/schema";
import FilePickerModal from "@/components/FilePickerModal.vue";
import MarkdownEditor from "@/components/MarkdownEditor.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Select, { type SelectOption } from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Switch from "@/components/ui/Switch.vue";
import Textarea from "@/components/ui/Textarea.vue";

interface Props {
  open: boolean;
  collection: CollectionSchema;
  item: Record<string, unknown> | null;
  initialValues?: Record<string, unknown> | null;
  /** Optional list of field names to show by default (used by Visual Editor). */
  visibleFields?: string[] | null;
  /** Optional Sheet dock side ("right" | "left") for RTL preview support. */
  drawerSide?: "right" | "left";
  /** Whether to dim the background behind the drawer (default true; false in Visual Editor). */
  dimOverlay?: boolean;
  /** Optional custom title shown in the drawer header. */
  titleOverride?: string | null;
}

interface M2MConfig {
  junctionCollection: string;
  selfFkField: string;
  targetFkField: string;
  targetCollection: string;
  targetPk: string;
  options: Array<{ id: string | number; label: string }>;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [record?: Record<string, unknown>];
}>();

const showAllFields = ref(false);

const schemaStore = useSchemaStore();
const form = reactive<Record<string, unknown>>({});
const m2oOptions = reactive<Record<string, SelectOption[]>>({});
const m2mConfigs = ref<M2MConfig[]>([]);
const m2mSelected = reactive<Record<string, Array<string | number>>>({});
const m2mInitialMap = reactive<Record<string, Map<string, string | number>>>({});

const saving = ref(false);
const errorMessage = ref<string | null>(null);
const itemEtag = ref<string | null>(null);
const conflictDetected = ref(false);

async function fetchLatestWithEtag(populateForm = false) {
  if (!isEdit.value || !props.collection.primaryKey || !props.item) {
    itemEtag.value = null;
    return;
  }
  const pk = props.item[props.collection.primaryKey];
  if (pk === undefined || pk === null) return;
  try {
    const token = getAccessToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(
      `/api/items/${encodeURIComponent(props.collection.collection)}/${encodeURIComponent(String(pk))}`,
      { headers, credentials: "include" }
    );
    const etag = res.headers.get("ETag");
    if (etag) itemEtag.value = etag;
    if (populateForm && res.ok) {
      const json = (await res.json()) as { data?: Record<string, unknown> };
      if (json.data) {
        populateFormFromRecord(json.data);
      }
      conflictDetected.value = false;
      errorMessage.value = null;
    }
  } catch {
    // Non-fatal: fallback to saving without ETag if lookup fails
  }
}

function populateFormFromRecord(record: Record<string, unknown>) {
  for (const field of props.collection.fields) {
    const val = record[field.name];
    if (field.dataType === "boolean") {
      form[field.name] = Boolean(val);
    } else if (
      (field.dataType === "json" || field.interface === "json") &&
      val !== null &&
      val !== undefined &&
      typeof val !== "string"
    ) {
      form[field.name] = JSON.stringify(val, null, 2);
    } else {
      form[field.name] = val ?? null;
    }
  }
}

const drawerTab = ref<"details" | "history">("details");
const revisions = ref<CmsRevision[]>([]);
const loadingRevisions = ref(false);
const restoringRevisionId = ref<string | null>(null);
const expandedRevisionIds = ref<Set<string>>(new Set());

async function loadRevisions() {
  if (!isEdit.value || !props.collection.primaryKey || !props.item) {
    revisions.value = [];
    return;
  }
  const pk = props.item[props.collection.primaryKey];
  if (pk === undefined || pk === null) return;
  loadingRevisions.value = true;
  try {
    const res = await apiFetch<{ data: CmsRevision[] }>(
      `/api/revisions/${props.collection.collection}/${encodeURIComponent(String(pk))}`
    );
    revisions.value = res.data;
  } catch {
    revisions.value = [];
  } finally {
    loadingRevisions.value = false;
  }
}

function switchDrawerTab(tab: "details" | "history") {
  drawerTab.value = tab;
  if (tab === "history") {
    loadRevisions();
  }
}

function toggleRevisionSnapshot(id: string) {
  const next = new Set(expandedRevisionIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  expandedRevisionIds.value = next;
}

async function restoreRevision(rev: CmsRevision) {
  if (restoringRevisionId.value) return;
  restoringRevisionId.value = rev.id;
  errorMessage.value = null;
  try {
    const res = await apiFetch<{ data: Record<string, unknown> }>(
      `/api/revisions/${rev.id}/restore`,
      { method: "POST" }
    );
    for (const field of props.collection.fields) {
      const val = res.data[field.name];
      if (field.dataType === "boolean") {
        form[field.name] = Boolean(val);
      } else {
        form[field.name] = val ?? null;
      }
    }
    drawerTab.value = "details";
    await loadRevisions();
    emit("saved");
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to restore revision.";
  } finally {
    restoringRevisionId.value = null;
  }
}

const filePickerOpen = ref(false);
const filePickerField = ref<string | null>(null);
const filePickerImagesOnly = ref(false);

function openFilePicker(fieldName: string, imagesOnly: boolean) {
  filePickerField.value = fieldName;
  filePickerImagesOnly.value = imagesOnly;
  filePickerOpen.value = true;
}

function onFilePicked(file: CmsFile) {
  if (filePickerField.value) {
    form[filePickerField.value] = file.url;
  }
}

const isEdit = computed(() => Boolean(props.item));

const editableFields = computed<FieldMeta[]>(() =>
  props.collection.fields.filter((f) => {
    if (!isEdit.value && f.isAutoIncrement) return false;
    if (!isEdit.value && f.readonly && (f.name === "created_at" || f.name === "updated_at")) {
      return false;
    }
    return true;
  })
);

const isScoped = computed(
  () =>
    Boolean(props.visibleFields && props.visibleFields.length > 0) &&
    !showAllFields.value
);

const displayedFields = computed<FieldMeta[]>(() => {
  if (!isScoped.value || !props.visibleFields) return editableFields.value;
  const allow = new Set(props.visibleFields);
  const filtered = editableFields.value.filter((f) => allow.has(f.name));
  return filtered.length > 0 ? filtered : editableFields.value;
});

const hiddenFieldCount = computed(() =>
  Math.max(0, editableFields.value.length - displayedFields.value.length)
);

watch(
  () => [props.open, props.visibleFields],
  () => {
    showAllFields.value = false;
  }
);

function parseDefaultValue(field: FieldMeta): unknown {
  if (field.dataType === "boolean") {
    return field.defaultValue === "1" || field.defaultValue === "true";
  }
  if (field.defaultValue === null || field.defaultValue === undefined) {
    return field.nullable ? null : "";
  }
  const raw = field.defaultValue.trim();
  if (raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1);
  }
  if (raw.toLowerCase().includes("datetime(")) {
    return "";
  }
  return raw;
}

async function loadRelationOptions() {
  for (const rel of props.collection.relations) {
    try {
      const res = await apiFetch<ListItemsResponse>(
        `/api/items/${rel.oneCollection}?limit=100`
      );
      const targetCol = schemaStore.getCollection(rel.oneCollection);
      m2oOptions[rel.manyField] = res.data.map((row) => ({
        value: String(row[rel.onePrimaryKey]),
        label: `${formatDisplayTemplate(targetCol?.displayTemplate, row, rel.onePrimaryKey)} (#${String(
          row[rel.onePrimaryKey]
        )})`,
      }));
    } catch {
      m2oOptions[rel.manyField] = [];
    }
  }
}

async function loadM2MRelations() {
  const snapshot = schemaStore.state.snapshot;
  if (!snapshot) {
    m2mConfigs.value = [];
    return;
  }

  // Detect junction tables pointing to this collection and one other user collection
  const incomingRels = snapshot.relations.filter(
    (r) => r.oneCollection === props.collection.collection && !r.manyCollection.startsWith("_cms_")
  );

  const configs: M2MConfig[] = [];
  for (const selfRel of incomingRels) {
    const junctionCol = snapshot.collections[selfRel.manyCollection];
    if (!junctionCol || junctionCol.relations.length !== 2) continue;
    const otherRel = junctionCol.relations.find((r) => r.manyField !== selfRel.manyField);
    if (!otherRel) continue;
    const targetCol = snapshot.collections[otherRel.oneCollection];
    if (!targetCol) continue;

    try {
      const targetRes = await apiFetch<ListItemsResponse>(
        `/api/items/${targetCol.collection}?limit=100`
      );
      const options = targetRes.data.map((row) => ({
        id: row[otherRel.onePrimaryKey] as string | number,
        label: formatDisplayTemplate(targetCol.displayTemplate, row, otherRel.onePrimaryKey),
      }));

      const existingMap = new Map<string, string | number>();
      const selectedIds: Array<string | number> = [];

      if (isEdit.value && props.collection.primaryKey && junctionCol.primaryKey) {
        const selfPk = props.item![props.collection.primaryKey];
        const existingRes = await apiFetch<ListItemsResponse>(
          `/api/items/${junctionCol.collection}?filter_field=${encodeURIComponent(selfRel.manyField)}&filter_value=${encodeURIComponent(String(selfPk))}&limit=100`
        );
        for (const jRow of existingRes.data) {
          const targetId = jRow[otherRel.manyField] as string | number;
          const junctionPk = jRow[junctionCol.primaryKey] as string | number;
          existingMap.set(String(targetId), junctionPk);
          selectedIds.push(targetId);
        }
      }

      m2mInitialMap[junctionCol.collection] = existingMap;
      m2mSelected[junctionCol.collection] = selectedIds;

      configs.push({
        junctionCollection: junctionCol.collection,
        selfFkField: selfRel.manyField,
        targetFkField: otherRel.manyField,
        targetCollection: targetCol.collection,
        targetPk: otherRel.onePrimaryKey,
        options,
      });
    } catch {
      // Skip inaccessible junction tables
    }
  }

  m2mConfigs.value = configs;
}

watch(
  () => [props.open, props.item, props.collection.collection],
  () => {
    if (!props.open) return;
    errorMessage.value = null;
    conflictDetected.value = false;
    itemEtag.value = null;
    drawerTab.value = "details";
    expandedRevisionIds.value = new Set();

    for (const key of Object.keys(form)) {
      delete form[key];
    }

    if (props.item) {
      populateFormFromRecord(props.item);
    } else {
      for (const field of props.collection.fields) {
        if (!field.isAutoIncrement) {
          if (
            props.initialValues &&
            Object.prototype.hasOwnProperty.call(props.initialValues, field.name) &&
            field.name !== "created_at" &&
            field.name !== "updated_at"
          ) {
            form[field.name] = props.initialValues[field.name];
          } else {
            form[field.name] = parseDefaultValue(field);
          }
        }
      }
    }

    loadRelationOptions().catch(() => {});
    loadM2MRelations().catch(() => {});
    if (isEdit.value) {
      loadRevisions().catch(() => {});
      fetchLatestWithEtag(false).catch(() => {});
    } else {
      revisions.value = [];
    }
  },
  { immediate: true }
);

function optionsForField(field: FieldMeta): SelectOption[] {
  if (field.interface === "select-dropdown-m2o") {
    return m2oOptions[field.name] ?? [];
  }
  if (field.choices && field.choices.length > 0) {
    return field.choices.map((c) => ({ label: c.text, value: c.value }));
  }
  return [];
}

function toggleM2mChip(junctionName: string, targetId: string | number) {
  const list = m2mSelected[junctionName] ?? [];
  const strId = String(targetId);
  if (list.some((id) => String(id) === strId)) {
    m2mSelected[junctionName] = list.filter((id) => String(id) !== strId);
  } else {
    m2mSelected[junctionName] = [...list, targetId];
  }
}

function stampNow(fieldName: string) {
  form[fieldName] = new Date().toISOString();
}

function isValidJson(raw: unknown): boolean {
  if (raw === null || raw === undefined || String(raw).trim() === "") return true;
  try {
    JSON.parse(String(raw));
    return true;
  } catch {
    return false;
  }
}

function formatJsonField(fieldName: string) {
  try {
    const parsed = JSON.parse(String(form[fieldName] ?? ""));
    form[fieldName] = JSON.stringify(parsed, null, 2);
  } catch {
    // Ignore invalid JSON during manual format click
  }
}

function buildPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const targetFields = isScoped.value ? displayedFields.value : editableFields.value;
  for (const field of targetFields) {
    if (field.readonly) continue;
    if (isEdit.value && field.isPrimaryKey) continue;
    const val = form[field.name];

    if (!isEdit.value && (val === "" || val === null) && field.defaultValue?.includes("datetime(")) {
      continue;
    }

    if (val === "" && field.nullable) {
      payload[field.name] = null;
    } else if (val === "" && !isEdit.value && field.defaultValue !== null) {
      continue;
    } else {
      payload[field.name] = val;
    }
  }

  if (!isScoped.value) {
    for (const cfg of m2mConfigs.value) {
      const desired = m2mSelected[cfg.junctionCollection] ?? [];
      const initialMap = m2mInitialMap[cfg.junctionCollection] ?? new Map();
      const desiredStrSet = new Set(desired.map(String));

      const toCreate = desired
        .filter((id) => !initialMap.has(String(id)))
        .map((id) => ({ [cfg.targetFkField]: id }));
      const toDelete: Array<string | number> = [];
      for (const [targetIdStr, junctionPk] of initialMap.entries()) {
        if (!desiredStrSet.has(targetIdStr)) {
          toDelete.push(junctionPk);
        }
      }

      if (toCreate.length > 0 || toDelete.length > 0) {
        payload[cfg.junctionCollection] = {
          ...(toCreate.length > 0 ? { create: toCreate } : {}),
          ...(toDelete.length > 0 ? { delete: toDelete } : {}),
        };
      }
    }
  }

  return payload;
}

async function handleSave(forceOverwrite = false) {
  if (saving.value) return;
  saving.value = true;
  errorMessage.value = null;
  conflictDetected.value = false;
  try {
    const payload = buildPayload();
    let savedRecord: Record<string, unknown> | undefined;
    if (isEdit.value && props.collection.primaryKey) {
      const pk = props.item![props.collection.primaryKey];
      const headers: Record<string, string> = {};
      if (!forceOverwrite && itemEtag.value) {
        headers["If-Match"] = itemEtag.value;
      }
      const res = await apiFetch<{ data?: Record<string, unknown> }>(
        `/api/items/${props.collection.collection}/${String(pk)}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify(payload),
        }
      );
      savedRecord = res?.data;
    } else {
      const res = await apiFetch<{ data?: Record<string, unknown> }>(
        `/api/items/${props.collection.collection}`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        }
      );
      savedRecord = res?.data;
    }
    emit("update:open", false);
    emit("saved", savedRecord);
  } catch (err) {
    if (err instanceof ApiError && err.status === 412) {
      conflictDetected.value = true;
      errorMessage.value =
        "This item was modified concurrently by another user or agent. Reload the latest version or force overwrite.";
    } else {
      errorMessage.value =
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Failed to save item.";
    }
  } finally {
    saving.value = false;
  }
}

function onKeydown(event: KeyboardEvent) {
  if (props.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    handleSave();
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Sheet
    :open="props.open"
    :side="props.drawerSide ?? 'right'"
    :dim-overlay="props.dimOverlay ?? true"
    :title="props.titleOverride || (isEdit ? `Edit ${props.collection.collection}` : `New ${props.collection.collection}`)"
    :description="
      isEdit && props.collection.primaryKey
        ? `Primary key #${String(props.item?.[props.collection.primaryKey])}`
        : `Create a new record in ${props.collection.collection}`
    "
    @update:open="(val) => emit('update:open', val)"
  >
    <div
      v-if="isEdit"
      class="mb-4 flex items-center gap-4 border-b border-rule text-xs"
    >
      <button
        type="button"
        @click="switchDrawerTab('details')"
        :class="[
          'relative pb-2 transition-colors cursor-pointer',
          drawerTab === 'details'
            ? 'font-semibold text-ink'
            : 'text-muted hover:text-ink',
        ]"
      >
        <span>Details</span>
        <span
          v-if="drawerTab === 'details'"
          class="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
        />
      </button>
      <button
        type="button"
        @click="switchDrawerTab('history')"
        :class="[
          'relative flex items-center gap-1.5 pb-2 transition-colors cursor-pointer',
          drawerTab === 'history'
            ? 'font-semibold text-ink'
            : 'text-muted hover:text-ink',
        ]"
      >
        <span>History</span>
        <Badge v-if="revisions.length > 0" variant="neutral" class="font-mono text-[10px]">
          {{ revisions.length }}
        </Badge>
        <span
          v-if="drawerTab === 'history'"
          class="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
        />
      </button>
    </div>

    <div v-if="isEdit && drawerTab === 'history'" class="space-y-3">
      <div
        v-if="errorMessage"
        class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
      >
        {{ errorMessage }}
      </div>

      <div v-if="loadingRevisions" class="space-y-2">
        <div v-for="n in 3" :key="n" class="h-16 rounded-[6px] bg-raised/70" />
      </div>

      <div v-else-if="revisions.length === 0" class="py-10 text-center text-xs text-faint">
        No revisions recorded for this record yet. Updates will create versioned snapshots here.
      </div>

      <div v-else class="space-y-2.5">
        <div
          v-for="rev in revisions"
          :key="rev.id"
          class="space-y-2 rounded-[8px] border border-line bg-subtle p-3 text-xs"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Badge variant="outline" class="font-mono text-[10px]">v{{ rev.version }}</Badge>
              <Badge
                :variant="
                  rev.action === 'create'
                    ? 'positive'
                    : rev.action === 'restore'
                      ? 'accent'
                      : 'warning'
                "
                class="font-mono text-[10px]"
              >
                {{ rev.action }}
              </Badge>
              <span class="text-[11px] text-muted">
                {{ rev.actor_email || "System" }}
              </span>
            </div>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                @click="toggleRevisionSnapshot(rev.id)"
                class="text-[11px] font-medium text-muted hover:text-ink cursor-pointer"
              >
                {{ expandedRevisionIds.has(rev.id) ? "Hide JSON" : "Inspect" }}
              </button>
              <Button
                variant="outline"
                size="sm"
                :disabled="Boolean(restoringRevisionId)"
                @click="restoreRevision(rev)"
              >
                {{ restoringRevisionId === rev.id ? "Restoring..." : "Restore" }}
              </Button>
            </div>
          </div>

          <p class="font-mono text-[11px] text-faint">{{ rev.created_at }}</p>

          <p v-if="rev.delta && Object.keys(rev.delta).length > 0" class="text-[11px] text-muted">
            Changed:
            <code class="font-mono text-ink">{{ Object.keys(rev.delta).join(", ") }}</code>
          </p>

          <pre
            v-if="expandedRevisionIds.has(rev.id)"
            class="max-h-48 overflow-auto rounded border border-line bg-surface p-2.5 font-mono text-[10.5px] leading-relaxed text-ink"
          >{{ JSON.stringify(rev.data, null, 2) }}</pre>
        </div>
      </div>
    </div>

    <form v-show="!isEdit || drawerTab === 'details'" id="item-editor-form" class="space-y-4" @submit.prevent="handleSave(false)">
      <div
        v-if="errorMessage"
        class="space-y-2 rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
      >
        <p>{{ errorMessage }}</p>
        <div v-if="conflictDetected" class="flex flex-wrap items-center gap-2 pt-0.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            @click="fetchLatestWithEtag(true)"
          >
            Reload latest
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            @click="handleSave(true)"
          >
            Force overwrite
          </Button>
        </div>
      </div>

      <div v-for="field in displayedFields" :key="field.name" class="space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <Label class="flex items-center gap-1.5">
            <span>{{ field.name }}</span>
            <span v-if="field.required" class="text-accent">*</span>
          </Label>
          <div class="flex items-center gap-1.5">
            <Badge v-if="field.isPrimaryKey" variant="accent" class="text-[10px]">PK</Badge>
            <Badge
              v-else-if="field.interface === 'select-dropdown-m2o'"
              variant="outline"
              class="text-[10px]"
            >
              FK
            </Badge>
            <Badge v-if="field.readonly && !field.isPrimaryKey" variant="neutral" class="text-[10px]">
              Read-only
            </Badge>
            <span class="font-mono text-[11px] text-faint">{{ field.sqlType }}</span>
          </div>
        </div>

        <div
          v-if="field.interface === 'boolean'"
          class="flex items-center justify-between rounded-[6px] border border-line bg-subtle px-3 py-2"
        >
          <span class="text-xs text-muted">
            {{ Boolean(form[field.name]) ? "Enabled (1)" : "Disabled (0)" }}
          </span>
          <Switch
            :model-value="Boolean(form[field.name])"
            :disabled="field.readonly"
            @update:model-value="(val) => (form[field.name] = val)"
          />
        </div>

        <Select
          v-else-if="
            field.interface === 'select-dropdown' || field.interface === 'select-dropdown-m2o'
          "
          :model-value="form[field.name] as string | number | null"
          :options="optionsForField(field)"
          :nullable="field.nullable"
          :disabled="field.readonly"
          :placeholder="
            field.interface === 'select-dropdown-m2o' ? 'Select related record...' : 'Select value...'
          "
          @update:model-value="(val) => (form[field.name] = val)"
        />

        <div v-else-if="field.interface === 'json'" class="space-y-1.5">
          <Textarea
            :model-value="form[field.name] === null ? '' : String(form[field.name] ?? '')"
            :readonly="field.readonly"
            :rows="4"
            class="font-mono text-xs"
            @update:model-value="(val) => (form[field.name] = val)"
          />
          <div class="flex items-center justify-between text-[11px]">
            <span :class="isValidJson(form[field.name]) ? 'text-positive' : 'text-negative'">
              {{ isValidJson(form[field.name]) ? "Valid JSON" : "Invalid JSON syntax" }}
            </span>
            <button
              type="button"
              class="font-medium text-muted hover:text-ink cursor-pointer"
              @click="formatJsonField(field.name)"
            >
              Format JSON
            </button>
          </div>
        </div>

        <MarkdownEditor
          v-else-if="field.interface === 'textarea'"
          :model-value="form[field.name] === null ? '' : String(form[field.name] ?? '')"
          :readonly="field.readonly"
          :rows="field.name === 'body' ? 7 : 4"
          @update:model-value="(val) => (form[field.name] = val)"
        />

        <Input
          v-else-if="field.interface === 'numeric'"
          type="number"
          :step="field.dataType === 'float' ? 'any' : '1'"
          :model-value="form[field.name] === null ? '' : String(form[field.name] ?? '')"
          :readonly="field.readonly || field.isPrimaryKey"
          @update:model-value="(val) => (form[field.name] = val)"
        />

        <div v-else-if="field.dataType === 'datetime'" class="flex items-center gap-1.5">
          <Input
            type="text"
            :model-value="form[field.name] === null ? '' : String(form[field.name] ?? '')"
            :readonly="field.readonly || (isEdit && field.isPrimaryKey)"
            placeholder="YYYY-MM-DDTHH:MM:SSZ"
            :class="field.readonly ? 'font-mono bg-subtle text-faint cursor-default' : 'font-mono'"
            @update:model-value="(val) => (form[field.name] = val)"
          />
          <Button
            v-if="!field.readonly"
            variant="outline"
            size="md"
            @click="stampNow(field.name)"
          >
            Now
          </Button>
        </div>

        <div
          v-else-if="field.interface === 'file' || field.interface === 'file-image'"
          class="space-y-2"
        >
          <div class="flex items-center gap-2">
            <img
              v-if="
                field.interface === 'file-image' &&
                sanitizeImageSrc(form[field.name])
              "
              :src="sanitizeImageSrc(form[field.name])"
              :alt="field.name"
              referrerpolicy="no-referrer"
              class="h-12 w-12 shrink-0 rounded-[6px] border border-line bg-ground object-cover"
            />
            <Input
              type="text"
              :model-value="form[field.name] === null ? '' : String(form[field.name] ?? '')"
              :readonly="field.readonly || (isEdit && field.isPrimaryKey)"
              placeholder="/api/assets/... or https://..."
              class="font-mono text-xs"
              @update:model-value="(val) => (form[field.name] = val)"
            />
            <Button
              v-if="!field.readonly"
              variant="outline"
              size="md"
              @click="openFilePicker(field.name, field.interface === 'file-image')"
            >
              Browse R2
            </Button>
            <Button
              v-if="!field.readonly && form[field.name]"
              variant="ghost"
              size="sm"
              @click="form[field.name] = field.nullable ? null : ''"
            >
              Clear
            </Button>
          </div>
        </div>

        <Input
          v-else
          type="text"
          :model-value="form[field.name] === null ? '' : String(form[field.name] ?? '')"
          :readonly="field.readonly || (isEdit && field.isPrimaryKey)"
          @update:model-value="(val) => (form[field.name] = val)"
        />

        <p v-if="field.note" class="text-[11px] text-faint">{{ field.note }}</p>
      </div>

      <!-- Inline M2M Junction Chips (e.g. tags on posts) -->
      <div
        v-for="cfg in isScoped ? [] : m2mConfigs"
        :key="cfg.junctionCollection"
        class="space-y-2 border-t border-rule pt-3"
      >
        <div class="flex items-center justify-between">
          <Label>{{ humanizeName(cfg.targetCollection) }}</Label>
          <Badge variant="outline" class="font-mono text-[10px]">
            M2M · {{ cfg.junctionCollection }}
          </Badge>
        </div>

        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="opt in cfg.options"
            :key="String(opt.id)"
            type="button"
            @click="toggleM2mChip(cfg.junctionCollection, opt.id)"
            :class="[
              'inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 text-xs font-medium transition-colors cursor-pointer',
              (m2mSelected[cfg.junctionCollection] ?? []).some((id) => String(id) === String(opt.id))
                ? 'border-primary bg-primary text-primary-ink'
                : 'border-line bg-subtle text-muted hover:border-control hover:text-ink',
            ]"
          >
            <span
              v-if="(m2mSelected[cfg.junctionCollection] ?? []).some((id) => String(id) === String(opt.id))"
              class="h-1.5 w-1.5 rounded-full bg-accent"
            />
            <span>{{ opt.label }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="props.visibleFields && props.visibleFields.length > 0 && (hiddenFieldCount > 0 || showAllFields)"
        class="border-t border-rule pt-3"
      >
        <button
          type="button"
          class="text-xs font-medium text-muted transition-colors hover:text-ink cursor-pointer"
          @click="showAllFields = !showAllFields"
        >
          {{
            showAllFields
              ? "Focus on selected fields"
              : `Show all fields (${hiddenFieldCount} more)`
          }}
        </button>
      </div>
    </form>

    <template #footer>
      <div class="flex items-center justify-between gap-2">
        <span class="font-mono text-[11px] text-faint">⌘S to save</span>
        <div class="flex items-center gap-2">
          <Button variant="outline" @click="emit('update:open', false)">Cancel</Button>
          <Button type="submit" form="item-editor-form" :disabled="saving">
            {{ saving ? "Saving..." : isEdit ? "Save Changes" : "Create Item" }}
          </Button>
        </div>
      </div>
    </template>
  </Sheet>

  <FilePickerModal
    :open="filePickerOpen"
    :images-only="filePickerImagesOnly"
    @update:open="(val) => (filePickerOpen = val)"
    @select="onFilePicked"
  />
</template>
