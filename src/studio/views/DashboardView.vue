<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import {
  ArrowRight,
  Braces,
  Check,
  Copy,
  Database,
  Download,
  FileText,
  History,
  Link2,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  Table2,
  Tag,
  Users,
} from "lucide-vue-next";
import type { ActivityAction, CmsActivityEntry } from "@shared/types";
import { apiFetch, apiFetchText } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import { useSchemaStore } from "@/stores/schema";
import { humanizeName } from "@/lib/utils";
import Button from "@/components/ui/Button.vue";

interface HealthResponse {
  status: string;
  db: string;
  storage: boolean;
  realtime: boolean;
}

const auth = useAuthStore();
const schemaStore = useSchemaStore();

const recentActivity = ref<CmsActivityEntry[]>([]);
const loadingActivity = ref(false);
const health = ref<HealthResponse | null>(null);
const copiedMcp = ref(false);
const downloadingSdk = ref(false);

const isAdmin = computed(() => Boolean(auth.state.user?.admin_access));

const totalRows = computed(() =>
  schemaStore.userCollections.value.reduce((acc, col) => acc + (col.rowCount ?? 0), 0)
);

const userRelations = computed(() =>
  (schemaStore.state.snapshot?.relations ?? []).filter((r) => !r.manyCollection.startsWith("_cms_"))
);

async function loadHealth() {
  try {
    health.value = await apiFetch<HealthResponse>("/api/health", { skipAuthRefresh: true });
  } catch {
    health.value = null;
  }
}

async function loadRecentActivity() {
  if (!isAdmin.value) return;
  loadingActivity.value = true;
  try {
    const res = await apiFetch<{ data: CmsActivityEntry[] }>("/api/activity?limit=8");
    recentActivity.value = res.data;
  } catch {
    recentActivity.value = [];
  } finally {
    loadingActivity.value = false;
  }
}

async function refreshAll() {
  await Promise.all([schemaStore.fetchSchema(true), loadHealth(), loadRecentActivity()]);
}

async function copyMcpConfig() {
  const origin = window.location.origin;
  const snippet = JSON.stringify(
    {
      mcpServers: {
        yunus: {
          url: `${origin}/api/mcp`,
          headers: {
            Authorization: "Bearer <YOUR_YUNUS_API_KEY>",
          },
        },
      },
    },
    null,
    2
  );
  try {
    await navigator.clipboard.writeText(snippet);
    copiedMcp.value = true;
    setTimeout(() => {
      copiedMcp.value = false;
    }, 2000);
  } catch {
    // Clipboard unavailable
  }
}

async function downloadSdk() {
  if (downloadingSdk.value) return;
  downloadingSdk.value = true;
  try {
    const sdkCode = await apiFetchText("/api/schema/sdk.ts");
    const blob = new Blob([sdkCode], { type: "text/typescript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "yunus-sdk.ts";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } finally {
    downloadingSdk.value = false;
  }
}

onMounted(() => {
  loadHealth();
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
    case "ddl":
      return "bg-accent";
    case "delete":
      return "bg-negative";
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
  <div class="mx-auto max-w-[1160px] space-y-6">
    <!-- Quiet Header -->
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
          @click="refreshAll"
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
      </div>
    </div>

    <!-- Actionable Connect & Runtime Strip -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-line bg-surface px-4 py-3"
    >
      <div class="flex flex-wrap items-center gap-4 text-[12px] text-muted">
        <span class="inline-flex items-center gap-1.5">
          <span class="h-1.5 w-1.5 rounded-full bg-positive" />
          <span class="font-medium text-ink">D1</span>
          <span>Connected</span>
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span
            :class="[
              'h-1.5 w-1.5 rounded-full',
              health?.storage === false ? 'bg-faint' : 'bg-positive',
            ]"
          />
          <span class="font-medium text-ink">R2</span>
          <span>{{ health?.storage === false ? "Optional" : "Bound" }}</span>
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span
            :class="[
              'h-1.5 w-1.5 rounded-full',
              health?.realtime === false ? 'bg-faint' : 'bg-positive',
            ]"
          />
          <span class="font-medium text-ink">Realtime</span>
          <span>{{ health?.realtime === false ? "Off" : "Ready" }}</span>
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="h-1.5 w-1.5 rounded-full bg-accent" />
          <span class="font-medium text-ink">MCP</span>
          <span>21 tools</span>
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-ground px-2.5 text-[12px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-raised"
          @click="copyMcpConfig"
        >
          <Check v-if="copiedMcp" class="h-3.5 w-3.5 text-positive" />
          <Copy v-else class="h-3.5 w-3.5 text-muted" />
          <span>{{ copiedMcp ? "MCP Config Copied" : "Copy MCP Config" }}</span>
        </button>

        <button
          type="button"
          class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-ground px-2.5 text-[12px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-raised disabled:opacity-50"
          :disabled="downloadingSdk"
          @click="downloadSdk"
        >
          <Download class="h-3.5 w-3.5 text-muted" />
          <span>Typed SDK</span>
        </button>

        <RouterLink
          to="/sandbox"
          class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-ground px-2.5 text-[12px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-raised"
        >
          <Braces class="h-3.5 w-3.5 text-muted" />
          <span>API Sandbox</span>
        </RouterLink>
      </div>
    </div>

    <!-- Smart First-Boot Launchpad (when 0 user collections exist) -->
    <div
      v-if="schemaStore.userCollections.value.length === 0 && !schemaStore.state.loading"
      class="rounded-[8px] border border-line bg-surface p-6"
    >
      <h2 class="text-[15px] font-semibold text-ink">Get started with Yunus</h2>
      <p class="mt-1 text-[13px] text-muted">
        Your D1 database is connected and ready. Create your first table directly or let an AI agent
        scaffold it over <code class="font-mono text-ink">/api/mcp</code>.
      </p>

      <div class="mt-5 grid gap-3 sm:grid-cols-3">
        <RouterLink
          to="/schema?create=1"
          class="group rounded-[8px] border border-line bg-ground p-4 transition-colors hover:border-line-strong"
        >
          <Database class="h-4 w-4 text-accent" />
          <p class="mt-2.5 text-[13px] font-medium text-ink">1. Create a collection</p>
          <p class="mt-1 text-[12px] text-muted">
            Model tables and foreign keys in Schema Studio or standard SQL migrations.
          </p>
        </RouterLink>

        <RouterLink
          to="/access"
          class="group rounded-[8px] border border-line bg-ground p-4 transition-colors hover:border-line-strong"
        >
          <Shield class="h-4 w-4 text-accent" />
          <p class="mt-2.5 text-[13px] font-medium text-ink">2. Configure access</p>
          <p class="mt-1 text-[12px] text-muted">
            Set public/role rules visually or add tenants for automatic isolation.
          </p>
        </RouterLink>

        <RouterLink
          to="/settings/tokens"
          class="group rounded-[8px] border border-line bg-ground p-4 transition-colors hover:border-line-strong"
        >
          <Sparkles class="h-4 w-4 text-accent" />
          <p class="mt-2.5 text-[13px] font-medium text-ink">3. Connect SDK or MCP</p>
          <p class="mt-1 text-[12px] text-muted">
            Mint a scoped API key and connect your app or AI coding agent.
          </p>
        </RouterLink>
      </div>
    </div>

    <!-- Main 2-Column Workspace Grid (Collections + Operational Activity) -->
    <div v-else class="grid gap-6 lg:grid-cols-12">
      <!-- Left: Collections Launchpad -->
      <section
        :class="[
          'overflow-hidden rounded-[8px] border border-line bg-surface',
          isAdmin ? 'lg:col-span-8' : 'lg:col-span-12',
        ]"
      >
        <div class="flex items-center justify-between border-b border-rule px-4 py-3">
          <h2 class="text-[13px] font-semibold text-ink">Collections</h2>
          <RouterLink
            to="/schema"
            class="inline-flex items-center gap-1 text-[12px] text-muted transition-colors hover:text-ink"
          >
            <span>Schema Studio</span>
            <ArrowRight class="h-3 w-3" />
          </RouterLink>
        </div>

        <div class="divide-y divide-rule">
          <div
            v-for="col in schemaStore.userCollections.value"
            :key="col.collection"
            class="group flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-subtle"
          >
            <RouterLink
              :to="`/content/${col.collection}`"
              class="flex min-w-0 flex-1 items-center gap-3"
            >
              <div
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-rule bg-ground text-muted group-hover:text-ink"
              >
                <component :is="iconForCollection(col.icon)" class="h-4 w-4" />
              </div>
              <div class="min-w-0">
                <p class="truncate text-[13.5px] font-medium text-ink">
                  {{ humanizeName(col.collection) }}
                </p>
                <p class="truncate font-mono text-[11px] text-faint">
                  {{ col.collection }} · {{ col.fields.length }} fields
                </p>
              </div>
            </RouterLink>

            <div class="flex shrink-0 items-center gap-3">
              <span class="font-mono text-[12px] tabular-nums text-muted">
                {{ col.rowCount ?? 0 }} rows
              </span>
              <RouterLink
                :to="`/content/${col.collection}?create=1`"
                class="inline-flex h-7 items-center gap-1 rounded-[5px] border border-line bg-ground px-2 text-[12px] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                :title="`New ${humanizeName(col.collection)} record`"
              >
                <Plus class="h-3 w-3" />
                <span>New</span>
              </RouterLink>
            </div>
          </div>
        </div>
      </section>

      <!-- Right: Operational Signals (Admin Activity Feed) -->
      <section
        v-if="isAdmin"
        class="overflow-hidden rounded-[8px] border border-line bg-surface lg:col-span-4"
      >
        <div class="flex items-center justify-between border-b border-rule px-4 py-3">
          <div class="flex items-center gap-1.5">
            <History class="h-3.5 w-3.5 text-muted" />
            <h2 class="text-[13px] font-semibold text-ink">Recent Activity</h2>
          </div>
          <RouterLink
            to="/activity"
            class="text-[12px] text-muted transition-colors hover:text-ink"
          >
            View all
          </RouterLink>
        </div>

        <div v-if="loadingActivity" class="px-4 py-8 text-center text-[12px] text-faint">
          Loading activity...
        </div>

        <div v-else-if="recentActivity.length === 0" class="px-4 py-8 text-center text-[12px] text-faint">
          No recent activity yet.
        </div>

        <div v-else class="divide-y divide-rule">
          <div
            v-for="entry in recentActivity"
            :key="entry.id"
            class="flex items-start gap-2.5 px-4 py-2.5"
          >
            <span
              :class="['mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', dotClassForAction(entry.action)]"
            />
            <div class="min-w-0 flex-1">
              <p class="truncate text-[12.5px] text-ink">
                <span class="font-medium capitalize">{{ entry.action }}</span>
                <span class="text-muted"> · {{ entry.collection }}</span>
                <span v-if="entry.item" class="font-mono text-[11px] text-faint">
                  #{{ entry.item }}
                </span>
              </p>
              <p class="mt-0.5 truncate text-[11px] text-faint">
                {{ entry.actor_email || "System" }} · {{ shortTime(entry.timestamp) }}
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
