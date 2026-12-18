<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  ArrowRight,
  Check,
  Code2,
  Copy,
  Download,
  Key,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-vue-next";
import type { FieldMeta, PortableSchemaSnapshot } from "@shared/types";
import { apiFetch, apiFetchText } from "@/lib/api";
import { humanizeName } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";
import { useSchemaStore } from "@/stores/schema";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Switch from "@/components/ui/Switch.vue";
import SchemaErd from "@/components/SchemaErd.vue";
import CreateCollectionDrawer from "@/components/CreateCollectionDrawer.vue";
import FieldEditorDrawer from "@/components/FieldEditorDrawer.vue";

const route = useRoute();
const router = useRouter();
const schemaStore = useSchemaStore();
const auth = useAuthStore();

const activeTab = ref<"erd" | "inspector" | "codegen">("erd");
const showSystem = ref(false);
const selectedName = ref<string | null>(null);

watch(
  () => [route.query.tab, route.query.table, route.query.system, route.query.create],
  ([tab, table, sys, create]) => {
    if (tab === "erd" || tab === "inspector" || tab === "codegen") {
      activeTab.value = tab;
    }
    if (typeof table === "string" && table) {
      selectedName.value = table;
    }
    showSystem.value = sys === "1";
    if (create === "1" && isAdmin.value) {
      createCollectionOpen.value = true;
      const nextQuery = { ...route.query };
      delete nextQuery.create;
      router.replace({ query: nextQuery });
    }
  },
  { immediate: true }
);

// Live DDL state
const createCollectionOpen = ref(false);
const fieldDrawerOpen = ref(false);
const editingField = ref<FieldMeta | null>(null);
const dropTableTarget = ref<string | null>(null);
const droppingTable = ref(false);
const lastExecutedSql = ref<string[]>([]);

// Codegen & Snapshot state
const codegenMode = ref<"types" | "sdk" | "sql" | "snapshot">("types");
const tsTypesCode = ref("");
const sdkClientCode = ref("");
const migrationSqlCode = ref("");
const snapshotJsonCode = ref("");
const loadingCodegen = ref(false);
const copiedCodegen = ref(false);

const isAdmin = computed(() => Boolean(auth.state.user?.admin_access));

const displayedCollections = computed(() =>
  showSystem.value
    ? [...schemaStore.userCollections.value, ...schemaStore.state.systemCollections]
    : schemaStore.userCollections.value
);

const displayedRelations = computed(() => {
  const allowed = new Set(displayedCollections.value.map((c) => c.collection));
  return (schemaStore.state.snapshot?.relations ?? []).filter(
    (r) => allowed.has(r.manyCollection) && allowed.has(r.oneCollection)
  );
});

watch(
  displayedCollections,
  (list) => {
    if (
      list.length > 0 &&
      (!selectedName.value || !list.some((c) => c.collection === selectedName.value))
    ) {
      selectedName.value = list[0]!.collection;
    }
  },
  { immediate: true }
);

const selectedCollection = computed(
  () => displayedCollections.value.find((c) => c.collection === selectedName.value) ?? null
);

const incomingRelations = computed(() =>
  displayedRelations.value.filter((r) => r.oneCollection === selectedName.value)
);

const activeCodeOutput = computed(() => {
  if (codegenMode.value === "types") return tsTypesCode.value;
  if (codegenMode.value === "sdk") return sdkClientCode.value;
  if (codegenMode.value === "sql") return migrationSqlCode.value;
  return snapshotJsonCode.value;
});

async function loadCodegenOutputs() {
  if (!isAdmin.value) return;
  loadingCodegen.value = true;
  try {
    const [tsCode, sdkCode, sqlCode, snapRes] = await Promise.all([
      apiFetchText("/api/schema/types.ts"),
      apiFetchText("/api/schema/sdk.ts"),
      apiFetchText("/api/schema/export.sql"),
      apiFetch<{ data: PortableSchemaSnapshot }>("/api/schema/snapshot"),
    ]);
    tsTypesCode.value = tsCode;
    sdkClientCode.value = sdkCode;
    migrationSqlCode.value = sqlCode;
    snapshotJsonCode.value = JSON.stringify(snapRes.data, null, 2);
  } finally {
    loadingCodegen.value = false;
  }
}

watch(activeTab, (tab) => {
  if (tab === "codegen") {
    loadCodegenOutputs().catch(() => {});
  }
});

function openAddField() {
  editingField.value = null;
  fieldDrawerOpen.value = true;
}

function openEditField(field: FieldMeta) {
  if (!isAdmin.value || selectedCollection.value?.isSystem) return;
  editingField.value = field;
  fieldDrawerOpen.value = true;
}

function handleCollectionCreated(name: string, sql: string[]) {
  selectedName.value = name;
  lastExecutedSql.value = sql;
  if (activeTab.value === "codegen") {
    loadCodegenOutputs().catch(() => {});
  }
}

function handleFieldSaved(sql: string[]) {
  lastExecutedSql.value = sql;
  if (activeTab.value === "codegen") {
    loadCodegenOutputs().catch(() => {});
  }
}

async function confirmDropTable() {
  if (!dropTableTarget.value) return;
  droppingTable.value = true;
  try {
    const target = dropTableTarget.value;
    const res = await apiFetch<{ data: { sql: string[] } }>(
      `/api/collections/${target}`,
      { method: "DELETE" }
    );
    lastExecutedSql.value = res.data.sql;
    dropTableTarget.value = null;
    selectedName.value = null;
    await schemaStore.fetchSchema(true);
  } finally {
    droppingTable.value = false;
  }
}

async function copyCodegen() {
  await navigator.clipboard.writeText(activeCodeOutput.value);
  copiedCodegen.value = true;
  setTimeout(() => {
    copiedCodegen.value = false;
  }, 1500);
}

function downloadCodegen() {
  const filename =
    codegenMode.value === "types"
      ? "yunus.d.ts"
      : codegenMode.value === "sdk"
        ? "yunus-client.ts"
        : codegenMode.value === "sql"
          ? "schema.sql"
          : "yunus.snapshot.json";
  const blob = new Blob([activeCodeOutput.value], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Title Row -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">Data Model</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Live D1 SQLite schema studio, visual ERD, and generated TypeScript / SDK / SQL artifacts.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2.5">
        <label class="flex items-center gap-2 text-xs font-medium text-muted cursor-pointer">
          <Switch v-model="showSystem" />
          <span>Show _cms_*</span>
        </label>

        <Button
          variant="outline"
          size="md"
          :disabled="schemaStore.state.loading"
          @click="schemaStore.fetchSchema(true)"
        >
          <RefreshCw :class="['h-3.5 w-3.5', schemaStore.state.loading && 'animate-spin']" />
          <span>Re-introspect</span>
        </Button>

        <Button v-if="isAdmin" size="md" @click="createCollectionOpen = true">
          <Plus class="h-3.5 w-3.5" />
          <span>New Collection</span>
        </Button>
      </div>
    </div>

    <!-- Last Executed DDL Strip -->
    <div
      v-if="lastExecutedSql.length > 0"
      class="flex items-center justify-between gap-3 rounded-[6px] border border-positive-border bg-positive-bg px-3.5 py-2 text-xs text-positive-ink"
    >
      <div class="min-w-0 truncate font-mono">
        <span class="font-sans font-medium">Applied SQL:</span>
        {{ lastExecutedSql[0] }}
      </div>
      <button
        type="button"
        class="shrink-0 text-[11px] font-medium underline cursor-pointer"
        @click="lastExecutedSql = []"
      >
        Dismiss
      </button>
    </div>

    <!-- Underline Tabs -->
    <div class="flex items-center gap-6 border-b border-rule text-[13px]">
      <button
        v-for="tab in [
          { id: 'erd', label: 'Visual ERD' },
          { id: 'inspector', label: 'Table Inspector' },
          ...(isAdmin ? [{ id: 'codegen', label: 'TypeScript & SQL' }] : []),
        ]"
        :key="tab.id"
        type="button"
        @click="activeTab = tab.id as 'erd' | 'inspector' | 'codegen'"
        :class="[
          'relative pb-2.5 transition-colors cursor-pointer',
          activeTab === tab.id
            ? 'font-semibold text-ink'
            : 'text-muted hover:text-ink',
        ]"
      >
        <span>{{ tab.label }}</span>
        <span
          v-if="activeTab === tab.id"
          class="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
        />
      </button>
    </div>

    <!-- Visual ERD Tab -->
    <div
      v-if="activeTab === 'erd'"
      class="grid items-start gap-5 lg:grid-cols-[1fr_320px]"
    >
      <SchemaErd
        :collections="displayedCollections"
        :relations="displayedRelations"
        :selected-collection="selectedName"
        @select="(name) => (selectedName = name)"
      />

      <!-- Selected Table Summary Rail -->
      <Card v-if="selectedCollection" class="overflow-hidden">
        <div class="border-b border-rule bg-subtle px-4 py-3.5">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h2 class="text-[14px] font-semibold text-ink">
                {{ humanizeName(selectedCollection.collection) }}
              </h2>
              <p class="font-mono text-[11px] text-faint">
                {{ selectedCollection.collection }} · {{ selectedCollection.rowCount ?? 0 }} rows
              </p>
            </div>
            <Badge v-if="selectedCollection.isSystem" variant="neutral">System</Badge>
            <Badge v-else variant="accent">{{ selectedCollection.type }}</Badge>
          </div>

          <div class="mt-3 flex items-center justify-between gap-2">
            <RouterLink
              v-if="!selectedCollection.isSystem"
              :to="`/content/${selectedCollection.collection}`"
              class="inline-flex items-center gap-1 text-xs font-medium text-ink hover:text-accent"
            >
              <span>Open in Content</span>
              <ArrowRight class="h-3.5 w-3.5" />
            </RouterLink>
            <Button
              v-if="isAdmin && !selectedCollection.isSystem"
              variant="outline"
              size="sm"
              @click="openAddField"
            >
              <Plus class="h-3 w-3" />
              <span>Add Field</span>
            </Button>
          </div>
        </div>

        <div class="divide-y divide-rule">
          <button
            v-for="field in selectedCollection.fields"
            :key="field.name"
            type="button"
            @click="openEditField(field)"
            :class="[
              'flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-xs',
              isAdmin && !selectedCollection.isSystem
                ? 'hover:bg-subtle cursor-pointer'
                : 'cursor-default',
            ]"
          >
            <span class="flex min-w-0 items-center gap-1.5">
              <Key v-if="field.isPrimaryKey" class="h-3 w-3 shrink-0 text-accent" />
              <span class="truncate font-mono text-ink">{{ field.name }}</span>
            </span>
            <span class="shrink-0 font-mono text-[11px] text-faint">
              {{ field.sqlType }}
            </span>
          </button>
        </div>

        <div
          v-if="selectedCollection.relations.length > 0 || incomingRelations.length > 0"
          class="space-y-2 border-t border-rule bg-subtle px-4 py-3"
        >
          <p class="text-[11px] font-medium text-faint">Foreign Keys</p>
          <div
            v-for="rel in selectedCollection.relations"
            :key="`${rel.manyCollection}.${rel.manyField}`"
            class="flex items-center justify-between font-mono text-[11px]"
          >
            <span class="text-ink">{{ rel.manyField }}</span>
            <button
              type="button"
              class="text-accent hover:underline cursor-pointer"
              @click="selectedName = rel.oneCollection"
            >
              → {{ rel.oneCollection }}.{{ rel.onePrimaryKey }}
            </button>
          </div>
          <div
            v-for="rel in incomingRelations"
            :key="`in:${rel.manyCollection}.${rel.manyField}`"
            class="flex items-center justify-between font-mono text-[11px]"
          >
            <button
              type="button"
              class="text-muted hover:text-accent hover:underline cursor-pointer"
              @click="selectedName = rel.manyCollection"
            >
              ← {{ rel.manyCollection }}.{{ rel.manyField }}
            </button>
            <span class="text-faint">ON DELETE {{ rel.onDelete }}</span>
          </div>
        </div>
      </Card>
    </div>

    <!-- Full-Width Table Inspector Tab (Table list lives in StudioShell contextual sidebar) -->
    <div v-else-if="activeTab === 'inspector'">
      <Card v-if="selectedCollection" class="overflow-hidden">
        <div
          class="flex flex-wrap items-center justify-between gap-3 border-b border-rule bg-subtle px-5 py-3.5"
        >
          <div class="flex items-center gap-2">
            <h2 class="font-mono text-[15px] font-semibold text-ink">
              {{ selectedCollection.collection }}
            </h2>
            <Badge v-if="selectedCollection.isSystem" variant="neutral">System</Badge>
            <Badge v-else variant="accent">{{ selectedCollection.type }}</Badge>
            <span class="tabular-nums text-xs text-faint">
              {{ selectedCollection.rowCount ?? 0 }} rows
            </span>
          </div>

          <div class="flex items-center gap-2">
            <Button
              v-if="isAdmin && !selectedCollection.isSystem"
              variant="outline"
              size="sm"
              @click="openAddField"
            >
              <Plus class="h-3.5 w-3.5" />
              <span>Add Field</span>
            </Button>
            <Button
              v-if="isAdmin && !selectedCollection.isSystem"
              variant="ghost"
              size="icon"
              title="Drop table"
              @click="dropTableTarget = selectedCollection.collection"
            >
              <Trash2 class="h-3.5 w-3.5 text-negative" />
            </Button>
          </div>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                <th class="px-5 font-medium">Column</th>
                <th class="px-3 font-medium">SQL type</th>
                <th class="px-3 font-medium">Normalized</th>
                <th class="px-3 font-medium">Interface</th>
                <th class="px-3 font-medium">Constraints</th>
                <th class="px-5 font-medium">Default</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-rule">
              <tr
                v-for="field in selectedCollection.fields"
                :key="field.name"
                @click="openEditField(field)"
                :class="[
                  'h-10 transition-colors',
                  isAdmin && !selectedCollection.isSystem
                    ? 'hover:bg-subtle cursor-pointer'
                    : '',
                ]"
              >
                <td class="px-5 font-mono font-medium text-ink">
                  <span class="inline-flex items-center gap-1.5">
                    <Key v-if="field.isPrimaryKey" class="h-3 w-3 text-accent" />
                    {{ field.name }}
                  </span>
                </td>
                <td class="px-3 font-mono text-muted">{{ field.sqlType }}</td>
                <td class="px-3">
                  <Badge variant="neutral">{{ field.dataType }}</Badge>
                </td>
                <td class="px-3 font-mono text-muted">{{ field.interface }}</td>
                <td class="px-3">
                  <div class="flex flex-wrap gap-1">
                    <Badge v-if="field.isPrimaryKey" variant="accent">PK</Badge>
                    <Badge v-if="field.isAutoIncrement" variant="outline">AI</Badge>
                    <Badge v-if="field.isUnique && !field.isPrimaryKey" variant="outline">
                      UNIQUE
                    </Badge>
                    <Badge v-if="!field.nullable && !field.isPrimaryKey" variant="warning">
                      NOT NULL
                    </Badge>
                  </div>
                </td>
                <td class="px-5 py-2.5 font-mono text-faint">
                  {{ field.defaultValue ?? "—" }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div
          v-if="selectedCollection.relations.length > 0"
          class="border-t border-rule bg-subtle px-5 py-3"
        >
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
            <Link2 class="h-3.5 w-3.5 text-accent" />
            <span class="font-medium text-ink">Relations:</span>
            <span
              v-for="rel in selectedCollection.relations"
              :key="`${rel.manyCollection}.${rel.manyField}`"
              class="inline-flex items-center gap-1 rounded-[6px] border border-line bg-surface px-2 py-0.5 font-mono text-[11px]"
            >
              <span>{{ rel.manyField }}</span>
              <ArrowRight class="h-3 w-3 text-faint" />
              <span class="text-accent">{{ rel.oneCollection }}.{{ rel.onePrimaryKey }}</span>
              <span class="text-faint">(ON DELETE {{ rel.onDelete }})</span>
            </span>
          </div>
        </div>
      </Card>
    </div>

    <!-- TypeScript, SQL & Snapshot Export Tab -->
    <div v-else class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="inline-flex rounded-[6px] border border-line bg-ground p-1">
          <button
            v-for="m in [
              { id: 'types', label: 'TypeScript (yunus.d.ts)' },
              { id: 'sdk', label: 'Typed SDK (yunus-client.ts)' },
              { id: 'sql', label: 'Migration SQL (schema.sql)' },
              { id: 'snapshot', label: 'Snapshot (JSON)' },
            ]"
            :key="m.id"
            type="button"
            @click="codegenMode = m.id as 'types' | 'sdk' | 'sql' | 'snapshot'"
            :class="[
              'h-7 rounded-[6px] px-3 text-xs font-medium transition-colors cursor-pointer',
              codegenMode === m.id
                ? 'border border-line bg-surface text-ink'
                : 'text-muted hover:text-ink',
            ]"
          >
            {{ m.label }}
          </button>
        </div>

        <div class="flex items-center gap-2">
          <Button variant="outline" size="sm" @click="loadCodegenOutputs">
            <RefreshCw :class="['h-3.5 w-3.5', loadingCodegen && 'animate-spin']" />
            <span>Regenerate</span>
          </Button>
          <Button variant="outline" size="sm" @click="copyCodegen">
            <Check v-if="copiedCodegen" class="h-3.5 w-3.5 text-positive" />
            <Copy v-else class="h-3.5 w-3.5" />
            <span>{{ copiedCodegen ? "Copied" : "Copy" }}</span>
          </Button>
          <Button size="sm" @click="downloadCodegen">
            <Download class="h-3.5 w-3.5" />
            <span>Download</span>
          </Button>
        </div>
      </div>

      <Card class="overflow-hidden">
        <div
          class="flex items-center justify-between border-b border-rule bg-subtle px-4 py-2 text-xs text-muted"
        >
          <span class="flex items-center gap-1.5 font-mono">
            <Code2 class="h-3.5 w-3.5 text-accent" />
            <span>
              {{
                codegenMode === "types"
                  ? "GET /api/schema/types.ts"
                  : codegenMode === "sdk"
                    ? "GET /api/schema/sdk.ts"
                    : codegenMode === "sql"
                      ? "GET /api/schema/export.sql"
                      : "GET /api/schema/snapshot"
              }}
            </span>
          </span>
          <span class="text-[11px] text-faint">Derived live from D1 SchemaSnapshot</span>
        </div>
        <pre
          class="max-h-[540px] overflow-auto bg-surface p-4 font-mono text-[12px] leading-relaxed text-ink"
        >{{ loadingCodegen ? "Generating..." : activeCodeOutput }}</pre>
      </Card>
    </div>

    <!-- Drawers & Confirmations -->
    <CreateCollectionDrawer
      v-model:open="createCollectionOpen"
      @created="handleCollectionCreated"
    />

    <FieldEditorDrawer
      v-model:open="fieldDrawerOpen"
      :collection="selectedCollection"
      :field="editingField"
      @saved="handleFieldSaved"
    />

    <Dialog
      :open="Boolean(dropTableTarget)"
      :title="`Drop table ${dropTableTarget}?`"
      description="This permanently deletes the SQLite table, all its rows, and its CMS metadata from D1."
      @update:open="(open) => !open && (dropTableTarget = null)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="dropTableTarget = null">Cancel</Button>
        <Button variant="destructive" :disabled="droppingTable" @click="confirmDropTable">
          {{ droppingTable ? "Dropping..." : "Drop Table" }}
        </Button>
      </div>
    </Dialog>
  </div>
</template>
