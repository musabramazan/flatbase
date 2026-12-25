<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Database,
  Loader2,
  ShieldCheck,
  Table2,
} from "lucide-vue-next";
import type { SchemaDiffResult } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import { humanizeName } from "@/lib/utils";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Badge from "@/components/ui/Badge.vue";
import Alert from "@/components/ui/Alert.vue";
import SegmentedControl from "@/components/ui/SegmentedControl.vue";

interface TargetInfo {
  origin: string;
  project_name: string;
  schema_version: number;
  collection_count: number;
  collections: string[];
}

interface PreviewResponse {
  origin: string;
  mode: "schema" | "data" | "both";
  schema_diff: SchemaDiffResult | null;
  data_plan: Array<{ collection: string; row_count: number; capped: boolean }>;
  total_rows: number;
  max_rows_per_collection: number;
}

interface RunResponse {
  origin: string;
  mode: "schema" | "data" | "both";
  schema: { applied_sql_count: number; skipped_destructive: number } | null;
  data: Array<{
    collection: string;
    total: number;
    inserted: number;
    skipped: number;
    failed: number;
    last_error: string | null;
  }>;
}

const schemaStore = useSchemaStore();

const targetUrl = ref("");
const targetApiKey = ref("");
const mode = ref<"schema" | "data" | "both">("schema");
const selectedCollections = ref<string[]>([]);

const testing = ref(false);
const targetInfo = ref<TargetInfo | null>(null);
const previewing = ref(false);
const preview = ref<PreviewResponse | null>(null);
const running = ref(false);
const runResult = ref<RunResponse | null>(null);
const errorMessage = ref<string | null>(null);

const userCollections = computed(() =>
  schemaStore.userCollections.value.filter((c) => c.type !== "view")
);

const safeSchemaOps = computed(() => {
  const diff = preview.value?.schema_diff;
  if (!diff) return [];
  return [
    ...diff.collectionsToCreate.map((name) => `Create table ${name}`),
    ...diff.fieldsToAdd.map((f) => `Add column ${f.collection}.${f.field} (${f.sqlType})`),
  ];
});

watch(
  userCollections,
  (cols) => {
    if (selectedCollections.value.length === 0 && cols.length > 0) {
      selectedCollections.value = cols.map((c) => c.collection);
    }
  },
  { immediate: true }
);

watch([targetUrl, targetApiKey], () => {
  targetInfo.value = null;
  preview.value = null;
  runResult.value = null;
});

watch([mode, selectedCollections], () => {
  preview.value = null;
  runResult.value = null;
});

const modeOptions = [
  { value: "schema", label: "Schema only" },
  { value: "both", label: "Schema + Data" },
  { value: "data", label: "Data only" },
];

const canConnect = computed(
  () => targetUrl.value.trim().length > 0 && targetApiKey.value.trim().length >= 8
);

const canPreview = computed(
  () => Boolean(targetInfo.value) && selectedCollections.value.length > 0
);

function toggleCollection(name: string) {
  const idx = selectedCollections.value.indexOf(name);
  if (idx === -1) {
    selectedCollections.value = [...selectedCollections.value, name];
  } else {
    selectedCollections.value = selectedCollections.value.filter((n) => n !== name);
  }
}

function selectAllCollections() {
  selectedCollections.value = userCollections.value.map((c) => c.collection);
}

function clearAllCollections() {
  selectedCollections.value = [];
}

async function handleTestConnection() {
  errorMessage.value = null;
  targetInfo.value = null;
  preview.value = null;
  runResult.value = null;
  testing.value = true;
  try {
    const res = await apiFetch<{ data: TargetInfo }>("/api/migrate/test", {
      method: "POST",
      body: JSON.stringify({
        target_url: targetUrl.value.trim(),
        target_api_key: targetApiKey.value.trim(),
      }),
    });
    targetInfo.value = res.data;
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to reach target.";
  } finally {
    testing.value = false;
  }
}

async function handlePreview() {
  errorMessage.value = null;
  preview.value = null;
  runResult.value = null;
  previewing.value = true;
  try {
    const res = await apiFetch<{ data: PreviewResponse }>("/api/migrate/preview", {
      method: "POST",
      body: JSON.stringify({
        target_url: targetUrl.value.trim(),
        target_api_key: targetApiKey.value.trim(),
        mode: mode.value,
        collections: selectedCollections.value,
      }),
    });
    preview.value = res.data;
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to preview migration.";
  } finally {
    previewing.value = false;
  }
}

async function handleRunMigration() {
  errorMessage.value = null;
  runResult.value = null;
  running.value = true;
  try {
    const res = await apiFetch<{ data: RunResponse }>("/api/migrate/run", {
      method: "POST",
      body: JSON.stringify({
        target_url: targetUrl.value.trim(),
        target_api_key: targetApiKey.value.trim(),
        mode: mode.value,
        collections: selectedCollections.value,
      }),
    });
    runResult.value = res.data;
    preview.value = null;
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Migration failed.";
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-[820px] space-y-6">
    <!-- Header -->
    <div>
      <h1 class="text-[20px] font-semibold tracking-tight text-ink">Migrate Instance</h1>
      <p class="mt-0.5 text-[13px] text-muted">
        Promote your schema or copy collection data to another Flatbase instance. Target credentials
        are kept in memory for this run only and never saved.
      </p>
    </div>

    <Alert v-if="errorMessage" variant="negative">
      <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{{ errorMessage }}</span>
    </Alert>

    <!-- Step 1: Connect Target -->
    <section class="overflow-hidden rounded-[8px] border border-line bg-surface">
      <div class="flex items-center justify-between border-b border-rule px-5 py-3.5">
        <div class="flex items-center gap-2">
          <ArrowRightLeft class="h-4 w-4 text-muted" />
          <h2 class="text-[13.5px] font-semibold text-ink">Target Instance</h2>
        </div>
        <Badge v-if="targetInfo" variant="positive" dot>
          Connected · {{ targetInfo.project_name }} (v{{ targetInfo.schema_version }})
        </Badge>
      </div>

      <div class="space-y-4 p-5">
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label>Target Instance URL</Label>
            <Input
              v-model="targetUrl"
              type="url"
              placeholder="https://prod-flatbase.your-account.workers.dev"
            />
          </div>
          <div class="space-y-1.5">
            <Label>Target Admin API Key</Label>
            <Input
              v-model="targetApiKey"
              type="password"
              placeholder="flt_k_..."
              autocomplete="off"
            />
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p class="inline-flex items-center gap-1.5 text-[12px] text-faint">
            <ShieldCheck class="h-3.5 w-3.5 text-positive" />
            <span>Requires a deployed HTTPS Flatbase URL and a <code class="font-mono text-muted">*</code> scoped admin key.</span>
          </p>

          <Button
            variant="outline"
            size="md"
            :disabled="!canConnect || testing"
            @click="handleTestConnection"
          >
            <Loader2 v-if="testing" class="h-3.5 w-3.5 animate-spin" />
            <Check v-else-if="targetInfo" class="h-3.5 w-3.5 text-positive" />
            <span>{{ testing ? "Testing..." : targetInfo ? "Re-verify" : "Verify Connection" }}</span>
          </Button>
        </div>
      </div>
    </section>

    <!-- Step 2: Scope & Collections -->
    <section class="overflow-hidden rounded-[8px] border border-line bg-surface">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
        <div class="flex items-center gap-2">
          <Database class="h-4 w-4 text-muted" />
          <h2 class="text-[13.5px] font-semibold text-ink">What to Migrate</h2>
        </div>
        <SegmentedControl v-model="mode" :options="modeOptions" />
      </div>

      <div class="space-y-4 p-5">
        <div class="flex items-center justify-between">
          <span class="text-[12px] font-medium text-muted">
            Collections ({{ selectedCollections.length }} of {{ userCollections.length }} selected)
          </span>
          <div class="flex items-center gap-3 text-[12px]">
            <button
              type="button"
              class="text-muted hover:text-ink"
              @click="selectAllCollections"
            >
              Select all
            </button>
            <button
              type="button"
              class="text-muted hover:text-ink"
              @click="clearAllCollections"
            >
              Clear
            </button>
          </div>
        </div>

        <div
          v-if="userCollections.length === 0"
          class="rounded-[6px] border border-rule bg-subtle px-4 py-6 text-center text-[12.5px] text-faint"
        >
          No user collections in this workspace yet.
        </div>

        <div v-else class="grid gap-2 sm:grid-cols-2">
          <button
            v-for="col in userCollections"
            :key="col.collection"
            type="button"
            :class="[
              'flex items-center justify-between rounded-[6px] border px-3 py-2.5 text-left transition-colors',
              selectedCollections.includes(col.collection)
                ? 'border-accent bg-subtle text-ink'
                : 'border-line bg-ground text-muted hover:border-line-strong',
            ]"
            @click="toggleCollection(col.collection)"
          >
            <span class="flex min-w-0 items-center gap-2">
              <Table2 class="h-3.5 w-3.5 shrink-0" />
              <span class="truncate text-[13px] font-medium">
                {{ humanizeName(col.collection) }}
              </span>
            </span>
            <span class="shrink-0 font-mono text-[11px] tabular-nums text-faint">
              {{ col.rowCount ?? 0 }} rows
            </span>
          </button>
        </div>

        <div class="flex items-center justify-between border-t border-rule pt-4">
          <p class="text-[12px] text-faint">
            Non-destructive by default — existing target tables and columns are never dropped.
          </p>
          <Button
            size="md"
            :disabled="!canPreview || previewing"
            @click="handlePreview"
          >
            <Loader2 v-if="previewing" class="h-3.5 w-3.5 animate-spin" />
            <span>{{ previewing ? "Analyzing..." : "Preview Migration" }}</span>
            <ArrowRight v-if="!previewing" class="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </section>

    <!-- Step 3: Dry-Run Preview & Confirm -->
    <section
      v-if="preview"
      class="overflow-hidden rounded-[8px] border border-line bg-surface"
    >
      <div class="flex items-center justify-between border-b border-rule bg-subtle px-5 py-3.5">
        <h2 class="text-[13.5px] font-semibold text-ink">Migration Preview</h2>
        <span class="font-mono text-[11px] text-faint">{{ preview.origin }}</span>
      </div>

      <div class="space-y-4 p-5">
        <!-- Schema Diff Summary -->
        <div v-if="preview.schema_diff" class="space-y-2">
          <div class="flex items-center justify-between text-[12.5px]">
            <span class="font-medium text-ink">Schema changes</span>
            <span class="text-muted">
              {{ safeSchemaOps.length }} safe operation(s)
            </span>
          </div>

          <div
            v-if="safeSchemaOps.length === 0"
            class="rounded-[6px] border border-rule bg-ground px-3.5 py-2.5 text-[12px] text-muted"
          >
            Target schema is already up to date for the selected collections.
          </div>

          <div v-else class="divide-y divide-rule rounded-[6px] border border-rule bg-ground">
            <div
              v-for="(summary, idx) in safeSchemaOps"
              :key="idx"
              class="flex items-center justify-between px-3.5 py-2 text-[12px]"
            >
              <span class="font-mono text-ink">{{ summary }}</span>
              <Badge variant="positive">safe</Badge>
            </div>
          </div>
        </div>

        <!-- Data Plan Summary -->
        <div v-if="preview.data_plan.length > 0" class="space-y-2">
          <div class="flex items-center justify-between text-[12.5px]">
            <span class="font-medium text-ink">Data copy plan (dependency order)</span>
            <span class="font-mono text-[12px] text-muted">{{ preview.total_rows }} rows</span>
          </div>
          <div class="divide-y divide-rule rounded-[6px] border border-rule bg-ground">
            <div
              v-for="item in preview.data_plan"
              :key="item.collection"
              class="flex items-center justify-between px-3.5 py-2 text-[12px]"
            >
              <span class="font-mono text-ink">{{ item.collection }}</span>
              <span class="font-mono text-faint">
                {{ item.row_count }} rows
                <span v-if="item.capped" class="text-warning-ink">
                  (capped at {{ preview.max_rows_per_collection }})
                </span>
              </span>
            </div>
          </div>
        </div>

        <div class="flex items-center justify-end gap-2 border-t border-rule pt-4">
          <Button variant="outline" size="md" @click="preview = null">Cancel</Button>
          <Button size="md" :disabled="running" @click="handleRunMigration">
            <Loader2 v-if="running" class="h-3.5 w-3.5 animate-spin" />
            <span>{{ running ? "Migrating..." : "Run Migration" }}</span>
          </Button>
        </div>
      </div>
    </section>

    <!-- Result Summary -->
    <section
      v-if="runResult"
      class="overflow-hidden rounded-[8px] border border-positive-border bg-surface"
    >
      <div
        class="flex items-center gap-2 border-b border-positive-border bg-positive-bg px-5 py-3 text-[13px] font-semibold text-positive-ink"
      >
        <CheckCircle2 class="h-4 w-4" />
        <span>Migration completed to {{ runResult.origin }}</span>
      </div>

      <div class="space-y-3 p-5 text-[12.5px]">
        <p v-if="runResult.schema" class="text-ink">
          Schema applied:
          <strong class="font-mono">{{ runResult.schema.applied_sql_count }}</strong> SQL
          statement(s) executed.
        </p>

        <div
          v-if="runResult.data.length > 0"
          class="divide-y divide-rule rounded-[6px] border border-rule bg-ground"
        >
          <div
            v-for="row in runResult.data"
            :key="row.collection"
            class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]"
          >
            <span class="font-mono font-medium text-ink">{{ row.collection }}</span>
            <span class="font-mono text-muted">
              {{ row.inserted }} inserted · {{ row.skipped }} skipped · {{ row.failed }} failed
            </span>
          </div>
        </div>
      </div>
    </section>

    <p class="text-[12px] text-faint">
      For full multi-gigabyte D1 backups or R2 media bucket transfers, use
      <code class="font-mono text-muted">wrangler d1 export</code> and
      <code class="font-mono text-muted">rclone</code>.
    </p>
  </div>
</template>
