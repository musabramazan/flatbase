<script setup lang="ts">
import { computed, ref } from "vue";
import { Check, Copy, Play, Terminal } from "lucide-vue-next";
import type { SqlQueryResponse } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import SplitPane from "@/components/ui/SplitPane.vue";
import Switch from "@/components/ui/Switch.vue";

const schemaStore = useSchemaStore();

const presets = computed(() => {
  const cols = schemaStore.userCollections.value;
  const list: Array<{ label: string; sql: string }> = [];

  if (cols[0]) {
    list.push({
      label: `Preview ${cols[0].collection}`,
      sql: `SELECT *\nFROM "${cols[0].collection}"\nLIMIT 25;`,
    });
  }

  const hasPosts = cols.some((c) => c.collection === "posts");
  const hasAuthors = cols.some((c) => c.collection === "authors");
  if (hasPosts && hasAuthors) {
    list.push({
      label: "Posts with authors",
      sql: `SELECT p.id, p.title, p.status, a.name AS author, p.views\nFROM posts p\nLEFT JOIN authors a ON a.id = p.author_id\nORDER BY p.id ASC;`,
    });
  }

  if (cols.length > 0) {
    const unionSql = cols
      .map((c) => `SELECT '${c.collection}' AS table_name, COUNT(*) AS row_count FROM "${c.collection}"`)
      .join("\nUNION ALL\n");
    list.push({
      label: "Row counts",
      sql: `${unionSql};`,
    });
  }

  list.push({
    label: "SQLite tables",
    sql: `SELECT name, type\nFROM sqlite_master\nWHERE type IN ('table', 'view')\nORDER BY name ASC;`,
  });

  return list;
});

const sqlText = ref(presets.value[0]?.sql ?? "SELECT name, type FROM sqlite_master ORDER BY name ASC;");
const readOnly = ref(true);
const running = ref(false);
const error = ref<string | null>(null);
const result = ref<SqlQueryResponse | null>(null);
const copiedJson = ref(false);

async function runQuery() {
  if (!sqlText.value.trim() || running.value) return;
  running.value = true;
  error.value = null;
  try {
    const res = await apiFetch<{ data: SqlQueryResponse }>("/api/sql", {
      method: "POST",
      body: JSON.stringify({
        sql: sqlText.value,
        readOnly: readOnly.value,
      }),
    });
    result.value = res.data;
    if (res.data.meta.schemaRefreshed) {
      await schemaStore.fetchSchema(true);
    }
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Query execution failed.";
  } finally {
    running.value = false;
  }
}

async function copyResultsJson() {
  if (!result.value) return;
  await navigator.clipboard.writeText(JSON.stringify(result.value.rows, null, 2));
  copiedJson.value = true;
  setTimeout(() => {
    copiedJson.value = false;
  }, 1500);
}

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Title Row -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">SQL Console</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Execute queries directly against local or deployed Cloudflare D1 with read/write metrics.
        </p>
      </div>

      <div class="flex items-center gap-4">
        <label class="flex items-center gap-2 text-xs font-medium text-muted cursor-pointer">
          <Switch v-model="readOnly" />
          <span>Read-only guard</span>
        </label>

        <Button size="md" :disabled="running" @click="runQuery">
          <Play class="h-3.5 w-3.5" />
          <span>{{ running ? "Running..." : "Run Query" }}</span>
          <kbd class="ml-0.5 rounded bg-primary-ink/15 px-1.5 py-0.5 font-mono text-[10px] text-primary-ink/80">
            ⌘↵
          </kbd>
        </Button>
      </div>
    </div>

    <!-- Preset Snippets -->
    <div class="flex flex-wrap items-center gap-1.5">
      <span class="mr-1 text-xs text-faint">Snippets:</span>
      <button
        v-for="preset in presets"
        :key="preset.label"
        type="button"
        @click="sqlText = preset.sql"
        class="inline-flex h-7 items-center rounded-[6px] border border-line bg-subtle px-2.5 text-xs font-medium text-muted hover:border-control hover:text-ink cursor-pointer"
      >
        {{ preset.label }}
      </button>
    </div>

    <!-- Resizable SQL Editor & Results Split Pane -->
    <SplitPane
      direction="vertical"
      :initial-ratio="42"
      :min-ratio="22"
      :max-ratio="75"
      storage-key="flatbase:sql-split"
      class="h-[calc(100vh-235px)] min-h-[520px]"
    >
      <template #first>
        <Card class="flex h-full flex-col overflow-hidden">
          <div class="flex shrink-0 items-center justify-between border-b border-rule bg-subtle px-4 py-2 text-xs text-muted">
            <span class="flex items-center gap-1.5 font-mono">
              <Terminal class="h-3.5 w-3.5 text-accent" />
              <span>flatbase-db</span>
            </span>
            <span class="text-[11px] text-faint">
              {{ readOnly ? "SELECT / PRAGMA / WITH / EXPLAIN only" : "All SQL & DDL statements enabled" }}
            </span>
          </div>
          <textarea
            v-model="sqlText"
            spellcheck="false"
            placeholder="SELECT * FROM posts LIMIT 25;"
            class="block min-h-0 w-full flex-1 resize-none bg-surface p-4 font-mono text-[13px] leading-relaxed text-ink placeholder:text-faint focus:outline-none"
            @keydown.meta.enter.prevent="runQuery"
            @keydown.ctrl.enter.prevent="runQuery"
          />
        </Card>
      </template>

      <template #second>
        <div class="flex h-full flex-col gap-3 overflow-hidden">
          <div
            v-if="error"
            class="shrink-0 rounded-[6px] border border-negative-border bg-negative-bg px-4 py-2.5 font-mono text-xs text-negative-ink"
          >
            {{ error }}
          </div>

          <!-- Result Table -->
          <Card v-if="result" class="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div
              class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-rule bg-subtle px-4 py-2.5 text-xs text-muted"
            >
              <div class="flex flex-wrap items-center gap-3 tabular-nums">
                <span>
                  <strong class="font-medium text-ink">{{ result.rows.length }}</strong> rows
                </span>
                <span class="text-control">·</span>
                <span>{{ result.meta.durationMs }} ms</span>
                <span class="text-control">·</span>
                <span>{{ result.meta.rowsRead }} read / {{ result.meta.rowsWritten }} written</span>
                <Badge v-if="result.meta.schemaRefreshed" variant="accent">Schema refreshed</Badge>
              </div>

              <Button v-if="result.rows.length > 0" variant="outline" size="sm" @click="copyResultsJson">
                <Check v-if="copiedJson" class="h-3 w-3 text-positive" />
                <Copy v-else class="h-3 w-3" />
                <span>{{ copiedJson ? "Copied" : "Copy JSON" }}</span>
              </Button>
            </div>

            <div v-if="result.columns.length > 0" class="min-h-0 flex-1 overflow-auto">
              <table class="w-full border-collapse text-left text-[12.5px]">
                <thead class="sticky top-0 z-10">
                  <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                    <th
                      v-for="col in result.columns"
                      :key="col"
                      class="whitespace-nowrap px-3 font-mono font-medium"
                    >
                      {{ col }}
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-rule">
                  <tr v-for="(row, idx) in result.rows" :key="idx" class="h-9 transition-colors hover:bg-subtle">
                    <td
                      v-for="col in result.columns"
                      :key="col"
                      class="max-w-[320px] truncate whitespace-nowrap px-3 font-mono text-xs tabular-nums"
                    >
                      <span v-if="row[col] === null" class="text-faint">NULL</span>
                      <span v-else class="text-ink">{{ formatCell(row[col]) }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div v-else class="px-4 py-6 text-center text-xs text-muted">
              Statement executed cleanly ({{ result.meta.changes }} changes).
            </div>
          </Card>

          <Card v-else-if="!error" class="flex min-h-0 flex-1 items-center justify-center p-8 text-xs text-faint">
            Run a query (⌘↵) to inspect D1 results here. Drag the divider above to resize.
          </Card>
        </div>
      </template>
    </SplitPane>
  </div>
</template>
