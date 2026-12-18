<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import {
  ArrowRight,
  Braces,
  FileText,
  FolderOpen,
  History,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Settings,
  Table2,
  Tag,
  Terminal,
  Users,
} from "lucide-vue-next";
import type { ActivityAction, CmsActivityEntry } from "@shared/types";
import { apiFetch } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import { useSchemaStore } from "@/stores/schema";
import { humanizeName } from "@/lib/utils";
import Button from "@/components/ui/Button.vue";

const auth = useAuthStore();
const schemaStore = useSchemaStore();

const recentActivity = ref<CmsActivityEntry[]>([]);
const loadingActivity = ref(false);

const isAdmin = computed(() => Boolean(auth.state.user?.admin_access));

const totalRows = computed(() =>
  schemaStore.userCollections.value.reduce((acc, col) => acc + (col.rowCount ?? 0), 0)
);

const userRelations = computed(() =>
  (schemaStore.state.snapshot?.relations ?? []).filter((r) => !r.manyCollection.startsWith("_cms_"))
);

const firstCollectionPath = computed(() => {
  const first = schemaStore.userCollections.value[0];
  return first ? `/content/${first.collection}` : "/schema";
});

async function loadRecentActivity() {
  if (!isAdmin.value) return;
  loadingActivity.value = true;
  try {
    const res = await apiFetch<{ data: CmsActivityEntry[] }>("/api/activity?limit=6");
    recentActivity.value = res.data;
  } catch {
    recentActivity.value = [];
  } finally {
    loadingActivity.value = false;
  }
}

onMounted(() => {
  loadRecentActivity();
});

function iconForCollection(icon: string | null) {
  switch (icon) {
    case "file-text":
      return FileText;
    case "users":
      return Users;
    case "tag":
      return Tag;
    case "link":
      return Link2;
    default:
      return Table2;
  }
}

function dotClassForAction(action: ActivityAction): string {
  switch (action) {
    case "create":
    case "upload":
      return "bg-positive";
    case "update":
      return "bg-accent";
    case "delete":
      return "bg-negative";
    case "ddl":
      return "bg-accent";
    default:
      return "bg-faint";
  }
}

function shortTime(ts: string): string {
  if (!ts) return "";
  return ts.replace("T", " ").slice(5, 16);
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-6">
    <!-- Linear-Inspired Quiet Header -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">
          {{ auth.state.projectName }}
        </h1>
        <p class="mt-0.5 text-[13px] text-faint">
          <span class="tabular-nums">{{ schemaStore.userCollections.value.length }}</span>
          collections ·
          <span class="tabular-nums">{{ totalRows }}</span>
          records ·
          <span class="tabular-nums">{{ userRelations.length }}</span>
          relations · Schema
          <span class="font-mono text-muted">v{{ schemaStore.state.snapshot?.version ?? 1 }}</span>
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Button
          variant="outline"
          size="md"
          :disabled="schemaStore.state.loading"
          @click="
            () => {
              schemaStore.fetchSchema(true);
              loadRecentActivity();
            }
          "
        >
          <RefreshCw :class="['h-3.5 w-3.5', schemaStore.state.loading && 'animate-spin']" />
          <span>Refresh</span>
        </Button>

        <RouterLink
          v-if="isAdmin"
          to="/schema?create=1"
          class="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-primary px-3 text-[13px] font-medium text-primary-ink transition-colors hover:bg-primary-hover"
        >
          <Plus class="h-3.5 w-3.5" />
          <span>New Collection</span>
        </RouterLink>
        <RouterLink
          v-else
          :to="firstCollectionPath"
          class="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-primary px-3 text-[13px] font-medium text-primary-ink transition-colors hover:bg-primary-hover"
        >
          <span>Browse Content</span>
          <ArrowRight class="h-3.5 w-3.5" />
        </RouterLink>
      </div>
    </div>

    <!-- Compact Clickable Linear Metric Strip -->
    <div
      class="grid grid-cols-2 divide-y divide-rule overflow-hidden rounded-[8px] border border-line bg-surface sm:grid-cols-4 sm:divide-x sm:divide-y-0"
    >
      <RouterLink
        to="/schema"
        class="px-4 py-3 transition-colors hover:bg-subtle"
      >
        <p class="text-[11px] font-medium text-faint">Collections</p>
        <p class="mt-1 text-[20px] font-medium leading-none tabular-nums text-ink">
          {{ schemaStore.userCollections.value.length }}
        </p>
      </RouterLink>

      <RouterLink
        :to="firstCollectionPath"
        class="px-4 py-3 transition-colors hover:bg-subtle"
      >
        <p class="text-[11px] font-medium text-faint">Total records</p>
        <p class="mt-1 text-[20px] font-medium leading-none tabular-nums text-ink">
          {{ totalRows }}
        </p>
      </RouterLink>

      <RouterLink
        to="/schema"
        class="px-4 py-3 transition-colors hover:bg-subtle"
      >
        <p class="text-[11px] font-medium text-faint">Relations</p>
        <p class="mt-1 text-[20px] font-medium leading-none tabular-nums text-ink">
          {{ userRelations.length }}
        </p>
      </RouterLink>

      <RouterLink
        to="/schema?tab=codegen"
        class="px-4 py-3 transition-colors hover:bg-subtle"
      >
        <p class="text-[11px] font-medium text-faint">Schema runtime</p>
        <div class="mt-1 flex items-center gap-2">
          <p class="text-[20px] font-medium leading-none tabular-nums text-ink">
            v{{ schemaStore.state.snapshot?.version ?? 1 }}
          </p>
          <span class="inline-flex items-center gap-1 text-[11px] font-medium text-positive">
            <span class="h-1.5 w-1.5 rounded-full bg-positive" />
            D1 active
          </span>
        </div>
      </RouterLink>
    </div>

    <!-- Main Asymmetric Linear Workspace Grid -->
    <div class="grid items-start gap-6 lg:grid-cols-[1fr_320px]">
      <!-- Left: Crisp Issue-List Style Collections Directory -->
      <div class="overflow-hidden rounded-[8px] border border-line bg-surface">
        <div class="flex items-center justify-between border-b border-rule bg-subtle px-4 py-2.5">
          <h2 class="text-[12px] font-medium text-muted">Collections</h2>
          <RouterLink
            to="/schema"
            class="text-[12px] font-medium text-muted hover:text-ink"
          >
            Data Model →
          </RouterLink>
        </div>

        <div
          v-if="schemaStore.userCollections.value.length === 0"
          class="flex flex-col items-center justify-center px-6 py-12 text-center"
        >
          <Table2 class="h-7 w-7 text-control" />
          <p class="mt-2.5 text-[13px] font-medium text-ink">No user tables discovered yet</p>
          <p class="mt-1 max-w-xs text-xs text-faint">
            Create a D1 collection in Data Model or run a SQL migration to get started.
          </p>
          <RouterLink
            v-if="isAdmin"
            to="/schema?create=1"
            class="mt-4 inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-primary px-3 text-xs font-medium text-primary-ink hover:bg-primary-hover"
          >
            <Plus class="h-3.5 w-3.5" />
            <span>Create Collection</span>
          </RouterLink>
        </div>

        <div v-else class="divide-y divide-rule">
          <div
            v-for="col in schemaStore.userCollections.value"
            :key="col.collection"
            class="group flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-subtle"
          >
            <RouterLink
              :to="`/content/${col.collection}`"
              class="flex min-w-0 flex-1 items-center gap-3"
            >
              <component
                :is="iconForCollection(col.icon)"
                class="h-4 w-4 shrink-0 text-faint group-hover:text-ink"
              />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="truncate text-[13px] font-medium text-ink group-hover:text-accent">
                    {{ humanizeName(col.collection) }}
                  </span>
                  <span
                    v-if="humanizeName(col.collection).toLowerCase() !== col.collection.toLowerCase()"
                    class="hidden font-mono text-[11px] text-faint sm:inline"
                  >
                    {{ col.collection }}
                  </span>
                </div>
                <p v-if="col.note" class="truncate text-[11.5px] text-faint">
                  {{ col.note }}
                </p>
              </div>
            </RouterLink>

            <div class="flex shrink-0 items-center gap-3 text-xs text-faint">
              <span class="hidden tabular-nums sm:inline">{{ col.fields.length }} fields</span>
              <span class="min-w-[52px] text-right font-medium tabular-nums text-ink">
                {{ col.rowCount ?? 0 }} rows
              </span>
              <RouterLink
                :to="{ path: `/content/${col.collection}`, query: { create: '1' } }"
                :title="`New ${humanizeName(col.collection)}`"
                class="flex h-6 w-6 items-center justify-center rounded-[6px] text-faint opacity-0 transition-opacity hover:bg-raised hover:text-ink group-hover:opacity-100"
              >
                <Plus class="h-3.5 w-3.5" />
              </RouterLink>
            </div>
          </div>
        </div>
      </div>

      <!-- Right Rail Panels: Launchpad + Recent Activity -->
      <div class="space-y-4">
        <div class="overflow-hidden rounded-[8px] border border-line bg-surface">
          <div class="border-b border-rule bg-subtle px-4 py-2.5">
            <h2 class="text-[12px] font-medium text-muted">Launchpad</h2>
          </div>
          <nav class="divide-y divide-rule">
            <RouterLink
              to="/schema"
              class="flex items-center justify-between px-4 py-2.5 text-[13px] text-ink transition-colors hover:bg-subtle"
            >
              <span class="flex items-center gap-2.5">
                <Layers class="h-3.5 w-3.5 text-faint" />
                <span>Visual ERD &amp; Schema</span>
              </span>
              <ArrowRight class="h-3.5 w-3.5 text-faint" />
            </RouterLink>
            <RouterLink
              to="/files"
              class="flex items-center justify-between px-4 py-2.5 text-[13px] text-ink transition-colors hover:bg-subtle"
            >
              <span class="flex items-center gap-2.5">
                <FolderOpen class="h-3.5 w-3.5 text-faint" />
                <span>File Library (R2)</span>
              </span>
              <ArrowRight class="h-3.5 w-3.5 text-faint" />
            </RouterLink>
            <RouterLink
              to="/sandbox"
              class="flex items-center justify-between px-4 py-2.5 text-[13px] text-ink transition-colors hover:bg-subtle"
            >
              <span class="flex items-center gap-2.5">
                <Braces class="h-3.5 w-3.5 text-faint" />
                <span>API Sandbox</span>
              </span>
              <ArrowRight class="h-3.5 w-3.5 text-faint" />
            </RouterLink>
            <RouterLink
              v-if="isAdmin"
              to="/sql"
              class="flex items-center justify-between px-4 py-2.5 text-[13px] text-ink transition-colors hover:bg-subtle"
            >
              <span class="flex items-center gap-2.5">
                <Terminal class="h-3.5 w-3.5 text-faint" />
                <span>SQL Console</span>
              </span>
              <ArrowRight class="h-3.5 w-3.5 text-faint" />
            </RouterLink>
            <RouterLink
              to="/settings/tokens"
              class="flex items-center justify-between px-4 py-2.5 text-[13px] text-ink transition-colors hover:bg-subtle"
            >
              <span class="flex items-center gap-2.5">
                <Settings class="h-3.5 w-3.5 text-faint" />
                <span>Settings &amp; API Tokens</span>
              </span>
              <ArrowRight class="h-3.5 w-3.5 text-faint" />
            </RouterLink>
          </nav>
        </div>

        <div
          v-if="isAdmin"
          class="overflow-hidden rounded-[8px] border border-line bg-surface"
        >
          <div class="flex items-center justify-between border-b border-rule bg-subtle px-4 py-2.5">
            <h2 class="flex items-center gap-1.5 text-[12px] font-medium text-muted">
              <History class="h-3.5 w-3.5" />
              <span>Recent Activity</span>
            </h2>
            <RouterLink
              to="/activity"
              class="text-[11px] font-medium text-muted hover:text-ink"
            >
              View all →
            </RouterLink>
          </div>

          <div v-if="loadingActivity" class="space-y-2 p-4">
            <div v-for="n in 4" :key="n" class="h-5 rounded bg-raised/60" />
          </div>

          <div v-else-if="recentActivity.length === 0" class="px-4 py-6 text-center text-xs text-faint">
            No recent events recorded yet.
          </div>

          <ul v-else class="divide-y divide-rule">
            <li
              v-for="entry in recentActivity"
              :key="entry.id"
              class="flex items-center justify-between gap-2 px-4 py-2 text-xs"
            >
              <div class="flex min-w-0 items-center gap-2">
                <span :class="['h-1.5 w-1.5 shrink-0 rounded-full', dotClassForAction(entry.action)]" />
                <span class="truncate font-mono text-[11.5px] text-ink">
                  {{ entry.action }} · {{ entry.collection
                  }}<template v-if="entry.item">#{{ entry.item }}</template>
                </span>
              </div>
              <span class="shrink-0 font-mono text-[10.5px] text-faint">
                {{ shortTime(entry.timestamp) }}
              </span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>
