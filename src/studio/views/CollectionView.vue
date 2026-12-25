<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  Bookmark,
  Braces,
  Calendar,
  Check,
  ChevronDown,
  Columns3,
  Copy,
  Download,
  LayoutGrid,
  ListFilter,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-vue-next";
import type { FilterOperator, FilterRule, ListItemsResponse } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { statusBadgeVariant } from "@/lib/display";
import { coerceImportRow, parseCsvText, serializeRowsToCsv } from "@/lib/transfer";
import { formatDisplayTemplate, humanizeName } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";
import { useSchemaStore } from "@/stores/schema";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import SearchInput from "@/components/ui/SearchInput.vue";
import SegmentedControl from "@/components/ui/SegmentedControl.vue";
import Select from "@/components/ui/Select.vue";
import CollectionCards from "@/components/CollectionCards.vue";
import CollectionCalendar from "@/components/CollectionCalendar.vue";
import CollectionKanban from "@/components/CollectionKanban.vue";
import CollectionTable, { type RelationLookupMap } from "@/components/CollectionTable.vue";
import ItemDrawer from "@/components/ItemDrawer.vue";
import StatusEditorDialog from "@/components/StatusEditorDialog.vue";
import { useRealtime } from "@/composables/useRealtime";

interface Props {
  collection: string;
}

interface FilterConditionRow {
  id: string;
  field: string;
  op: FilterOperator;
  value: string;
}

const FILTER_OP_OPTIONS: Array<{ label: string; value: FilterOperator; needsValue: boolean }> = [
  { label: "equals", value: "_eq", needsValue: true },
  { label: "not equals", value: "_neq", needsValue: true },
  { label: "contains", value: "_icontains", needsValue: true },
  { label: "starts with", value: "_starts_with", needsValue: true },
  { label: "greater than", value: "_gt", needsValue: true },
  { label: "less than", value: "_lt", needsValue: true },
  { label: "in (comma list)", value: "_in", needsValue: true },
  { label: "is null", value: "_null", needsValue: false },
  { label: "is not null", value: "_nnull", needsValue: false },
];

const props = defineProps<Props>();
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const schemaStore = useSchemaStore();

const collectionMeta = computed(() => schemaStore.getCollection(props.collection));

const items = ref<Record<string, unknown>[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const search = ref("");
const activeStatus = ref<string>("all");
const sortField = ref("id");
const sortDir = ref<"asc" | "desc">("desc");
const limit = ref(25);
const offset = ref(0);
const totalCount = ref(0);
const filterCount = ref(0);

const filterOpen = ref(false);
const filterLogic = ref<"_and" | "_or">("_and");
const filterRows = ref<FilterConditionRow[]>([]);
const copiedUrl = ref(false);

type CollectionLayout = "table" | "cards" | "kanban" | "calendar";

const layout = ref<CollectionLayout>("table");
const density = ref<"default" | "compact">("default");
const columnsOpen = ref(false);
const actionsOpen = ref(false);
const statusMenuOpen = ref(false);
const statusEditorOpen = ref(false);
const actionsMenuRef = ref<HTMLElement | null>(null);
const displayMenuRef = ref<HTMLElement | null>(null);
const statusMenuRef = ref<HTMLElement | null>(null);
const visibleColumns = ref<string[]>([]);
const selectedKeys = ref<string[]>([]);
const relationLookups = ref<RelationLookupMap>({});

const drawerOpen = ref(false);
const editingItem = ref<Record<string, unknown> | null>(null);
const createDefaults = ref<Record<string, unknown> | null>(null);
const deleteTarget = ref<Record<string, unknown> | null>(null);
const bulkDeleteOpen = ref(false);
const deleting = ref(false);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

const statusField = computed(() =>
  collectionMeta.value?.fields.find(
    (f) => f.name === "status" && f.choices && f.choices.length > 0
  )
);

const activeStatusChoice = computed(() =>
  statusField.value?.choices?.find((c) => c.value === activeStatus.value) ?? null
);

function statusDotClass(value: string): string {
  const variant = statusBadgeVariant(value);
  if (variant === "positive") return "bg-positive";
  if (variant === "warning") return "bg-warning";
  if (variant === "neutral") return "bg-faint";
  return "bg-faint";
}

function fieldChoices(fieldName: string) {
  return collectionMeta.value?.fields.find((f) => f.name === fieldName)?.choices ?? null;
}

const compiledVisualFilter = computed<FilterRule | null>(() => {
  const validClauses: FilterRule[] = [];
  for (const row of filterRows.value) {
    if (!row.field) continue;
    const opDef = FILTER_OP_OPTIONS.find((o) => o.value === row.op);
    if (opDef && !opDef.needsValue) {
      validClauses.push({ [row.field]: { [row.op]: true } });
      continue;
    }
    if (row.value.trim() === "") continue;
    if (row.op === "_in" || row.op === "_nin") {
      validClauses.push({
        [row.field]: {
          [row.op]: row.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        },
      });
    } else {
      validClauses.push({ [row.field]: { [row.op]: row.value } });
    }
  }
  if (validClauses.length === 0) return null;
  if (validClauses.length === 1) return validClauses[0]!;
  return { [filterLogic.value]: validClauses };
});

const activeFilterCount = computed(() => {
  const rule = compiledVisualFilter.value;
  if (!rule) return 0;
  if (Array.isArray(rule._and)) return rule._and.length;
  if (Array.isArray(rule._or)) return rule._or.length;
  return 1;
});

function buildQueryParams(): URLSearchParams {
  const params = new URLSearchParams();
  const isBoardOrCalendar = layout.value === "kanban" || layout.value === "calendar";
  params.set("limit", String(isBoardOrCalendar ? Math.max(limit.value, 100) : limit.value));
  params.set("offset", String(isBoardOrCalendar ? 0 : offset.value));
  if (sortField.value) {
    params.set("sort", sortDir.value === "desc" ? `-${sortField.value}` : sortField.value);
  }
  if (search.value.trim()) {
    params.set("search", search.value.trim());
  }
  if (statusField.value && activeStatus.value !== "all") {
    params.set("filter_field", statusField.value.name);
    params.set("filter_value", activeStatus.value);
  }
  if (compiledVisualFilter.value) {
    params.set("filter", JSON.stringify(compiledVisualFilter.value));
  }
  return params;
}

function resetColumnsForCollection() {
  if (!collectionMeta.value) return;
  visibleColumns.value = collectionMeta.value.fields
    .filter((f) => !f.hidden && f.dataType !== "text")
    .slice(0, 7)
    .map((f) => f.name);
}

function toggleColumn(name: string) {
  if (visibleColumns.value.includes(name)) {
    if (visibleColumns.value.length <= 1) return;
    visibleColumns.value = visibleColumns.value.filter((c) => c !== name);
  } else {
    const order = new Map(
      (collectionMeta.value?.fields ?? []).map((f, idx) => [f.name, idx])
    );
    visibleColumns.value = [...visibleColumns.value, name].sort(
      (a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999)
    );
  }
}

function addFilterRow() {
  const defaultField = collectionMeta.value?.fields[0]?.name ?? "";
  filterRows.value.push({
    id: crypto.randomUUID(),
    field: defaultField,
    op: "_eq",
    value: "",
  });
  filterOpen.value = true;
}

function removeFilterRow(id: string) {
  filterRows.value = filterRows.value.filter((r) => r.id !== id);
  offset.value = 0;
  fetchItems();
}

function clearAllFilters() {
  filterRows.value = [];
  offset.value = 0;
  fetchItems();
}

function applyFilterBuilder() {
  offset.value = 0;
  fetchItems();
}

async function copyApiUrl() {
  const url = `${window.location.origin}/api/items/${props.collection}?${buildQueryParams().toString()}`;
  await navigator.clipboard.writeText(url);
  copiedUrl.value = true;
  setTimeout(() => {
    copiedUrl.value = false;
  }, 1500);
}

async function loadRelationLookups() {
  const col = collectionMeta.value;
  if (!col || col.relations.length === 0) {
    relationLookups.value = {};
    return;
  }

  const nextMap: RelationLookupMap = {};
  await Promise.all(
    col.relations.map(async (rel) => {
      try {
        const res = await apiFetch<ListItemsResponse>(
          `/api/items/${rel.oneCollection}?limit=100`
        );
        const targetCol = schemaStore.getCollection(rel.oneCollection);
        const lookup: Record<string, { label: string; targetCollection: string }> = {};
        for (const row of res.data) {
          const key = row[rel.onePrimaryKey];
          if (key !== undefined && key !== null) {
            lookup[String(key)] = {
              label: formatDisplayTemplate(targetCol?.displayTemplate, row, rel.onePrimaryKey),
              targetCollection: rel.oneCollection,
            };
          }
        }
        nextMap[rel.manyField] = lookup;
      } catch {
        nextMap[rel.manyField] = {};
      }
    })
  );
  relationLookups.value = nextMap;
}

async function fetchItems() {
  loading.value = true;
  error.value = null;
  try {
    const params = buildQueryParams();
    const res = await apiFetch<ListItemsResponse>(
      `/api/items/${props.collection}?${params.toString()}`
    );
    items.value = res.data;
    totalCount.value = res.meta.total_count;
    filterCount.value = res.meta.filter_count;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load items.";
  } finally {
    loading.value = false;
  }
}

function loadSavedLayout(collectionName: string): CollectionLayout {
  try {
    const saved = localStorage.getItem(`flatbase:layout:${collectionName}`);
    if (saved === "table" || saved === "cards" || saved === "kanban" || saved === "calendar") {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return "table";
}

function setLayout(next: CollectionLayout) {
  const wasBoardOrCalendar = layout.value === "kanban" || layout.value === "calendar";
  const isBoardOrCalendar = next === "kanban" || next === "calendar";
  layout.value = next;
  columnsOpen.value = false;
  try {
    localStorage.setItem(`flatbase:layout:${props.collection}`, next);
  } catch {
    // Ignore storage access errors
  }
  if (wasBoardOrCalendar !== isBoardOrCalendar) {
    offset.value = 0;
    fetchItems();
  }
}

watch(
  () => [props.collection, collectionMeta.value?.collection],
  () => {
    search.value = "";
    activeStatus.value = "all";
    filterRows.value = [];
    filterOpen.value = false;
    offset.value = 0;
    selectedKeys.value = [];
    columnsOpen.value = false;
    statusMenuOpen.value = false;
    layout.value = loadSavedLayout(props.collection);
    sortField.value = collectionMeta.value?.primaryKey ?? "";
    sortDir.value = "desc";
    resetColumnsForCollection();
    fetchItems();
    loadRelationLookups();
  },
  { immediate: true }
);

watch(
  () => route.query.create,
  (val) => {
    if (val === "1") {
      editingItem.value = null;
      createDefaults.value = null;
      drawerOpen.value = true;
      router.replace({ path: route.path });
    }
  },
  { immediate: true }
);

function selectStatusFilter(value: string) {
  activeStatus.value = value;
  statusMenuOpen.value = false;
  offset.value = 0;
  selectedKeys.value = [];
  fetchItems();
}

async function handleStatusesSaved(payload: { remap: Record<string, string>; choices: string[] }) {
  if (activeStatus.value !== "all") {
    const mapped = payload.remap[activeStatus.value];
    if (mapped && payload.choices.includes(mapped)) {
      activeStatus.value = mapped;
    } else if (!payload.choices.includes(activeStatus.value)) {
      activeStatus.value = "all";
    }
  }
  await fetchItems();
}

function onSearchInput(val: string) {
  search.value = val;
  offset.value = 0;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    fetchItems();
  }, 220);
}

function handleSort(field: string) {
  if (sortField.value === field) {
    sortDir.value = sortDir.value === "asc" ? "desc" : "asc";
  } else {
    sortField.value = field;
    sortDir.value = "asc";
  }
  offset.value = 0;
  fetchItems();
}

function toggleSelect(key: string) {
  if (selectedKeys.value.includes(key)) {
    selectedKeys.value = selectedKeys.value.filter((k) => k !== key);
  } else {
    selectedKeys.value = [...selectedKeys.value, key];
  }
}

function toggleSelectAll() {
  const pk = collectionMeta.value?.primaryKey;
  if (!pk) return;
  const pageKeys = items.value.map((r) => String(r[pk]));
  const allOnPage = pageKeys.length > 0 && pageKeys.every((k) => selectedKeys.value.includes(k));
  if (allOnPage) {
    selectedKeys.value = selectedKeys.value.filter((k) => !pageKeys.includes(k));
  } else {
    selectedKeys.value = Array.from(new Set([...selectedKeys.value, ...pageKeys]));
  }
}

function openCreate() {
  editingItem.value = null;
  createDefaults.value = null;
  drawerOpen.value = true;
}

function openCreateWithDefaults(defaults: Record<string, unknown>) {
  editingItem.value = null;
  createDefaults.value = defaults;
  drawerOpen.value = true;
}

function openEdit(item: Record<string, unknown>) {
  editingItem.value = item;
  createDefaults.value = null;
  drawerOpen.value = true;
}

async function handleMoveItem(payload: {
  item: Record<string, unknown>;
  field: string;
  value: string | null;
}) {
  const pkField = collectionMeta.value?.primaryKey;
  if (!pkField) return;
  const rawPk = payload.item[pkField];
  if (rawPk === null || rawPk === undefined) return;
  const pkKey = String(rawPk);
  const target = items.value.find((row) => String(row[pkField]) === pkKey);
  const previousValue = target ? target[payload.field] : payload.item[payload.field];

  if (target) {
    target[payload.field] = payload.value;
  }

  try {
    await apiFetch(`/api/items/${props.collection}/${encodeURIComponent(pkKey)}`, {
      method: "PATCH",
      body: JSON.stringify({ [payload.field]: payload.value }),
    });
    if (
      activeStatus.value !== "all" &&
      payload.field === statusField.value?.name &&
      payload.value !== activeStatus.value
    ) {
      await fetchItems();
    }
    await schemaStore.fetchSchema();
  } catch (err) {
    if (target) {
      target[payload.field] = previousValue;
    }
    error.value = err instanceof Error ? err.message : "Failed to move item.";
  }
}

function promptDelete(item: Record<string, unknown>) {
  deleteTarget.value = item;
}

async function confirmDelete() {
  if (!deleteTarget.value || !collectionMeta.value?.primaryKey) return;
  deleting.value = true;
  try {
    const pk = deleteTarget.value[collectionMeta.value.primaryKey];
    await apiFetch(`/api/items/${props.collection}/${String(pk)}`, {
      method: "DELETE",
    });
    selectedKeys.value = selectedKeys.value.filter((k) => k !== String(pk));
    deleteTarget.value = null;
    await Promise.all([fetchItems(), schemaStore.fetchSchema()]);
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Delete failed.";
  } finally {
    deleting.value = false;
  }
}

async function confirmBulkDelete() {
  if (selectedKeys.value.length === 0) return;
  deleting.value = true;
  try {
    await Promise.all(
      selectedKeys.value.map((key) =>
        apiFetch(`/api/items/${props.collection}/${encodeURIComponent(key)}`, {
          method: "DELETE",
        })
      )
    );
    selectedKeys.value = [];
    bulkDeleteOpen.value = false;
    await Promise.all([fetchItems(), schemaStore.fetchSchema()]);
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Bulk delete failed.";
  } finally {
    deleting.value = false;
  }
}

function onDocumentClick(event: MouseEvent) {
  const target = event.target as Node;
  if (actionsOpen.value && actionsMenuRef.value && !actionsMenuRef.value.contains(target)) {
    actionsOpen.value = false;
  }
  if (columnsOpen.value && displayMenuRef.value && !displayMenuRef.value.contains(target)) {
    columnsOpen.value = false;
  }
  if (statusMenuOpen.value && statusMenuRef.value && !statusMenuRef.value.contains(target)) {
    statusMenuOpen.value = false;
  }
  if (bookmarksOpen.value && bookmarksMenuRef.value && !bookmarksMenuRef.value.contains(target)) {
    bookmarksOpen.value = false;
  }
}

onMounted(() => document.addEventListener("click", onDocumentClick));
onUnmounted(() => document.removeEventListener("click", onDocumentClick));

async function handleSaved() {
  await Promise.all([fetchItems(), schemaStore.fetchSchema(), loadRelationLookups()]);
}

const exporting = ref(false);
const importOpen = ref(false);
const importFormat = ref<"csv" | "json">("csv");
const importText = ref("");
const importing = ref(false);
const importResult = ref<{ imported: number; failed: number; lastError: string | null } | null>(null);
const importFileInput = ref<HTMLInputElement | null>(null);

const parsedImportPreview = computed(() => {
  const raw = importText.value.trim();
  if (!raw) {
    return { rows: [] as Record<string, unknown>[], matchedColumns: [] as string[], parseError: null as string | null };
  }

  let rows: Record<string, unknown>[] = [];
  try {
    if (importFormat.value === "json" || raw.startsWith("[")) {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return { rows: [], matchedColumns: [], parseError: "JSON import must be an array of objects." };
      }
      rows = parsed.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r));
    } else {
      rows = parseCsvText(raw);
    }
  } catch (err) {
    return {
      rows: [],
      matchedColumns: [],
      parseError: err instanceof Error ? err.message : "Failed to parse import data.",
    };
  }

  const writableNames = new Set(
    (collectionMeta.value?.fields ?? [])
      .filter((f) => !(f.isPrimaryKey && f.isAutoIncrement))
      .map((f) => f.name)
  );
  const firstKeys = rows[0] ? Object.keys(rows[0]) : [];
  const matchedColumns = firstKeys.filter((k) => writableNames.has(k));

  return { rows, matchedColumns, parseError: null };
});

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportCollection(format: "csv" | "json") {
  if (!collectionMeta.value || exporting.value) return;
  exporting.value = true;
  try {
    const params = buildQueryParams();
    params.set("limit", "100");
    params.set("offset", "0");
    const res = await apiFetch<ListItemsResponse>(`/api/items/${props.collection}?${params.toString()}`);
    if (format === "json") {
      triggerDownload(
        `${props.collection}.json`,
        JSON.stringify(res.data, null, 2),
        "application/json;charset=utf-8"
      );
    } else {
      const cols = collectionMeta.value.fields.map((f) => f.name);
      triggerDownload(
        `${props.collection}.csv`,
        serializeRowsToCsv(res.data, cols),
        "text/csv;charset=utf-8"
      );
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Export failed.";
  } finally {
    exporting.value = false;
  }
}

function openImportModal() {
  importText.value = "";
  importResult.value = null;
  importOpen.value = true;
}

async function onImportFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  if (file.name.toLowerCase().endsWith(".json")) {
    importFormat.value = "json";
  } else {
    importFormat.value = "csv";
  }
  importText.value = await file.text();
  importResult.value = null;
  input.value = "";
}

async function runBulkImport() {
  if (!collectionMeta.value || importing.value) return;
  const { rows } = parsedImportPreview.value;
  if (rows.length === 0) return;

  importing.value = true;
  importResult.value = null;
  let imported = 0;
  let failed = 0;
  let lastError: string | null = null;

  try {
    const payloads = rows.map((rawRow) => coerceImportRow(rawRow, collectionMeta.value!));
    const CHUNK_SIZE = 100;

    for (let i = 0; i < payloads.length; i += CHUNK_SIZE) {
      const chunk = payloads.slice(i, i + CHUNK_SIZE);
      try {
        await apiFetch(`/api/items/${props.collection}`, {
          method: "POST",
          body: JSON.stringify(chunk),
        });
        imported += chunk.length;
      } catch {
        // Fallback row-by-row on a failing chunk so valid rows still import and exact error is reported
        for (const payload of chunk) {
          try {
            await apiFetch(`/api/items/${props.collection}`, {
              method: "POST",
              body: JSON.stringify(payload),
            });
            imported += 1;
          } catch (err) {
            failed += 1;
            lastError =
              err instanceof ApiError || err instanceof Error ? err.message : "Row insert failed.";
          }
        }
      }
    }
    importResult.value = { imported, failed, lastError };
    if (imported > 0) {
      await handleSaved();
    }
  } finally {
    importing.value = false;
  }
}
interface SavedBookmark {
  id: string;
  collection: string;
  name: string;
  user_id: string | null;
  is_shared: boolean;
  query: {
    search?: string;
    status?: string;
    sortField?: string;
    sortDir?: "asc" | "desc";
    layout?: "table" | "cards" | "kanban" | "calendar";
    filters?: Array<{ field: string; op: FilterOperator; value: string }>;
  };
}

const bookmarks = ref<SavedBookmark[]>([]);
const bookmarksOpen = ref(false);
const bookmarksMenuRef = ref<HTMLElement | null>(null);
const activeBookmarkId = ref<string | null>(null);
const newBookmarkName = ref("");
const newBookmarkShared = ref(false);
const savingBookmark = ref(false);

const activeBookmark = computed(
  () => bookmarks.value.find((b) => b.id === activeBookmarkId.value) ?? null
);

async function fetchBookmarks() {
  try {
    const res = await apiFetch<{ data: SavedBookmark[] }>(
      `/api/bookmarks?collection=${encodeURIComponent(props.collection)}`
    );
    bookmarks.value = res.data;
  } catch {
    bookmarks.value = [];
  }
}

watch(
  () => props.collection,
  () => {
    activeBookmarkId.value = null;
    bookmarksOpen.value = false;
    void fetchBookmarks();
  },
  { immediate: true }
);

function applyBookmark(bm: SavedBookmark) {
  activeBookmarkId.value = bm.id;
  search.value = bm.query.search ?? "";
  activeStatus.value = bm.query.status ?? "all";
  if (bm.query.sortField) sortField.value = bm.query.sortField;
  if (bm.query.sortDir) sortDir.value = bm.query.sortDir;
  if (bm.query.layout) setLayout(bm.query.layout);
  if (Array.isArray(bm.query.filters)) {
    filterRows.value = bm.query.filters.map((f) => ({
      id: crypto.randomUUID(),
      field: f.field,
      op: f.op,
      value: f.value,
    }));
  } else {
    filterRows.value = [];
  }
  offset.value = 0;
  bookmarksOpen.value = false;
  void fetchItems();
}

async function saveCurrentBookmark() {
  const name = newBookmarkName.value.trim();
  if (!name || savingBookmark.value) return;
  savingBookmark.value = true;
  try {
    const res = await apiFetch<{ data: SavedBookmark }>("/api/bookmarks", {
      method: "POST",
      body: JSON.stringify({
        collection: props.collection,
        name,
        is_shared: Boolean(authStore.state.user?.admin_access && newBookmarkShared.value),
        query: {
          search: search.value,
          status: activeStatus.value,
          sortField: sortField.value,
          sortDir: sortDir.value,
          layout: layout.value,
          filters: filterRows.value.map(({ field, op, value }) => ({ field, op, value })),
        },
      }),
    });
    if (res.data) {
      bookmarks.value = [...bookmarks.value, res.data];
      activeBookmarkId.value = res.data.id;
    }
    newBookmarkName.value = "";
    newBookmarkShared.value = false;
  } finally {
    savingBookmark.value = false;
  }
}

async function deleteBookmark(id: string) {
  try {
    await apiFetch(`/api/bookmarks/${encodeURIComponent(id)}`, { method: "DELETE" });
    bookmarks.value = bookmarks.value.filter((b) => b.id !== id);
    if (activeBookmarkId.value === id) activeBookmarkId.value = null;
  } catch {
    // ignore
  }
}

let realtimeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
const { status: realtimeStatus, pulse: realtimePulse } = useRealtime(
  computed(() => props.collection),
  () => {
    if (realtimeRefreshTimer) clearTimeout(realtimeRefreshTimer);
    realtimeRefreshTimer = setTimeout(() => {
      void fetchItems();
    }, 150);
  }
);

onUnmounted(() => {
  if (realtimeRefreshTimer) clearTimeout(realtimeRefreshTimer);
});
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Title Row -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <div class="flex items-center gap-2.5">
          <h1 class="text-[20px] font-semibold tracking-tight text-ink">
            {{ humanizeName(props.collection) }}
          </h1>
          <span class="font-mono text-xs text-faint">{{ props.collection }}</span>
          <span class="text-xs text-control">·</span>
          <span class="tabular-nums text-xs text-faint">{{ totalCount }} records</span>
          <span
            v-if="realtimeStatus === 'connected'"
            class="inline-flex items-center gap-1.5 rounded-[4px] border border-rule bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted"
            title="Live updates connected via Cloudflare Durable Objects"
          >
            <span
              :class="[
                'h-1.5 w-1.5 rounded-full bg-positive transition-transform',
                realtimePulse && 'scale-125 animate-pulse',
              ]"
            />
            <span>Live</span>
          </span>
        </div>
        <p v-if="collectionMeta?.note" class="mt-0.5 text-[13px] text-muted">
          {{ collectionMeta.note }}
        </p>
      </div>

      <div class="flex items-center gap-2">
        <div ref="actionsMenuRef" class="relative">
          <Button variant="outline" size="md" @click="actionsOpen = !actionsOpen">
            <span>{{ copiedUrl ? "Copied URL" : "Actions" }}</span>
            <ChevronDown class="h-3.5 w-3.5 text-faint" />
          </Button>

          <div
            v-if="actionsOpen"
            class="absolute right-0 z-20 mt-1.5 w-48 rounded-[8px] border border-line bg-surface p-1.5 shadow-lg"
          >
            <button
              type="button"
              @click="
                () => {
                  actionsOpen = false;
                  openImportModal();
                }
              "
              class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
            >
              <Upload class="h-3.5 w-3.5 text-muted" />
              <span>Import CSV / JSON</span>
            </button>
            <button
              type="button"
              :disabled="exporting"
              @click="
                () => {
                  actionsOpen = false;
                  exportCollection('csv');
                }
              "
              class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
            >
              <Download class="h-3.5 w-3.5 text-muted" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              :disabled="exporting"
              @click="
                () => {
                  actionsOpen = false;
                  exportCollection('json');
                }
              "
              class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
            >
              <Download class="h-3.5 w-3.5 text-muted" />
              <span>Export JSON</span>
            </button>
            <div class="my-1 h-px bg-raised" />
            <button
              type="button"
              @click="
                () => {
                  actionsOpen = false;
                  copyApiUrl();
                }
              "
              class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
            >
              <Check v-if="copiedUrl" class="h-3.5 w-3.5 text-positive" />
              <Copy v-else class="h-3.5 w-3.5 text-muted" />
              <span>Copy API URL</span>
            </button>
            <button
              type="button"
              @click="
                () => {
                  actionsOpen = false;
                  router.push({ name: 'sandbox', query: { collection: props.collection } });
                }
              "
              class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
            >
              <Braces class="h-3.5 w-3.5 text-muted" />
              <span>Open in API Sandbox</span>
            </button>
          </div>
        </div>

        <Button size="md" @click="openCreate">
          <Plus class="h-3.5 w-3.5" />
          <span>Create Item</span>
        </Button>
      </div>
    </div>

    <!-- Filter & View Toolbar -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <SearchInput
          :model-value="search"
          placeholder="Search records..."
          class="w-full sm:w-[260px]"
          @update:model-value="onSearchInput"
        />

        <!-- Status Filter Dropdown (moved from tabs) -->
        <div v-if="statusField?.choices" ref="statusMenuRef" class="relative">
          <Button
            variant="outline"
            size="md"
            :class="activeStatus !== 'all' ? 'border-ink' : ''"
            @click="statusMenuOpen = !statusMenuOpen"
          >
            <span
              :class="[
                'h-2 w-2 rounded-full',
                activeStatus !== 'all' ? statusDotClass(activeStatus) : 'bg-faint',
              ]"
            />
            <span>
              {{ activeStatusChoice ? `Status: ${activeStatusChoice.text}` : "Status" }}
            </span>
            <button
              v-if="activeStatus !== 'all'"
              type="button"
              aria-label="Clear status filter"
              class="ml-0.5 rounded p-0.5 text-faint hover:bg-ground hover:text-ink cursor-pointer"
              @click.stop="selectStatusFilter('all')"
            >
              <X class="h-3 w-3" />
            </button>
            <ChevronDown v-else class="h-3.5 w-3.5 text-faint" />
          </Button>

          <div
            v-if="statusMenuOpen"
            class="absolute left-0 z-20 mt-1.5 w-52 rounded-[8px] border border-line bg-surface p-1.5 shadow-lg"
          >
            <button
              type="button"
              class="flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
              @click="selectStatusFilter('all')"
            >
              <span class="flex items-center gap-2">
                <span class="h-2 w-2 rounded-full bg-control" />
                <span>All statuses</span>
              </span>
              <Check v-if="activeStatus === 'all'" class="h-3.5 w-3.5 text-ink" />
            </button>

            <button
              v-for="choice in statusField.choices"
              :key="choice.value"
              type="button"
              class="flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-left text-xs text-ink hover:bg-ground cursor-pointer"
              @click="selectStatusFilter(choice.value)"
            >
              <span class="flex items-center gap-2">
                <span :class="['h-2 w-2 rounded-full', statusDotClass(choice.value)]" />
                <span>{{ choice.text }}</span>
              </span>
              <Check v-if="activeStatus === choice.value" class="h-3.5 w-3.5 text-ink" />
            </button>

            <template v-if="authStore.state.user?.admin_access">
              <div class="my-1 h-px bg-raised" />
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs font-medium text-muted hover:bg-ground hover:text-ink cursor-pointer"
                @click="
                  () => {
                    statusMenuOpen = false;
                    statusEditorOpen = true;
                  }
                "
              >
                <Pencil class="h-3.5 w-3.5" />
                <span>Edit statuses…</span>
              </button>
            </template>
          </div>
        </div>

        <Button
          variant="outline"
          size="md"
          :class="filterOpen || activeFilterCount > 0 ? 'border-ink' : ''"
          @click="
            () => {
              filterOpen = !filterOpen;
              if (filterOpen && filterRows.length === 0) addFilterRow();
            }
          "
        >
          <ListFilter class="h-3.5 w-3.5" />
          <span>Filter</span>
          <Badge v-if="activeFilterCount > 0" variant="accent" class="ml-0.5 tabular-nums">
            {{ activeFilterCount }}
          </Badge>
        </Button>

        <!-- Saved Filter Bookmarks -->
        <div ref="bookmarksMenuRef" class="relative">
          <Button
            variant="outline"
            size="md"
            :class="activeBookmark ? 'border-ink' : ''"
            @click="bookmarksOpen = !bookmarksOpen"
          >
            <Bookmark class="h-3.5 w-3.5" />
            <span>{{ activeBookmark ? activeBookmark.name : "Views" }}</span>
            <Badge v-if="bookmarks.length > 0 && !activeBookmark" variant="neutral" class="tabular-nums">
              {{ bookmarks.length }}
            </Badge>
          </Button>

          <div
            v-if="bookmarksOpen"
            class="absolute left-0 z-20 mt-1.5 w-64 rounded-[8px] border border-line bg-surface p-2 shadow-lg"
          >
            <div class="mb-1.5 flex items-center justify-between px-1">
              <span class="text-[11px] font-medium text-faint">Saved views</span>
              <button
                v-if="activeBookmark"
                type="button"
                class="text-[11px] text-faint hover:text-ink cursor-pointer"
                @click="activeBookmarkId = null"
              >
                Clear
              </button>
            </div>

            <div v-if="bookmarks.length === 0" class="px-1.5 py-3 text-center text-xs text-faint">
              No saved views for this collection yet.
            </div>

            <div v-else class="max-h-48 space-y-0.5 overflow-y-auto">
              <div
                v-for="bm in bookmarks"
                :key="bm.id"
                class="group flex items-center justify-between gap-1 rounded-[6px] px-2 py-1.5 text-xs hover:bg-subtle"
              >
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-1.5 text-left text-ink cursor-pointer"
                  @click="applyBookmark(bm)"
                >
                  <Check
                    :class="[
                      'h-3.5 w-3.5 shrink-0',
                      activeBookmarkId === bm.id ? 'text-accent opacity-100' : 'opacity-0',
                    ]"
                  />
                  <span class="truncate font-medium">{{ bm.name }}</span>
                  <Badge v-if="bm.is_shared" variant="outline" class="text-[10px]">Team</Badge>
                </button>
                <button
                  v-if="bm.user_id === authStore.state.user?.id || authStore.state.user?.admin_access"
                  type="button"
                  title="Delete view"
                  aria-label="Delete view"
                  class="flex h-5 w-5 items-center justify-center rounded-[4px] text-faint opacity-0 transition-opacity hover:bg-negative-bg hover:text-negative group-hover:opacity-100 cursor-pointer"
                  @click.stop="deleteBookmark(bm.id)"
                >
                  <Trash2 class="h-3 w-3" />
                </button>
              </div>
            </div>

            <form
              class="mt-2 space-y-2 border-t border-rule pt-2"
              @submit.prevent="saveCurrentBookmark"
            >
              <div class="flex items-center gap-1.5">
                <Input
                  v-model="newBookmarkName"
                  placeholder="Save current view as..."
                  class="h-7 text-xs"
                />
                <Button
                  type="submit"
                  size="sm"
                  :disabled="savingBookmark || !newBookmarkName.trim()"
                >
                  Save
                </Button>
              </div>
              <label
                v-if="authStore.state.user?.admin_access"
                class="flex items-center gap-1.5 px-0.5 text-[11px] text-muted cursor-pointer"
              >
                <Checkbox v-model="newBookmarkShared" aria-label="Share view with team" />
                <span>Share with workspace</span>
              </label>
            </form>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <!-- Layout Switcher -->
        <SegmentedControl
          :model-value="layout"
          aria-label="Collection layout"
          :options="[
            { value: 'table', icon: Table2, title: 'Table view', ariaLabel: 'Table view' },
            { value: 'cards', icon: LayoutGrid, title: 'Cards view', ariaLabel: 'Cards view' },
            { value: 'kanban', icon: Columns3, title: 'Kanban board', ariaLabel: 'Kanban board' },
            { value: 'calendar', icon: Calendar, title: 'Calendar view', ariaLabel: 'Calendar view' },
          ]"
          @update:model-value="(val) => setLayout(val as 'table' | 'cards' | 'kanban' | 'calendar')"
        />

        <!-- Unified Display Popover (Density + Columns) -->
        <div v-if="layout === 'table' || layout === 'cards'" ref="displayMenuRef" class="relative">
          <Button variant="outline" size="md" @click="columnsOpen = !columnsOpen">
            <SlidersHorizontal class="h-3.5 w-3.5" />
            <span>Display</span>
            <span class="tabular-nums text-faint">({{ visibleColumns.length }})</span>
          </Button>

          <div
            v-if="columnsOpen && collectionMeta"
            class="absolute right-0 z-20 mt-1.5 w-56 rounded-[8px] border border-line bg-surface p-2.5 shadow-lg"
          >
            <div class="mb-2.5 space-y-1.5 border-b border-rule pb-2.5">
              <span class="block px-1 text-[11px] font-medium text-faint">Row density</span>
              <div class="grid grid-cols-2 gap-1 rounded-[6px] bg-ground p-0.5 text-xs">
                <button
                  type="button"
                  @click="density = 'default'"
                  :class="[
                    'rounded-[4px] py-1 font-medium cursor-pointer',
                    density === 'default' ? 'bg-surface text-ink shadow-2xs' : 'text-muted',
                  ]"
                >
                  Comfortable
                </button>
                <button
                  type="button"
                  @click="density = 'compact'"
                  :class="[
                    'rounded-[4px] py-1 font-medium cursor-pointer',
                    density === 'compact' ? 'bg-surface text-ink shadow-2xs' : 'text-muted',
                  ]"
                >
                  Compact
                </button>
              </div>
            </div>

            <div class="mb-1.5 flex items-center justify-between px-1">
              <span class="text-[11px] font-medium text-faint">Visible columns</span>
              <button
                type="button"
                class="text-[11px] text-muted hover:text-ink cursor-pointer"
                @click="resetColumnsForCollection"
              >
                Reset
              </button>
            </div>
            <div class="max-h-52 space-y-0.5 overflow-y-auto">
              <label
                v-for="field in collectionMeta.fields"
                :key="field.name"
                class="flex items-center gap-2 rounded-[6px] px-1.5 py-1 text-xs text-ink hover:bg-ground cursor-pointer"
              >
                <input
                  type="checkbox"
                  :checked="visibleColumns.includes(field.name)"
                  class="h-3.5 w-3.5 rounded border-control accent-primary"
                  @change="toggleColumn(field.name)"
                />
                <span class="truncate">{{ field.name }}</span>
              </label>
            </div>
          </div>
        </div>

        <Button variant="outline" size="icon" title="Refresh" @click="fetchItems">
          <RefreshCw :class="['h-3.5 w-3.5', loading && 'animate-spin']" />
        </Button>
      </div>
    </div>

    <!-- Inline Visual Filter Builder -->
    <div
      v-if="filterOpen && collectionMeta"
      class="rounded-[8px] border border-line bg-subtle p-3.5 space-y-2.5"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 text-xs text-muted">
          <span>Match</span>
          <Select
            size="sm"
            aria-label="Filter match logic"
            class="w-40 font-medium"
            :model-value="filterLogic"
            :options="[
              { label: 'All rules (AND)', value: '_and' },
              { label: 'Any rule (OR)', value: '_or' },
            ]"
            @update:model-value="
              (val) => {
                if (val === '_and' || val === '_or') {
                  filterLogic = val;
                  applyFilterBuilder();
                }
              }
            "
          />
        </div>

        <div class="flex items-center gap-2">
          <Button variant="outline" size="sm" @click="addFilterRow">
            <Plus class="h-3 w-3" />
            <span>Add rule</span>
          </Button>
          <Button v-if="filterRows.length > 0" variant="ghost" size="sm" @click="clearAllFilters">
            Clear
          </Button>
          <Button size="sm" @click="applyFilterBuilder">Apply</Button>
        </div>
      </div>

      <div v-if="filterRows.length > 0" class="space-y-2">
        <div
          v-for="row in filterRows"
          :key="row.id"
          class="flex flex-wrap items-center gap-2"
        >
          <Select
            aria-label="Filter field"
            class="w-44 font-mono text-xs"
            :model-value="row.field"
            :options="collectionMeta.fields.map((f) => ({ label: f.name, value: f.name }))"
            @update:model-value="(val) => val && (row.field = val)"
          />

          <Select
            aria-label="Filter operator"
            class="w-36 text-xs"
            :model-value="row.op"
            :options="FILTER_OP_OPTIONS.map((op) => ({ label: op.label, value: op.value }))"
            @update:model-value="(val) => val && (row.op = val as FilterOperator)"
          />

          <template v-if="FILTER_OP_OPTIONS.find((o) => o.value === row.op)?.needsValue !== false">
            <Select
              v-if="(row.op === '_eq' || row.op === '_neq') && fieldChoices(row.field)"
              aria-label="Filter value"
              class="w-56 text-xs"
              :nullable="true"
              placeholder="Select value..."
              :model-value="row.value || null"
              :options="(fieldChoices(row.field) ?? []).map((c) => ({ label: c.text, value: c.value }))"
              @update:model-value="
                (val) => {
                  row.value = val ?? '';
                  applyFilterBuilder();
                }
              "
            />
            <Input
              v-else
              v-model="row.value"
              placeholder="Value..."
              class="w-56"
              @keydown.enter="applyFilterBuilder"
            />
          </template>

          <Button
            variant="ghost"
            size="icon"
            title="Remove rule"
            @click="removeFilterRow(row.id)"
          >
            <X class="h-3.5 w-3.5 text-muted" />
          </Button>
        </div>
      </div>
    </div>

    <div
      v-if="error"
      class="rounded-[6px] border border-negative-border bg-negative-bg px-4 py-2.5 text-[13px] text-negative-ink"
    >
      {{ error }}
    </div>

    <CollectionTable
      v-if="collectionMeta && layout === 'table'"
      :collection="collectionMeta"
      :items="items"
      :loading="loading"
      :sort-field="sortField"
      :sort-dir="sortDir"
      :total-count="totalCount"
      :filter-count="filterCount"
      :limit="limit"
      :offset="offset"
      :visible-columns="visibleColumns"
      :density="density"
      :selected-keys="selectedKeys"
      :relation-lookups="relationLookups"
      @sort="handleSort"
      @edit="openEdit"
      @delete="promptDelete"
      @inline-update="handleMoveItem"
      @toggle-select="toggleSelect"
      @toggle-select-all="toggleSelectAll"
      @update:offset="
        (val) => {
          offset = val;
          fetchItems();
        }
      "
      @update:limit="
        (val) => {
          limit = val;
          offset = 0;
          fetchItems();
        }
      "
    />

    <CollectionCards
      v-else-if="collectionMeta && layout === 'cards'"
      :collection="collectionMeta"
      :items="items"
      :loading="loading"
      :total-count="totalCount"
      :filter-count="filterCount"
      :limit="limit"
      :offset="offset"
      :selected-keys="selectedKeys"
      :relation-lookups="relationLookups"
      @edit="openEdit"
      @delete="promptDelete"
      @inline-update="handleMoveItem"
      @toggle-select="toggleSelect"
      @update:offset="
        (val) => {
          offset = val;
          fetchItems();
        }
      "
      @update:limit="
        (val) => {
          limit = val;
          offset = 0;
          fetchItems();
        }
      "
    />

    <CollectionKanban
      v-else-if="collectionMeta && layout === 'kanban'"
      :collection="collectionMeta"
      :items="items"
      :loading="loading"
      :relation-lookups="relationLookups"
      @edit="openEdit"
      @create-with-defaults="openCreateWithDefaults"
      @move-item="handleMoveItem"
    />

    <CollectionCalendar
      v-else-if="collectionMeta && layout === 'calendar'"
      :collection="collectionMeta"
      :items="items"
      :loading="loading"
      @edit="openEdit"
      @create-with-defaults="openCreateWithDefaults"
    />

    <!-- Floating Bulk Selection Bar -->
    <div
      v-if="selectedKeys.length > 0"
      class="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-[8px] border border-control bg-primary px-4 py-2 text-xs text-primary-ink shadow-lg"
    >
      <span class="tabular-nums font-medium">{{ selectedKeys.length }} selected</span>
      <span class="h-3.5 w-px bg-primary-ink/25" />
      <button
        type="button"
        class="inline-flex items-center gap-1 font-medium text-negative hover:opacity-80 cursor-pointer"
        @click="bulkDeleteOpen = true"
      >
        <Trash2 class="h-3.5 w-3.5" />
        <span>Delete selected</span>
      </button>
      <button
        type="button"
        class="rounded p-1 text-primary-ink/70 hover:text-primary-ink cursor-pointer"
        aria-label="Clear selection"
        @click="selectedKeys = []"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <ItemDrawer
      v-if="collectionMeta"
      v-model:open="drawerOpen"
      :collection="collectionMeta"
      :item="editingItem"
      :initial-values="createDefaults"
      @saved="handleSaved"
    />

    <StatusEditorDialog
      v-if="collectionMeta && statusField"
      v-model:open="statusEditorOpen"
      :collection="collectionMeta"
      :field="statusField"
      @saved="handleStatusesSaved"
    />

    <Dialog
      :open="Boolean(deleteTarget)"
      title="Delete record?"
      :description="`Are you sure you want to delete this item from ${props.collection}? This action cannot be undone.`"
      @update:open="(open) => !open && (deleteTarget = null)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="deleteTarget = null">Cancel</Button>
        <Button variant="destructive" :disabled="deleting" @click="confirmDelete">
          {{ deleting ? "Deleting..." : "Delete" }}
        </Button>
      </div>
    </Dialog>

    <Dialog
      :open="bulkDeleteOpen"
      :title="`Delete ${selectedKeys.length} records?`"
      :description="`Selected records in ${props.collection} will be permanently deleted from D1.`"
      @update:open="(open) => (bulkDeleteOpen = open)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="bulkDeleteOpen = false">Cancel</Button>
        <Button variant="destructive" :disabled="deleting" @click="confirmBulkDelete">
          {{ deleting ? "Deleting..." : `Delete ${selectedKeys.length}` }}
        </Button>
      </div>
    </Dialog>

    <Dialog
      :open="importOpen"
      :title="`Import records into ${props.collection}`"
      description="Upload a .csv or .json file or paste rows below to insert sequentially into D1."
      @update:open="(open) => (importOpen = open)"
    >
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="inline-flex rounded-[6px] border border-line bg-subtle p-0.5 text-xs">
            <button
              type="button"
              @click="importFormat = 'csv'"
              :class="[
                'rounded-[4px] px-2.5 py-1 font-medium cursor-pointer',
                importFormat === 'csv' ? 'bg-surface text-ink shadow-2xs' : 'text-muted',
              ]"
            >
              CSV
            </button>
            <button
              type="button"
              @click="importFormat = 'json'"
              :class="[
                'rounded-[4px] px-2.5 py-1 font-medium cursor-pointer',
                importFormat === 'json' ? 'bg-surface text-ink shadow-2xs' : 'text-muted',
              ]"
            >
              JSON
            </button>
          </div>

          <input
            ref="importFileInput"
            type="file"
            accept=".csv,.json,text/csv,application/json"
            class="hidden"
            @change="onImportFileChange"
          />
          <Button variant="outline" size="sm" @click="importFileInput?.click()">
            <Upload class="h-3 w-3" />
            <span>Choose File</span>
          </Button>
        </div>

        <textarea
          v-model="importText"
          rows="7"
          spellcheck="false"
          :placeholder="
            importFormat === 'csv'
              ? 'name,slug,color\nEdge,edge,#d9580e'
              : '[{\n  &quot;name&quot;: &quot;Edge&quot;,\n  &quot;slug&quot;: &quot;edge&quot;\n}]'
          "
          class="block w-full resize-y rounded-[6px] border border-control bg-surface p-3 font-mono text-xs text-ink placeholder:text-faint focus:border-ink focus:outline-none"
        />

        <div
          v-if="parsedImportPreview.parseError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ parsedImportPreview.parseError }}
        </div>
        <div
          v-else-if="parsedImportPreview.rows.length > 0"
          class="rounded-[6px] border border-line bg-subtle px-3 py-2 text-xs text-muted"
        >
          Ready to import <strong class="text-ink">{{ parsedImportPreview.rows.length }}</strong>
          rows · Matched columns:
          <code class="font-mono text-ink">
            {{ parsedImportPreview.matchedColumns.join(", ") || "none" }}
          </code>
        </div>

        <div
          v-if="importResult"
          class="rounded-[6px] border border-line bg-subtle px-3 py-2 text-xs"
        >
          <span class="font-medium text-positive">{{ importResult.imported }} imported</span>
          <span v-if="importResult.failed > 0" class="ml-2 font-medium text-negative-ink">
            · {{ importResult.failed }} failed ({{ importResult.lastError }})
          </span>
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <Button variant="outline" @click="importOpen = false">Close</Button>
          <Button
            :disabled="importing || parsedImportPreview.rows.length === 0"
            @click="runBulkImport"
          >
            {{ importing ? "Importing..." : `Import ${parsedImportPreview.rows.length} rows` }}
          </Button>
        </div>
      </div>
    </Dialog>
  </div>
</template>
