<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { RouterLink } from "vue-router";
import {
  AlertTriangle,
  ArrowRight,
  Braces,
  Check,
  ChevronDown,
  Copy,
  Database,
  Download,
  FileText,
  History,
  KeyRound,
  Link2,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  Table2,
  Tag,
  Users,
  Webhook,
  Workflow,
  X,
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

interface FlowSummary {
  id: string;
  name: string;
  status: string;
  last_status: string | null;
}

interface WebhookSummary {
  id: string;
  name: string;
  status: string;
  last_success: boolean | null;
  last_error: string | null;
}

interface OperationalAlert {
  id: string;
  kind: "flow" | "webhook";
  title: string;
  detail: string;
  to: string;
}

const auth = useAuthStore();
const schemaStore = useSchemaStore();

const recentActivity = ref<CmsActivityEntry[]>([]);
const loadingActivity = ref(false);
const health = ref<HealthResponse | null>(null);
const operationalAlerts = ref<OperationalAlert[]>([]);

const mcpMenuOpen = ref(false);
const mcpMenuRef = ref<HTMLElement | null>(null);
const mcpStatus = ref<string | null>(null);
const mintingMcp = ref(false);
const downloadingSdk = ref(false);

const apiKeysLoaded = ref(false);
const hasApiKeys = ref(true);
const mcpCardDismissed = ref(false);
const mcpGuideOpen = ref(false);
const mcpJustConfigured = ref(false);

const pendingMigrations = ref<Array<{ name: string; description: string }>>([]);
const applyingMigrations = ref(false);
const migrationError = ref<string | null>(null);

async function applyPendingSystemUpdate() {
  if (applyingMigrations.value) return;
  applyingMigrations.value = true;
  migrationError.value = null;
  try {
    const res = await apiFetch<{
      data: { status: { pending: Array<{ name: string; description: string }> } };
    }>("/api/settings/system/migrate", { method: "POST" });
    pendingMigrations.value = res.data.status.pending;
    await schemaStore.fetchSchema(true);
  } catch (err) {
    migrationError.value =
      err instanceof Error ? err.message : "Failed to apply system migrations.";
  } finally {
    applyingMigrations.value = false;
  }
}

const MCP_DISMISS_KEY = "flatbase:mcp-callout-dismissed";

const showMcpCallout = computed(
  () => isAdmin.value && apiKeysLoaded.value && !hasApiKeys.value && !mcpCardDismissed.value
);

function dismissMcpCallout() {
  mcpCardDismissed.value = true;
  try {
    localStorage.setItem(MCP_DISMISS_KEY, "1");
  } catch {
    // Ignore storage failures
  }
}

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

async function loadOperationalSignals() {
  if (!isAdmin.value) return;
  loadingActivity.value = true;
  try {
    const [actRes, flowsRes, hooksRes, keysRes, sysRes] = await Promise.allSettled([
      apiFetch<{ data: CmsActivityEntry[] }>("/api/activity?limit=8"),
      apiFetch<{ data: FlowSummary[] }>("/api/flows"),
      apiFetch<{ data: WebhookSummary[] }>("/api/webhooks"),
      apiFetch<{ data: Array<{ id: string }> }>("/api/keys"),
      apiFetch<{ data: { pending: Array<{ name: string; description: string }> } }>(
        "/api/settings/system"
      ),
    ]);

    if (sysRes.status === "fulfilled") {
      pendingMigrations.value = sysRes.value.data.pending ?? [];
    }

    if (keysRes.status === "fulfilled") {
      hasApiKeys.value = (keysRes.value.data?.length ?? 0) > 0;
      apiKeysLoaded.value = true;
    }

    if (actRes.status === "fulfilled") {
      recentActivity.value = actRes.value.data;
    }

    const alerts: OperationalAlert[] = [];
    if (flowsRes.status === "fulfilled") {
      for (const f of flowsRes.value.data) {
        if (f.last_status === "error") {
          alerts.push({
            id: `flow-${f.id}`,
            kind: "flow",
            title: `Flow "${f.name}" failed`,
            detail: "Last run exited with error",
            to: "/flows",
          });
        }
      }
    }
    if (hooksRes.status === "fulfilled") {
      for (const w of hooksRes.value.data) {
        if (w.last_success === false) {
          alerts.push({
            id: `hook-${w.id}`,
            kind: "webhook",
            title: `Webhook "${w.name}" failed`,
            detail: w.last_error || "Last delivery returned non-2xx",
            to: "/webhooks",
          });
        }
      }
    }
    operationalAlerts.value = alerts;
  } finally {
    loadingActivity.value = false;
  }
}

async function refreshAll() {
  await Promise.all([schemaStore.fetchSchema(true), loadHealth(), loadOperationalSignals()]);
}

function buildMcpSnippet(token: string) {
  return JSON.stringify(
    {
      mcpServers: {
        flatbase: {
          url: `${window.location.origin}/api/mcp`,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  );
}

async function copyTextFeedback(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    mcpStatus.value = label;
    setTimeout(() => {
      mcpStatus.value = null;
    }, 2600);
  } catch {
    mcpStatus.value = "Copy failed";
  }
}

async function copyMcpTemplate() {
  mcpMenuOpen.value = false;
  await copyTextFeedback(buildMcpSnippet("<YOUR_FLATBASE_API_KEY>"), "Template copied");
}

async function mintAndCopyMcp(scope: "read" | "*") {
  if (mintingMcp.value) return;
  mintingMcp.value = true;
  mcpMenuOpen.value = false;
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const keyName = scope === "*" ? `MCP Builder (${stamp})` : `MCP Read-Only (${stamp})`;
    const res = await apiFetch<{ data: { token: string } }>("/api/keys", {
      method: "POST",
      body: JSON.stringify({
        name: keyName,
        scopes: [scope],
      }),
    });
    await copyTextFeedback(
      buildMcpSnippet(res.data.token),
      scope === "*" ? "Builder key minted & copied" : "Read-only key minted & copied"
    );
    mcpJustConfigured.value = true;
    mcpGuideOpen.value = true;
  } catch {
    mcpStatus.value = "Failed to mint key";
    setTimeout(() => {
      mcpStatus.value = null;
    }, 2600);
  } finally {
    mintingMcp.value = false;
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
    a.download = "flatbase-sdk.ts";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } finally {
    downloadingSdk.value = false;
  }
}

function onDocumentClick(event: MouseEvent) {
  if (mcpMenuOpen.value && mcpMenuRef.value && !mcpMenuRef.value.contains(event.target as Node)) {
    mcpMenuOpen.value = false;
  }
}

onMounted(() => {
  try {
    mcpCardDismissed.value = localStorage.getItem(MCP_DISMISS_KEY) === "1";
  } catch {
    mcpCardDismissed.value = false;
  }
  loadHealth();
  loadOperationalSignals();
  document.addEventListener("click", onDocumentClick);
});

onUnmounted(() => {
  document.removeEventListener("click", onDocumentClick);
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
          class="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-primary px-3 text-[13px] font-medium text-primary-ink transition-colors duration-100 hover:bg-primary-hover"
        >
          <Plus class="h-3.5 w-3.5" />
          <span>New Collection</span>
        </RouterLink>
      </div>
    </div>

    <!-- Dot-Matrix KPI Telemetry Strip -->
    <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="rounded-[12px] bg-surface p-4">
        <p class="text-[11px] font-medium uppercase tracking-wider text-faint">Collections</p>
        <p class="font-display mt-2 text-[32px] font-bold leading-none text-ink">
          {{ schemaStore.userCollections.value.length }}
        </p>
      </div>
      <div class="rounded-[12px] bg-surface p-4">
        <p class="text-[11px] font-medium uppercase tracking-wider text-faint">Total records</p>
        <p class="font-display mt-2 text-[32px] font-bold leading-none text-ink">
          {{ totalRows.toLocaleString() }}
        </p>
      </div>
      <div class="rounded-[12px] bg-surface p-4">
        <p class="text-[11px] font-medium uppercase tracking-wider text-faint">Relations</p>
        <p class="font-display mt-2 text-[32px] font-bold leading-none text-ink">
          {{ userRelations.length }}
        </p>
      </div>
      <div class="rounded-[12px] bg-surface p-4">
        <p class="text-[11px] font-medium uppercase tracking-wider text-faint">Schema rev</p>
        <p class="font-display mt-2 text-[32px] font-bold leading-none text-ink">
          v{{ schemaStore.state.snapshot?.version ?? 1 }}
        </p>
      </div>
    </div>

    <!-- Actionable Connect & Runtime Strip -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3.5"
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
          <span>23 tools</span>
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <!-- 1-Click MCP Connect Dropdown -->
        <div ref="mcpMenuRef" class="relative">
          <button
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-raised px-3 text-[12px] font-medium text-ink transition-colors duration-100 hover:bg-active disabled:opacity-50"
            :disabled="mintingMcp"
            @click="mcpMenuOpen = !mcpMenuOpen"
          >
            <Check v-if="mcpStatus" class="h-3.5 w-3.5 text-positive" />
            <Sparkles v-else class="h-3.5 w-3.5 text-accent" />
            <span>{{ mcpStatus || (mintingMcp ? "Minting key..." : "Connect MCP") }}</span>
            <ChevronDown class="h-3 w-3 text-faint" />
          </button>

          <div
            v-if="mcpMenuOpen"
            class="absolute right-0 top-10 z-40 w-64 overflow-hidden rounded-[12px] bg-subtle p-1.5 shadow-2xl"
          >
            <button
              type="button"
              class="flex w-full items-start gap-2.5 rounded-[6px] px-2.5 py-2 text-left transition-colors hover:bg-raised"
              @click="mintAndCopyMcp('read')"
            >
              <KeyRound class="mt-0.5 h-3.5 w-3.5 shrink-0 text-positive" />
              <div class="min-w-0">
                <p class="text-[12px] font-medium text-ink">Mint read-only key &amp; copy</p>
                <p class="text-[11px] text-faint">Query items, aggregate &amp; fetch SDK</p>
              </div>
            </button>

            <button
              v-if="isAdmin"
              type="button"
              class="flex w-full items-start gap-2.5 rounded-[6px] px-2.5 py-2 text-left transition-colors hover:bg-raised"
              @click="mintAndCopyMcp('*')"
            >
              <Sparkles class="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
              <div class="min-w-0">
                <p class="text-[12px] font-medium text-ink">Mint builder key (*) &amp; copy</p>
                <p class="text-[11px] text-faint">Full 23-tool schema, RBAC &amp; flow setup</p>
              </div>
            </button>

            <div class="my-1 h-px bg-rule" />

            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] text-muted transition-colors hover:bg-raised hover:text-ink"
              @click="copyMcpTemplate"
            >
              <Copy class="h-3.5 w-3.5" />
              <span>Copy template only</span>
            </button>
          </div>
        </div>

        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-raised px-3 text-[12px] font-medium text-ink transition-colors duration-100 hover:bg-active disabled:opacity-50"
          :disabled="downloadingSdk"
          @click="downloadSdk"
        >
          <Download class="h-3.5 w-3.5 text-muted" />
          <span>Typed SDK</span>
        </button>

        <RouterLink
          to="/sandbox"
          class="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-raised px-3 text-[12px] font-medium text-ink transition-colors duration-100 hover:bg-active"
        >
          <Braces class="h-3.5 w-3.5 text-muted" />
          <span>API Sandbox</span>
        </RouterLink>
      </div>
    </div>

    <!-- Pending System Migration Banner (Admin only) -->
    <div
      v-if="isAdmin && pendingMigrations.length > 0"
      class="flex flex-wrap items-center justify-between gap-4 rounded-[16px] bg-accent-soft px-4 py-3.5"
    >
      <div class="min-w-0">
        <p class="text-[13px] font-semibold text-accent-ink">
          Database update available ({{ pendingMigrations.length }} pending)
        </p>
        <p class="mt-0.5 text-[12px] text-muted">
          {{ pendingMigrations[0]?.name }} — {{ pendingMigrations[0]?.description }}
        </p>
        <p v-if="migrationError" class="mt-1 text-[12px] text-negative-ink">{{ migrationError }}</p>
      </div>
      <Button size="sm" :disabled="applyingMigrations" @click="applyPendingSystemUpdate">
        {{ applyingMigrations ? "Applying..." : "Apply System Update" }}
      </Button>
    </div>

    <!-- Guided MCP Setup Callout (shown when no API keys exist yet) -->
    <div
      v-if="showMcpCallout"
      class="rounded-[16px] bg-surface p-5"
    >
      <div class="flex items-start justify-between gap-4">
        <div class="flex items-start gap-3">
          <div
            class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-raised text-accent"
          >
            <Sparkles class="h-4 w-4" />
          </div>
          <div class="space-y-1">
            <h2 class="text-[14px] font-semibold text-ink">
              {{ mcpJustConfigured ? "MCP config copied — paste into your AI app" : "Connect your AI assistant in one click" }}
            </h2>
            <p class="max-w-[64ch] text-[13px] leading-relaxed text-muted">
              {{
                mcpJustConfigured
                  ? "We generated a dedicated API key and copied your ready-to-paste MCP configuration to your clipboard."
                  : "Let Claude, Cursor, or Antigravity create collections, organize data, or answer questions about your workspace — no manual JSON editing required."
              }}
            </p>
          </div>
        </div>

        <button
          type="button"
          class="rounded-[5px] p-1 text-faint transition-colors hover:bg-raised hover:text-ink"
          title="Dismiss"
          aria-label="Dismiss MCP setup card"
          @click="dismissMcpCallout"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-2 pl-12">
        <Button
          size="md"
          :disabled="mintingMcp"
          @click="mintAndCopyMcp('read')"
        >
          <KeyRound class="h-3.5 w-3.5" />
          <span>{{ mintingMcp ? "Setting up..." : "1-Click Setup (Read-Only)" }}</span>
        </Button>

        <Button
          variant="outline"
          size="md"
          :disabled="mintingMcp"
          @click="mintAndCopyMcp('*')"
        >
          <Sparkles class="h-3.5 w-3.5" />
          <span>Builder Setup (Can Create Tables)</span>
        </Button>

        <button
          type="button"
          class="ml-1 text-[12px] font-medium text-muted transition-colors hover:text-ink"
          @click="mcpGuideOpen = !mcpGuideOpen"
        >
          {{ mcpGuideOpen ? "Hide steps" : "How do I paste this?" }}
        </button>
      </div>

      <ol
        v-if="mcpGuideOpen"
        class="mt-4 ml-12 space-y-1.5 rounded-[6px] border border-rule bg-subtle px-4 py-3 text-[12px] text-muted list-decimal list-inside"
      >
        <li>Click <strong class="text-ink">1-Click Setup</strong> (safe read-only) or <strong class="text-ink">Builder Setup</strong> above to copy your ready-made config.</li>
        <li>Open <strong class="text-ink">MCP Servers</strong> in Claude, Cursor, Windsurf, or Antigravity settings.</li>
        <li>Paste the snippet and save — your assistant can now work directly with <span class="font-mono text-ink">{{ auth.state.projectName }}</span>.</li>
      </ol>
    </div>

    <!-- Smart First-Boot Launchpad (when 0 user collections exist) -->
    <div
      v-if="schemaStore.userCollections.value.length === 0 && !schemaStore.state.loading"
      class="rounded-[8px] border border-line bg-surface p-6"
    >
      <h2 class="text-[15px] font-semibold text-ink">Get started with Flatbase</h2>
      <p class="mt-1 text-[13px] text-muted">
        Your D1 database is connected and ready. Create your first table directly or let an AI agent
        scaffold it over <code class="font-mono text-ink">/api/mcp</code>.
      </p>

      <div class="mt-5 grid gap-3 sm:grid-cols-3">
        <RouterLink
          to="/schema?create=1"
          class="group rounded-[12px] bg-raised p-4 transition-colors duration-100 hover:bg-active"
        >
          <Database class="h-4 w-4 text-accent" />
          <p class="mt-2.5 text-[13px] font-medium text-ink">1. Create a collection</p>
          <p class="mt-1 text-[12px] text-muted">
            Model tables and foreign keys in Schema Studio or standard SQL migrations.
          </p>
        </RouterLink>

        <RouterLink
          to="/access"
          class="group rounded-[12px] bg-raised p-4 transition-colors duration-100 hover:bg-active"
        >
          <Shield class="h-4 w-4 text-accent" />
          <p class="mt-2.5 text-[13px] font-medium text-ink">2. Configure access</p>
          <p class="mt-1 text-[12px] text-muted">
            Set public/role rules visually or add tenants for automatic isolation.
          </p>
        </RouterLink>

        <RouterLink
          to="/settings/tokens"
          class="group rounded-[12px] bg-raised p-4 transition-colors duration-100 hover:bg-active"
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
    <div v-else class="grid gap-4 lg:grid-cols-12">
      <!-- Left: Collections Launchpad -->
      <section
        :class="[
          'overflow-hidden rounded-[16px] bg-surface',
          isAdmin ? 'lg:col-span-8' : 'lg:col-span-12',
        ]"
      >
        <div class="flex items-center justify-between bg-raised/60 px-4 py-3">
          <h2 class="text-[13px] font-semibold text-ink">Collections</h2>
          <RouterLink
            to="/schema"
            class="inline-flex items-center gap-1 text-[12px] text-muted transition-colors hover:text-ink"
          >
            <span>Schema Studio</span>
            <ArrowRight class="h-3 w-3" />
          </RouterLink>
        </div>

        <div class="space-y-0.5 p-2">
          <div
            v-for="col in schemaStore.userCollections.value"
            :key="col.collection"
            class="group flex items-center justify-between gap-4 rounded-[10px] px-3 py-2.5 transition-colors duration-100 hover:bg-raised"
          >
            <RouterLink
              :to="`/content/${col.collection}`"
              class="flex min-w-0 flex-1 items-center gap-3"
            >
              <div
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-raised text-muted transition-colors group-hover:bg-active group-hover:text-ink"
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
                class="inline-flex h-7 items-center gap-1 rounded-[8px] bg-raised px-2.5 text-[12px] font-medium text-muted transition-colors duration-100 hover:bg-active hover:text-ink"
                :title="`New ${humanizeName(col.collection)} record`"
              >
                <Plus class="h-3 w-3" />
                <span>New</span>
              </RouterLink>
            </div>
          </div>
        </div>
      </section>

      <!-- Right: Operational Signals (Failed Flows/Webhooks + Recent Activity) -->
      <section v-if="isAdmin" class="space-y-4 lg:col-span-4">
        <!-- Failed Flow / Webhook Alerts (only appears when something needs attention) -->
        <div
          v-if="operationalAlerts.length > 0"
          class="overflow-hidden rounded-[16px] bg-negative-bg"
        >
          <div class="flex items-center gap-1.5 px-4 py-3">
            <AlertTriangle class="h-3.5 w-3.5 text-negative-ink" />
            <h2 class="text-[12.5px] font-semibold text-negative-ink">
              Needs attention ({{ operationalAlerts.length }})
            </h2>
          </div>
          <div class="space-y-1 px-2 pb-2">
            <RouterLink
              v-for="alert in operationalAlerts"
              :key="alert.id"
              :to="alert.to"
              class="flex items-start gap-2.5 rounded-[10px] px-2.5 py-2 transition-opacity hover:opacity-85"
            >
              <Workflow
                v-if="alert.kind === 'flow'"
                class="mt-0.5 h-3.5 w-3.5 shrink-0 text-negative-ink"
              />
              <Webhook v-else class="mt-0.5 h-3.5 w-3.5 shrink-0 text-negative-ink" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-[12px] font-medium text-negative-ink">{{ alert.title }}</p>
                <p class="truncate text-[11px] text-negative-ink/80">{{ alert.detail }}</p>
              </div>
              <ArrowRight class="mt-0.5 h-3 w-3 shrink-0 text-negative-ink" />
            </RouterLink>
          </div>
        </div>

        <!-- Recent Activity Feed -->
        <div class="overflow-hidden rounded-[16px] bg-surface">
          <div class="flex items-center justify-between bg-raised/60 px-4 py-3">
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

          <div
            v-else-if="recentActivity.length === 0"
            class="px-4 py-8 text-center text-[12px] text-faint"
          >
            No recent activity yet.
          </div>

          <div v-else class="space-y-0.5 p-2">
            <div
              v-for="entry in recentActivity"
              :key="entry.id"
              class="flex items-start gap-2.5 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-raised/60"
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
        </div>
      </section>
    </div>
  </div>
</template>
