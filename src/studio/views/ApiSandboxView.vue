<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import {
  AlertTriangle,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-vue-next";
import type { CollectionSchema, FieldMeta } from "@shared/types";
import { apiFetchRaw, type RawApiResponse, type SandboxAuthMode } from "@/lib/api";
import {
  buildSamplePayload,
  buildSandboxUrl,
  generateSnippets,
  SANDBOX_FILTER_OPS,
  type SandboxMethod,
  type SandboxRequestConfig,
} from "@/lib/sandbox";
import { useSchemaStore } from "@/stores/schema";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import Select from "@/components/ui/Select.vue";
import SplitPane from "@/components/ui/SplitPane.vue";

interface RecentRequestEntry {
  id: string;
  config: SandboxRequestConfig;
  url: string;
  authMode: SandboxAuthMode;
  response: RawApiResponse;
}

const route = useRoute();
const schemaStore = useSchemaStore();

const config = reactive<SandboxRequestConfig>({
  method: "GET",
  collection: "",
  itemId: "",
  fields: "*",
  filterLogic: "_and",
  filters: [],
  search: "",
  sortField: "",
  sortDir: "asc",
  limit: 10,
  offset: 0,
  aggregateOp: "",
  aggregateField: "*",
  groupBy: "",
  bodyText: "{}",
});

const authMode = ref<SandboxAuthMode>("session");
const customToken = ref("");
const aggregateOpen = ref(false);
const responseTab = ref<"response" | "snippets" | "headers">("response");
const snippetLang = ref<"curl" | "typescript" | "javascript">("curl");

const sending = ref(false);
const sendError = ref<string | null>(null);
const response = ref<RawApiResponse | null>(null);
const recentRequests = ref<RecentRequestEntry[]>([]);

const copiedUrl = ref(false);
const copiedResponse = ref(false);
const copiedSnippet = ref(false);

let filterCounter = 0;

function nextFilterId(): string {
  filterCounter += 1;
  return `flt_${filterCounter}`;
}

const collections = computed(() => schemaStore.userCollections.value);

const selectedCollection = computed<CollectionSchema | null>(() => {
  if (!config.collection) return null;
  return collections.value.find((c) => c.collection === config.collection) ?? null;
});

function pickInitialCollection() {
  if (collections.value.length === 0) return;
  const requested = typeof route.query.collection === "string" ? route.query.collection : "";
  if (requested && collections.value.some((c) => c.collection === requested)) {
    config.collection = requested;
    return;
  }
  if (!config.collection || !collections.value.some((c) => c.collection === config.collection)) {
    config.collection = collections.value[0]!.collection;
  }
}

watch(
  collections,
  () => {
    pickInitialCollection();
  },
  { immediate: true }
);

watch(
  () => route.query.collection,
  (next) => {
    if (typeof next === "string" && collections.value.some((c) => c.collection === next)) {
      config.collection = next;
    }
  }
);

watch(
  () => config.collection,
  (nextCol, prevCol) => {
    if (!nextCol || nextCol === prevCol) return;
    config.itemId = "";
    config.fields = "*";
    config.filters = [];
    config.search = "";
    config.sortField = "";
    config.aggregateOp = "";
    config.aggregateField = "*";
    config.groupBy = "";
    if (selectedCollection.value) {
      config.bodyText = JSON.stringify(buildSamplePayload(selectedCollection.value), null, 2);
    }
  }
);

watch(
  () => config.method,
  (nextMethod) => {
    if ((nextMethod === "POST" || nextMethod === "PATCH") && selectedCollection.value) {
      if (!config.bodyText.trim() || config.bodyText.trim() === "{}") {
        config.bodyText = JSON.stringify(buildSamplePayload(selectedCollection.value), null, 2);
      }
    }
  }
);

const isSingleItemMode = computed(
  () =>
    config.itemId.trim().length > 0 &&
    (config.method === "GET" || config.method === "PATCH" || config.method === "DELETE")
);

const relationFieldChips = computed(() => {
  const col = selectedCollection.value;
  if (!col) return [] as Array<{ expr: string; label: string }>;

  const chips: Array<{ expr: string; label: string }> = [];
  const seen = new Set<string>();
  const allRelations = schemaStore.state.snapshot?.relations ?? col.relations;

  for (const rel of allRelations) {
    if (rel.manyCollection === col.collection) {
      const expr = `${rel.manyField}.*`;
      if (!seen.has(expr)) {
        seen.add(expr);
        chips.push({ expr, label: `${rel.manyField}.* (${rel.oneCollection})` });
      }
      const targetCol = schemaStore.state.snapshot?.collections[rel.oneCollection];
      const nameField = targetCol?.fields.find(
        (f) => f.name === "name" || f.name === "title" || f.name === "email"
      );
      if (nameField) {
        const subExpr = `${rel.manyField}.${nameField.name}`;
        if (!seen.has(subExpr)) {
          seen.add(subExpr);
          chips.push({ expr: subExpr, label: subExpr });
        }
      }
    } else if (rel.oneCollection === col.collection) {
      const key = rel.oneField || rel.manyCollection;
      const expr = `${key}.*`;
      if (!seen.has(expr)) {
        seen.add(expr);
        chips.push({ expr, label: `${key}.* (O2M)` });
      }
    }
  }

  return chips;
});

const filterFieldOptions = computed(() => {
  const col = selectedCollection.value;
  if (!col) return [] as Array<{ value: string; label: string; fieldMeta?: FieldMeta }>;

  const options: Array<{ value: string; label: string; fieldMeta?: FieldMeta }> = col.fields.map(
    (f) => ({
      value: f.name,
      label: f.name,
      fieldMeta: f,
    })
  );

  for (const rel of col.relations) {
    if (rel.manyCollection !== col.collection) continue;
    const targetCol = schemaStore.state.snapshot?.collections[rel.oneCollection];
    if (!targetCol) continue;
    for (const tf of targetCol.fields) {
      if (tf.isPrimaryKey || tf.dataType === "string" || tf.name === "slug") {
        options.push({
          value: `${rel.manyField}.${tf.name}`,
          label: `${rel.manyField}.${tf.name} (${rel.oneCollection})`,
          fieldMeta: tf,
        });
      }
    }
  }

  return options;
});

const numericOrAllFields = computed(() => {
  const col = selectedCollection.value;
  if (!col) return [] as FieldMeta[];
  return col.fields;
});

const currentFieldsList = computed(() =>
  config.fields
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

function toggleFieldChip(expr: string) {
  const list = [...currentFieldsList.value];
  if (expr === "*") {
    config.fields = "*";
    return;
  }

  const withoutStar = list.filter((item) => item !== "*");
  if (withoutStar.includes(expr)) {
    const next = withoutStar.filter((item) => item !== expr);
    config.fields = next.length > 0 ? next.join(",") : "*";
  } else {
    if (expr.includes(".")) {
      const base = list.length === 0 ? ["*"] : list;
      config.fields = [...base, expr].join(",");
    } else {
      config.fields = [...withoutStar, expr].join(",");
    }
  }
}

function isFieldSelected(expr: string): boolean {
  return currentFieldsList.value.includes(expr);
}

function addFilterRow() {
  const defaultField =
    selectedCollection.value?.fields.find((f) => !f.isPrimaryKey)?.name ??
    selectedCollection.value?.fields[0]?.name ??
    "id";
  config.filters.push({
    id: nextFilterId(),
    field: defaultField,
    op: "_eq",
    value: "",
  });
}

function removeFilterRow(id: string) {
  config.filters = config.filters.filter((r) => r.id !== id);
}

function filterNeedsValue(op: string): boolean {
  return SANDBOX_FILTER_OPS.find((o) => o.value === op)?.needsValue ?? true;
}

function fieldMetaForFilter(fieldPath: string): FieldMeta | undefined {
  return filterFieldOptions.value.find((o) => o.value === fieldPath)?.fieldMeta;
}

const bodyValidation = computed(() => {
  if (config.method !== "POST" && config.method !== "PATCH") {
    return { valid: true, error: null as string | null };
  }
  const trimmed = config.bodyText.trim();
  if (!trimmed) {
    return { valid: false, error: "Request body cannot be empty." };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { valid: false, error: "JSON body must be an object." };
    }
    return { valid: true, error: null };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
});

function formatBodyJson() {
  try {
    const parsed = JSON.parse(config.bodyText);
    config.bodyText = JSON.stringify(parsed, null, 2);
  } catch {
    // ignore if invalid JSON
  }
}

function resetSampleBody() {
  if (!selectedCollection.value) return;
  config.bodyText = JSON.stringify(buildSamplePayload(selectedCollection.value), null, 2);
}

const builtUrl = computed(() => buildSandboxUrl(config));

const origin = computed(() =>
  typeof window !== "undefined" ? window.location.origin : "http://localhost:5173"
);

const snippets = computed(() =>
  generateSnippets({
    origin: origin.value,
    urlPath: builtUrl.value,
    method: config.method,
    authMode: authMode.value,
    customToken: customToken.value,
    bodyText: config.bodyText,
    collection: config.collection,
  })
);

const activeSnippetCode = computed(() => snippets.value[snippetLang.value]);

const formattedResponseText = computed(() => {
  if (!response.value) return "";
  if (response.value.json !== null) {
    return JSON.stringify(response.value.json, null, 2);
  }
  return response.value.rawText || "(empty body)";
});

const responseItemCount = computed<number | null>(() => {
  const json = response.value?.json;
  if (json && typeof json === "object" && "data" in json) {
    const data = (json as { data?: unknown }).data;
    if (Array.isArray(data)) return data.length;
  }
  return null;
});

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function statusBadgeVariant(status: number): "positive" | "warning" | "negative" {
  if (status >= 200 && status < 300) return "positive";
  if (status >= 400 && status < 500) return "warning";
  return "negative";
}

function methodSelectClass(method: SandboxMethod): string {
  switch (method) {
    case "GET":
      return "text-positive-ink bg-positive-bg border-positive-border";
    case "POST":
      return "text-accent-ink bg-accent-soft border-accent-border";
    case "PATCH":
      return "text-accent-ink bg-accent-soft border-accent-border";
    case "DELETE":
      return "text-negative-ink bg-negative-bg border-negative-border";
  }
}

function applyPreset(preset: "relations" | "filtered" | "aggregate" | "create") {
  const col = selectedCollection.value;
  if (!col) return;

  if (preset === "relations") {
    config.method = "GET";
    config.itemId = "";
    config.aggregateOp = "";
    config.groupBy = "";
    config.filters = [];
    config.search = "";
    const firstRel = relationFieldChips.value[0]?.expr;
    config.fields = firstRel ? `*,${firstRel}` : "*";
    config.limit = 10;
    config.offset = 0;
    return;
  }

  if (preset === "filtered") {
    config.method = "GET";
    config.itemId = "";
    config.aggregateOp = "";
    config.groupBy = "";
    const statusField = col.fields.find((f) => f.choices && f.choices.length > 0);
    const fallbackField = col.fields.find((f) => !f.isPrimaryKey) ?? col.fields[0];
    if (statusField && statusField.choices?.[0]) {
      config.filters = [
        {
          id: nextFilterId(),
          field: statusField.name,
          op: "_eq",
          value: statusField.choices[0].value,
        },
      ];
    } else if (fallbackField) {
      config.filters = [
        {
          id: nextFilterId(),
          field: fallbackField.name,
          op: "_nnull",
          value: "",
        },
      ];
    }
    return;
  }

  if (preset === "aggregate") {
    config.method = "GET";
    config.itemId = "";
    config.filters = [];
    config.fields = "*";
    config.aggregateOp = "count";
    config.aggregateField = "*";
    const groupCandidate = col.fields.find(
      (f) => (f.choices && f.choices.length > 0) || f.name.endsWith("_id")
    );
    config.groupBy = groupCandidate?.name ?? "";
    aggregateOpen.value = true;
    return;
  }

  if (preset === "create") {
    config.method = "POST";
    config.itemId = "";
    resetSampleBody();
  }
}

async function sendRequest() {
  if (!config.collection || sending.value) return;
  sendError.value = null;

  if ((config.method === "PATCH" || config.method === "DELETE") && !config.itemId.trim()) {
    sendError.value = `${config.method} requires a target record :id.`;
    return;
  }

  if ((config.method === "POST" || config.method === "PATCH") && !bodyValidation.value.valid) {
    sendError.value = bodyValidation.value.error || "Invalid JSON request body.";
    return;
  }

  sending.value = true;
  try {
    const url = builtUrl.value;
    const init: RequestInit & { authMode: SandboxAuthMode; customToken?: string } = {
      method: config.method,
      authMode: authMode.value,
      customToken: customToken.value,
    };
    if (config.method === "POST" || config.method === "PATCH") {
      init.body = config.bodyText;
    }

    const res = await apiFetchRaw(url, init);
    response.value = res;
    responseTab.value = "response";

    const snapshotConfig: SandboxRequestConfig = {
      ...config,
      filters: config.filters.map((f) => ({ ...f })),
    };
    recentRequests.value = [
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        config: snapshotConfig,
        url,
        authMode: authMode.value,
        response: res,
      },
      ...recentRequests.value,
    ].slice(0, 6);

    if (res.ok && config.method !== "GET") {
      schemaStore.fetchSchema(true).catch(() => {});
    }
  } catch (err) {
    sendError.value = err instanceof Error ? err.message : "Network error sending request.";
  } finally {
    sending.value = false;
  }
}

function restoreRecent(entry: RecentRequestEntry) {
  Object.assign(config, {
    ...entry.config,
    filters: entry.config.filters.map((f) => ({ ...f })),
  });
  authMode.value = entry.authMode;
  response.value = entry.response;
  sendError.value = null;
  if (entry.config.aggregateOp) {
    aggregateOpen.value = true;
  }
}

async function copyUrl() {
  await navigator.clipboard.writeText(`${origin.value}${builtUrl.value}`);
  copiedUrl.value = true;
  setTimeout(() => {
    copiedUrl.value = false;
  }, 1400);
}

async function copyResponse() {
  if (!response.value) return;
  await navigator.clipboard.writeText(formattedResponseText.value);
  copiedResponse.value = true;
  setTimeout(() => {
    copiedResponse.value = false;
  }, 1400);
}

async function copySnippet() {
  await navigator.clipboard.writeText(activeSnippetCode.value);
  copiedSnippet.value = true;
  setTimeout(() => {
    copiedSnippet.value = false;
  }, 1400);
}

function onGlobalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    sendRequest();
  }
}

onMounted(() => window.addEventListener("keydown", onGlobalKeydown));
onUnmounted(() => window.removeEventListener("keydown", onGlobalKeydown));
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Title & Auth Mode Bar -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">API Sandbox</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Build collection queries, test RBAC permissions across roles, and export typed client snippets.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2.5">
        <div
          class="inline-flex h-8 items-center rounded-[6px] border border-line bg-subtle p-0.5 text-xs"
        >
          <button
            v-for="mode in (['session', 'public', 'token'] as const)"
            :key="mode"
            type="button"
            @click="authMode = mode"
            :class="[
              'h-7 rounded-[4px] px-2.5 font-medium capitalize transition-colors cursor-pointer',
              authMode === mode
                ? 'bg-surface text-ink shadow-2xs'
                : 'text-muted hover:text-ink',
            ]"
          >
            {{ mode === "session" ? "Session" : mode === "public" ? "Public" : "Bearer Token" }}
          </button>
        </div>

        <div v-if="authMode === 'token'" class="relative">
          <KeyRound class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-faint" />
          <input
            v-model="customToken"
            type="password"
            placeholder="Paste static API token..."
            class="h-8 w-52 rounded-[6px] border border-control bg-surface pl-8 pr-2.5 font-mono text-xs text-ink placeholder:text-faint focus:border-ink focus:outline-none"
          />
        </div>
      </div>
    </div>

    <!-- Request Target Bar -->
    <Card class="overflow-hidden">
      <div class="flex flex-wrap items-center gap-2 p-3">
        <Select
          aria-label="HTTP method"
          :class="`w-28 font-mono text-xs font-semibold ${methodSelectClass(config.method)}`"
          :model-value="config.method"
          :options="[
            { label: 'GET', value: 'GET' },
            { label: 'POST', value: 'POST' },
            { label: 'PATCH', value: 'PATCH' },
            { label: 'DELETE', value: 'DELETE' },
          ]"
          @update:model-value="(val) => val && (config.method = val as SandboxMethod)"
        />

        <Select
          aria-label="Target collection"
          class="w-48 font-mono text-xs"
          placeholder="No collections available"
          :model-value="config.collection || null"
          :options="
            collections.map((col) => ({
              label: `${col.collection} (${col.rowCount ?? 0})`,
              value: col.collection,
            }))
          "
          @update:model-value="(val) => (config.collection = val ?? '')"
        />

        <input
          v-if="config.method !== 'POST'"
          v-model="config.itemId"
          type="text"
          :placeholder="config.method === 'GET' ? 'optional :id' : 'required :id'"
          class="h-8 w-32 rounded-[6px] border border-control bg-surface px-2.5 font-mono text-xs text-ink placeholder:text-faint focus:border-ink focus:outline-none"
        />

        <div
          class="flex h-8 min-w-[200px] flex-1 items-center justify-between gap-2 rounded-[6px] border border-rule bg-subtle px-3"
        >
          <code class="truncate font-mono text-xs text-ink">
            {{ builtUrl }}
          </code>
          <button
            type="button"
            @click="copyUrl"
            class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-raised hover:text-ink cursor-pointer"
          >
            <Check v-if="copiedUrl" class="h-3 w-3 text-positive" />
            <Copy v-else class="h-3 w-3" />
            <span>{{ copiedUrl ? "Copied" : "Copy URL" }}</span>
          </button>
        </div>

        <Button size="md" :disabled="sending || !config.collection" @click="sendRequest">
          <Play class="h-3.5 w-3.5" />
          <span>{{ sending ? "Sending..." : "Send" }}</span>
          <kbd class="ml-0.5 rounded bg-primary-ink/15 px-1.5 py-0.5 font-mono text-[10px] text-primary-ink/80">
            ⌘↵
          </kbd>
        </Button>
      </div>

      <!-- Schema-Aware Quick Presets -->
      <div
        class="flex flex-wrap items-center gap-1.5 border-t border-rule bg-subtle px-3 py-2"
      >
        <span class="mr-1 flex items-center gap-1 text-[11px] font-medium text-faint">
          <Sparkles class="h-3 w-3 text-accent" />
          Presets:
        </span>
        <button
          type="button"
          @click="applyPreset('relations')"
          class="inline-flex h-6 items-center rounded-[4px] border border-line bg-surface px-2 text-[11px] font-medium text-muted hover:border-control hover:text-ink cursor-pointer"
        >
          List + relations
        </button>
        <button
          type="button"
          @click="applyPreset('filtered')"
          class="inline-flex h-6 items-center rounded-[4px] border border-line bg-surface px-2 text-[11px] font-medium text-muted hover:border-control hover:text-ink cursor-pointer"
        >
          Filtered
        </button>
        <button
          type="button"
          @click="applyPreset('aggregate')"
          class="inline-flex h-6 items-center rounded-[4px] border border-line bg-surface px-2 text-[11px] font-medium text-muted hover:border-control hover:text-ink cursor-pointer"
        >
          Aggregate
        </button>
        <button
          type="button"
          @click="applyPreset('create')"
          class="inline-flex h-6 items-center rounded-[4px] border border-line bg-surface px-2 text-[11px] font-medium text-muted hover:border-control hover:text-ink cursor-pointer"
        >
          Create sample
        </button>
      </div>
    </Card>

    <div
      v-if="sendError"
      class="rounded-[6px] border border-negative-border bg-negative-bg px-4 py-2.5 font-mono text-xs text-negative-ink"
    >
      {{ sendError }}
    </div>

    <!-- Main Workbench Split Pane -->
    <SplitPane
      direction="horizontal"
      :initial-ratio="50"
      :min-ratio="30"
      :max-ratio="70"
      storage-key="flatbase:sandbox-split"
    >
      <template #first>
      <!-- Left: Request / Query Builder -->
      <Card class="h-full overflow-hidden">
        <div
          class="flex items-center justify-between border-b border-rule bg-subtle px-4 py-2.5 text-xs text-muted"
        >
          <span class="flex items-center gap-1.5 font-medium text-ink">
            <Braces class="h-3.5 w-3.5 text-accent" />
            <span>
              {{
                config.method === "GET"
                  ? "Query Builder"
                  : config.method === "DELETE"
                    ? "Delete Target"
                    : "JSON Request Body"
              }}
            </span>
          </span>
          <span class="font-mono text-[11px] text-faint">
            {{ authMode === "public" ? "Public (no auth)" : authMode === "token" ? "Static token" : "Active session" }}
          </span>
        </div>

        <!-- GET Query Controls -->
        <div v-if="config.method === 'GET'" class="divide-y divide-rule">
          <!-- Fields & Relations -->
          <div class="space-y-2.5 p-4">
            <div class="flex items-center justify-between">
              <label class="text-xs font-medium text-ink">Fields &amp; Relations</label>
              <span class="font-mono text-[11px] text-faint">?fields=...</span>
            </div>
            <input
              v-model="config.fields"
              type="text"
              placeholder="*,author_id.name"
              class="h-8 w-full rounded-[6px] border border-control bg-surface px-2.5 font-mono text-xs text-ink placeholder:text-faint focus:border-ink focus:outline-none"
            />
            <div v-if="selectedCollection" class="flex flex-wrap gap-1.5">
              <button
                type="button"
                @click="toggleFieldChip('*')"
                :class="[
                  'inline-flex h-6 items-center rounded-[4px] border px-2 font-mono text-[11px] transition-colors cursor-pointer',
                  isFieldSelected('*')
                    ? 'border-primary bg-primary text-primary-ink'
                    : 'border-line bg-subtle text-muted hover:text-ink',
                ]"
              >
                *
              </button>
              <button
                v-for="field in selectedCollection.fields"
                :key="field.name"
                type="button"
                @click="toggleFieldChip(field.name)"
                :class="[
                  'inline-flex h-6 items-center rounded-[4px] border px-2 font-mono text-[11px] transition-colors cursor-pointer',
                  isFieldSelected(field.name)
                    ? 'border-primary bg-primary text-primary-ink'
                    : 'border-line bg-subtle text-muted hover:text-ink',
                ]"
              >
                {{ field.name }}
              </button>
            </div>
            <div v-if="relationFieldChips.length > 0" class="flex flex-wrap items-center gap-1.5 pt-1">
              <span class="text-[11px] text-faint">Expand:</span>
              <button
                v-for="relChip in relationFieldChips"
                :key="relChip.expr"
                type="button"
                @click="toggleFieldChip(relChip.expr)"
                :class="[
                  'inline-flex h-6 items-center rounded-[4px] border px-2 font-mono text-[11px] transition-colors cursor-pointer',
                  isFieldSelected(relChip.expr)
                    ? 'border-accent bg-accent-soft text-accent-ink'
                    : 'border-line bg-surface text-muted hover:border-control hover:text-ink',
                ]"
              >
                {{ relChip.label }}
              </button>
            </div>
          </div>

          <!-- List-Only Controls -->
          <template v-if="!isSingleItemMode">
            <!-- Structured Filters -->
            <div class="space-y-2.5 p-4">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                  <span class="text-xs font-medium text-ink">Filter Rules</span>
                  <div
                    v-if="config.filters.length > 1"
                    class="inline-flex rounded-[4px] border border-line bg-subtle p-0.5 text-[10px] font-mono"
                  >
                    <button
                      type="button"
                      @click="config.filterLogic = '_and'"
                      :class="[
                        'rounded px-1.5 py-0.5 cursor-pointer',
                        config.filterLogic === '_and'
                          ? 'bg-surface font-semibold text-ink shadow-2xs'
                          : 'text-faint',
                      ]"
                    >
                      AND
                    </button>
                    <button
                      type="button"
                      @click="config.filterLogic = '_or'"
                      :class="[
                        'rounded px-1.5 py-0.5 cursor-pointer',
                        config.filterLogic === '_or'
                          ? 'bg-surface font-semibold text-ink shadow-2xs'
                          : 'text-faint',
                      ]"
                    >
                      OR
                    </button>
                  </div>
                </div>

                <Button variant="outline" size="sm" @click="addFilterRow">
                  <Plus class="h-3 w-3" />
                  <span>Add filter</span>
                </Button>
              </div>

              <p v-if="config.filters.length === 0" class="text-xs text-faint">
                No filters active. Add a condition to build a <code class="font-mono">?filter=</code> JSON AST.
              </p>

              <div v-else class="space-y-2">
                <div
                  v-for="row in config.filters"
                  :key="row.id"
                  class="flex flex-wrap items-center gap-1.5"
                >
                  <Select
                    aria-label="Filter field"
                    class="min-w-[130px] flex-1 font-mono text-xs"
                    :model-value="row.field"
                    :options="filterFieldOptions"
                    @update:model-value="(val) => val && (row.field = val)"
                  />

                  <Select
                    aria-label="Filter operator"
                    class="w-36 font-mono text-xs"
                    :model-value="row.op"
                    :options="SANDBOX_FILTER_OPS.map((op) => ({ label: op.value, value: op.value }))"
                    @update:model-value="
                      (val) =>
                        val && (row.op = val as SandboxRequestConfig['filters'][number]['op'])
                    "
                  />

                  <template v-if="filterNeedsValue(row.op)">
                    <Select
                      v-if="fieldMetaForFilter(row.field)?.choices?.length"
                      aria-label="Filter value"
                      class="min-w-[110px] flex-1 text-xs"
                      :nullable="true"
                      placeholder="Select value..."
                      :model-value="row.value || null"
                      :options="
                        (fieldMetaForFilter(row.field)?.choices ?? []).map((choice) => ({
                          label: `${choice.text} (${choice.value})`,
                          value: choice.value,
                        }))
                      "
                      @update:model-value="(val) => (row.value = val ?? '')"
                    />
                    <input
                      v-else
                      v-model="row.value"
                      type="text"
                      :placeholder="row.op === '_in' || row.op === '_nin' ? 'a, b, c' : 'value'"
                      class="h-8 min-w-[110px] flex-1 rounded-[6px] border border-control bg-surface px-2 font-mono text-xs text-ink placeholder:text-faint focus:border-ink focus:outline-none"
                    />
                  </template>

                  <button
                    type="button"
                    aria-label="Remove filter"
                    @click="removeFilterRow(row.id)"
                    class="flex h-8 w-8 items-center justify-center rounded-[6px] text-faint hover:bg-negative-bg hover:text-negative-ink cursor-pointer"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <!-- Search, Sort, Pagination -->
            <div class="grid gap-3 p-4 sm:grid-cols-2">
              <div class="space-y-1 sm:col-span-2">
                <label class="text-xs font-medium text-ink">Full-text Search</label>
                <input
                  v-model="config.search"
                  type="text"
                  placeholder="Matches string & text columns..."
                  class="h-8 w-full rounded-[6px] border border-control bg-surface px-2.5 text-xs text-ink placeholder:text-faint focus:border-ink focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label class="text-xs font-medium text-ink">Sort</label>
                <div class="flex gap-1.5">
                  <Select
                    aria-label="Sort field"
                    class="flex-1 font-mono text-xs"
                    :model-value="config.sortField"
                    :options="[
                      { label: 'Default (PK DESC)', value: '' },
                      ...numericOrAllFields.map((field) => ({
                        label: field.name,
                        value: field.name,
                      })),
                    ]"
                    @update:model-value="(val) => (config.sortField = val ?? '')"
                  />
                  <button
                    type="button"
                    :disabled="!config.sortField"
                    @click="config.sortDir = config.sortDir === 'asc' ? 'desc' : 'asc'"
                    class="h-8 rounded-[6px] border border-control bg-subtle px-2.5 font-mono text-xs font-medium text-ink disabled:opacity-45 cursor-pointer"
                  >
                    {{ config.sortDir.toUpperCase() }}
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div class="space-y-1">
                  <label class="text-xs font-medium text-ink">Limit</label>
                  <input
                    v-model.number="config.limit"
                    type="number"
                    min="1"
                    max="100"
                    class="h-8 w-full rounded-[6px] border border-control bg-surface px-2.5 font-mono text-xs text-ink focus:border-ink focus:outline-none"
                  />
                </div>
                <div class="space-y-1">
                  <label class="text-xs font-medium text-ink">Offset</label>
                  <input
                    v-model.number="config.offset"
                    type="number"
                    min="0"
                    class="h-8 w-full rounded-[6px] border border-control bg-surface px-2.5 font-mono text-xs text-ink focus:border-ink focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <!-- Collapsible Aggregation -->
            <div class="p-4">
              <button
                type="button"
                @click="aggregateOpen = !aggregateOpen"
                class="flex w-full items-center justify-between text-xs font-medium text-ink cursor-pointer"
              >
                <span class="flex items-center gap-1.5">
                  <ChevronDown v-if="aggregateOpen" class="h-3.5 w-3.5 text-faint" />
                  <ChevronRight v-else class="h-3.5 w-3.5 text-faint" />
                  <span>Aggregation &amp; Group By</span>
                </span>
                <Badge v-if="config.aggregateOp" variant="accent" class="font-mono text-[10px]">
                  {{ config.aggregateOp }}({{ config.aggregateField || "*" }})
                </Badge>
              </button>

              <div v-if="aggregateOpen" class="mt-3 grid gap-2 sm:grid-cols-3">
                <div class="space-y-1">
                  <label class="text-[11px] text-muted">Function</label>
                  <Select
                    aria-label="Aggregate function"
                    class="font-mono text-xs"
                    :model-value="config.aggregateOp"
                    :options="[
                      { label: 'None', value: '' },
                      { label: 'count', value: 'count' },
                      { label: 'sum', value: 'sum' },
                      { label: 'avg', value: 'avg' },
                      { label: 'min', value: 'min' },
                      { label: 'max', value: 'max' },
                    ]"
                    @update:model-value="
                      (val) => (config.aggregateOp = (val ?? '') as SandboxRequestConfig['aggregateOp'])
                    "
                  />
                </div>

                <div class="space-y-1">
                  <label class="text-[11px] text-muted">Field</label>
                  <Select
                    aria-label="Aggregate field"
                    class="font-mono text-xs"
                    :disabled="!config.aggregateOp"
                    :model-value="config.aggregateField"
                    :options="[
                      { label: '*', value: '*' },
                      ...numericOrAllFields.map((field) => ({
                        label: field.name,
                        value: field.name,
                      })),
                    ]"
                    @update:model-value="(val) => val && (config.aggregateField = val)"
                  />
                </div>

                <div class="space-y-1">
                  <label class="text-[11px] text-muted">Group By</label>
                  <Select
                    aria-label="Group by field"
                    class="font-mono text-xs"
                    :disabled="!config.aggregateOp"
                    :model-value="config.groupBy"
                    :options="[
                      { label: 'None', value: '' },
                      ...numericOrAllFields.map((field) => ({
                        label: field.name,
                        value: field.name,
                      })),
                    ]"
                    @update:model-value="(val) => (config.groupBy = val ?? '')"
                  />
                </div>
              </div>
            </div>
          </template>
        </div>

        <!-- POST / PATCH JSON Body Editor -->
        <div v-else-if="config.method === 'POST' || config.method === 'PATCH'" class="space-y-3 p-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Button variant="outline" size="sm" @click="resetSampleBody">
                <Sparkles class="h-3 w-3 text-accent" />
                <span>Generate sample</span>
              </Button>
              <Button variant="outline" size="sm" @click="formatBodyJson">
                <span>Format JSON</span>
              </Button>
            </div>
            <Badge
              :variant="bodyValidation.valid ? 'positive' : 'negative'"
              class="font-mono text-[10px]"
            >
              {{ bodyValidation.valid ? "Valid JSON" : "Invalid JSON" }}
            </Badge>
          </div>

          <textarea
            v-model="config.bodyText"
            rows="14"
            spellcheck="false"
            class="block w-full resize-y rounded-[6px] border border-control bg-surface p-3 font-mono text-xs leading-relaxed text-ink focus:border-ink focus:outline-none"
          />

          <p v-if="!bodyValidation.valid" class="font-mono text-[11px] text-negative-ink">
            {{ bodyValidation.error }}
          </p>
        </div>

        <!-- DELETE Callout -->
        <div v-else class="p-4">
          <div
            class="flex items-start gap-3 rounded-[6px] border border-negative-border bg-negative-bg p-3.5 text-xs text-negative-ink"
          >
            <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" />
            <div class="space-y-1">
              <p class="font-semibold">Destructive Delete Request</p>
              <p class="leading-relaxed">
                Sending <code class="font-mono">DELETE {{ builtUrl }}</code> executes immediately
                against your Cloudflare D1 table and permanently deletes the record if allowed by
                RBAC rules.
              </p>
            </div>
          </div>
        </div>
      </Card>
      </template>

      <template #second>
      <!-- Right: Response & Snippets -->
      <Card class="flex h-full flex-col overflow-hidden">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-subtle px-4 py-2"
        >
          <div class="flex items-center gap-1">
            <button
              v-for="tab in (['response', 'snippets', 'headers'] as const)"
              :key="tab"
              type="button"
              @click="responseTab = tab"
              :class="[
                'rounded-[6px] px-2.5 py-1 text-xs font-medium capitalize transition-colors cursor-pointer',
                responseTab === tab
                  ? 'bg-surface text-ink shadow-2xs border border-line'
                  : 'text-muted hover:text-ink',
              ]"
            >
              {{ tab }}
            </button>
          </div>

          <div v-if="response" class="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <Badge :variant="statusBadgeVariant(response.status)" class="font-mono text-[11px]">
              {{ response.status }} {{ response.statusText || "" }}
            </Badge>
            <span class="text-muted">{{ response.durationMs }} ms</span>
            <span class="text-control">·</span>
            <span class="text-muted">{{ formatBytes(response.sizeBytes) }}</span>
            <template v-if="responseItemCount !== null">
              <span class="text-control">·</span>
              <span class="text-ink font-medium">{{ responseItemCount }} items</span>
            </template>
          </div>
        </div>

        <!-- Response Body Tab -->
        <div v-if="responseTab === 'response'" class="flex flex-1 flex-col">
          <div
            v-if="response"
            class="flex items-center justify-end border-b border-rule bg-surface px-4 py-1.5"
          >
            <Button variant="ghost" size="sm" @click="copyResponse">
              <Check v-if="copiedResponse" class="h-3 w-3 text-positive" />
              <Copy v-else class="h-3 w-3" />
              <span>{{ copiedResponse ? "Copied" : "Copy JSON" }}</span>
            </Button>
          </div>

          <div v-if="!response" class="flex flex-1 flex-col items-center justify-center p-10 text-center">
            <Braces class="h-7 w-7 text-control" />
            <p class="mt-2.5 text-[13px] font-medium text-ink">Ready to send request</p>
            <p class="mt-1 max-w-xs text-xs text-faint">
              Configure fields, filters, or auth mode on the left and press
              <code class="font-mono">⌘↵</code> or click Send Request.
            </p>
          </div>

          <pre
            v-else
            class="max-h-[520px] flex-1 overflow-auto bg-surface p-4 font-mono text-xs leading-relaxed text-ink"
          >{{ formattedResponseText }}</pre>
        </div>

        <!-- Snippets Tab -->
        <div v-else-if="responseTab === 'snippets'" class="flex flex-1 flex-col">
          <div class="flex items-center justify-between border-b border-rule bg-surface px-4 py-2">
            <div class="flex items-center gap-1">
              <button
                v-for="lang in (['curl', 'typescript', 'javascript'] as const)"
                :key="lang"
                type="button"
                @click="snippetLang = lang"
                :class="[
                  'rounded-[4px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  snippetLang === lang
                    ? 'bg-primary text-primary-ink'
                    : 'bg-subtle text-muted hover:text-ink',
                ]"
              >
                {{ lang === "curl" ? "cURL" : lang === "typescript" ? "TypeScript" : "JavaScript" }}
              </button>
            </div>

            <Button variant="outline" size="sm" @click="copySnippet">
              <Check v-if="copiedSnippet" class="h-3 w-3 text-positive" />
              <Copy v-else class="h-3 w-3" />
              <span>{{ copiedSnippet ? "Copied" : "Copy" }}</span>
            </Button>
          </div>

          <pre
            class="max-h-[520px] flex-1 overflow-auto bg-surface p-4 font-mono text-xs leading-relaxed text-ink"
          >{{ activeSnippetCode }}</pre>
        </div>

        <!-- Headers Tab -->
        <div v-else class="flex-1 overflow-auto bg-surface">
          <div v-if="!response" class="p-8 text-center text-xs text-faint">
            Send a request to inspect response headers.
          </div>
          <table v-else class="w-full border-collapse text-left text-xs">
            <thead>
              <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                <th class="px-3 font-mono font-medium">Header</th>
                <th class="px-3 font-mono font-medium">Value</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-rule">
              <tr v-for="h in response.headers" :key="h.key" class="h-9 transition-colors hover:bg-subtle">
                <td class="whitespace-nowrap px-3 font-mono font-medium text-ink">
                  {{ h.key }}
                </td>
                <td class="break-all px-3 font-mono text-muted">
                  {{ h.value }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
      </template>
    </SplitPane>

    <!-- Recent Requests Bar -->
    <Card v-if="recentRequests.length > 0" class="overflow-hidden">
      <div class="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <span class="mr-1 text-xs font-medium text-faint">Recent:</span>
        <button
          v-for="entry in recentRequests"
          :key="entry.id"
          type="button"
          @click="restoreRecent(entry)"
          class="inline-flex max-w-[320px] items-center gap-1.5 rounded-[6px] border border-line bg-subtle px-2.5 py-1 text-xs hover:border-control hover:bg-surface cursor-pointer"
        >
          <span class="font-mono text-[10px] font-semibold text-ink">
            {{ entry.config.method }}
          </span>
          <span class="truncate font-mono text-[11px] text-muted">
            {{ entry.url }}
          </span>
          <Badge :variant="statusBadgeVariant(entry.response.status)" class="font-mono text-[10px]">
            {{ entry.response.status }}
          </Badge>
          <span class="tabular-nums text-[10px] text-faint">
            {{ entry.response.durationMs }}ms
          </span>
        </button>
      </div>
    </Card>
  </div>
</template>
