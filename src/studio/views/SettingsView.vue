<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Check, Copy, ExternalLink, KeyRound, Lock, Monitor, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-vue-next";
import type { ApiKeyType, CmsEnvSecret, CmsSettings, CmsTenant, StudioThemePreference } from "@shared/types";
import { FLATBASE_VERSION } from "@shared/version";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import { useSchemaStore } from "@/stores/schema";
import { STUDIO_THEMES, THEME_PREFERENCES, useThemeStore } from "@/stores/theme";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import Input from "@/components/ui/Input.vue";
import Select from "@/components/ui/Select.vue";

const VisualEditorSitesCard = defineAsyncComponent(
  () => import("@/modules/visual-editing/VisualEditorSitesCard.vue")
);
const BackupScheduleBar = defineAsyncComponent(
  () => import("@/components/BackupScheduleBar.vue")
);

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const schemaStore = useSchemaStore();
const themeStore = useThemeStore();

const isTokensSection = computed(() => route.name === "settings-tokens");
const isAdmin = computed(() => Boolean(auth.state.user?.admin_access));

const projectNameInput = ref(auth.state.projectName);
const defaultThemeInput = ref<StudioThemePreference>(themeStore.workspaceDefault.value);
const savingDefaultTheme = ref(false);
const defaultThemeSaved = ref(false);
const defaultThemeError = ref<string | null>(null);
const savingSettings = ref(false);
const settingsSaved = ref(false);
const settingsError = ref<string | null>(null);

interface SystemStatusResponse {
  version: string;
  applied: string[];
  pending: Array<{ name: string; description: string }>;
  upToDate: boolean;
}

const systemStatus = ref<SystemStatusResponse | null>(null);
const applyingSystemUpdate = ref(false);
const systemUpdateMessage = ref<string | null>(null);
const systemUpdateError = ref<string | null>(null);

async function fetchSystemStatus() {
  if (!isAdmin.value) return;
  try {
    const res = await apiFetch<{ data: SystemStatusResponse }>("/api/settings/system");
    systemStatus.value = res.data;
  } catch {
    systemStatus.value = null;
  }
}

async function applySystemUpdate() {
  if (!isAdmin.value || applyingSystemUpdate.value) return;
  applyingSystemUpdate.value = true;
  systemUpdateError.value = null;
  systemUpdateMessage.value = null;
  try {
    const res = await apiFetch<{
      data: { appliedNow: string[]; status: SystemStatusResponse };
    }>("/api/settings/system/migrate", { method: "POST" });
    systemStatus.value = res.data.status;
    systemUpdateMessage.value =
      res.data.appliedNow.length > 0
        ? `Applied ${res.data.appliedNow.join(", ")}.`
        : "System schema is already up to date.";
    await schemaStore.fetchSchema(true);
  } catch (err) {
    systemUpdateError.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to apply system migrations.";
  } finally {
    applyingSystemUpdate.value = false;
  }
}

watch(
  () => themeStore.workspaceDefault.value,
  (val) => {
    defaultThemeInput.value = val;
  }
);

async function saveWorkspaceDefaultTheme() {
  if (!isAdmin.value || savingDefaultTheme.value) return;
  savingDefaultTheme.value = true;
  defaultThemeError.value = null;
  defaultThemeSaved.value = false;
  try {
    const res = await apiFetch<{ data: CmsSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ default_theme: defaultThemeInput.value }),
    });
    themeStore.setWorkspaceDefault(res.data.default_theme);
    defaultThemeSaved.value = true;
    setTimeout(() => {
      defaultThemeSaved.value = false;
    }, 1800);
  } catch (err) {
    defaultThemeError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save default theme.";
  } finally {
    savingDefaultTheme.value = false;
  }
}

const generatedToken = ref<string | null>(null);
const generatingToken = ref(false);
const tokenError = ref<string | null>(null);
const copiedToken = ref(false);
const copiedCurl = ref(false);

watch(
  () => auth.state.projectName,
  (val) => {
    projectNameInput.value = val;
  }
);

const origin = computed(() =>
  typeof window !== "undefined" ? window.location.origin : "https://your-worker.workers.dev"
);

const sampleCollection = computed(
  () => schemaStore.userCollections.value[0]?.collection ?? "items"
);

const curlSnippet = computed(() => {
  const tokenDisplay = generatedToken.value
    ? generatedToken.value
    : "<YOUR_STATIC_API_TOKEN>";
  return `curl -H "Authorization: Bearer ${tokenDisplay}" \\\n  "${origin.value}/api/items/${sampleCollection.value}"`;
});

const fetchSnippet = computed(() => {
  const tokenDisplay = generatedToken.value
    ? generatedToken.value
    : "<YOUR_STATIC_API_TOKEN>";
  return `const res = await fetch("${origin.value}/api/items/${sampleCollection.value}", {\n  headers: { Authorization: "Bearer ${tokenDisplay}" },\n});\nconst { data } = await res.json();`;
});

async function saveProjectSettings() {
  if (!isAdmin.value || !projectNameInput.value.trim() || savingSettings.value) return;
  savingSettings.value = true;
  settingsError.value = null;
  settingsSaved.value = false;
  try {
    const res = await apiFetch<{ data: CmsSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ project_name: projectNameInput.value.trim() }),
    });
    auth.state.projectName = res.data.project_name;
    settingsSaved.value = true;
    setTimeout(() => {
      settingsSaved.value = false;
    }, 1800);
  } catch (err) {
    settingsError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save settings.";
  } finally {
    savingSettings.value = false;
  }
}

async function handleGenerateToken() {
  generatingToken.value = true;
  tokenError.value = null;
  try {
    generatedToken.value = await auth.generateApiToken();
  } catch (err) {
    tokenError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to generate token.";
  } finally {
    generatingToken.value = false;
  }
}

interface ScopedApiKey {
  id: string;
  name: string;
  key_prefix: string;
  key_type?: ApiKeyType;
  tenant_id?: string | null;
  allowed_origins?: string[];
  scopes: string[];
  status: "active" | "revoked" | "expired";
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

const apiKeys = ref<ScopedApiKey[]>([]);
const tenants = ref<CmsTenant[]>([]);
const loadingKeys = ref(false);
const keyNameInput = ref("");
const keyTypeInput = ref<ApiKeyType>("secret");
const keyScopeInput = ref<"*" | "read" | "write" | "custom">("read");
const customScopesInput = ref("");
const keyTenantInput = ref<string>("__none__");
const keyAllowedOriginsInput = ref("");
const keyExpiryInput = ref<string>("90");
const creatingKey = ref(false);
const createdKeySecret = ref<string | null>(null);
const copiedKeySecret = ref(false);
const keyError = ref<string | null>(null);
const copiedMcpConfig = ref(false);

// Encrypted Flow / Integration Secrets
const envSecrets = ref<CmsEnvSecret[]>([]);
const loadingSecrets = ref(false);
const secretNameInput = ref("");
const secretValueInput = ref("");
const secretTenantInput = ref<string>("__global__");
const savingSecret = ref(false);
const secretError = ref<string | null>(null);
const copiedSecretRef = ref<string | null>(null);

watch(keyTypeInput, (nextType) => {
  if (nextType === "publishable" && keyScopeInput.value === "*") {
    keyScopeInput.value = "custom";
  }
});

const tenantNameMap = computed(() => {
  const m = new Map<string, string>();
  for (const t of tenants.value) m.set(t.id, t.name);
  return m;
});

function appendCustomScope(scope: string) {
  const existing = customScopesInput.value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!existing.includes(scope)) {
    existing.push(scope);
    customScopesInput.value = existing.join(", ");
  }
  keyScopeInput.value = "custom";
}

async function fetchTenants() {
  if (!isAdmin.value) return;
  try {
    const res = await apiFetch<{ data: CmsTenant[] }>("/api/tenants");
    tenants.value = res.data;
  } catch {
    tenants.value = [];
  }
}

async function fetchEnvSecrets() {
  if (!isAdmin.value) return;
  loadingSecrets.value = true;
  try {
    const res = await apiFetch<{ data: CmsEnvSecret[] }>("/api/secrets");
    envSecrets.value = res.data;
  } catch {
    envSecrets.value = [];
  } finally {
    loadingSecrets.value = false;
  }
}

async function handleSaveSecret() {
  const name = secretNameInput.value.trim();
  const value = secretValueInput.value;
  if (!name || !value || savingSecret.value) return;
  savingSecret.value = true;
  secretError.value = null;
  try {
    await apiFetch("/api/secrets", {
      method: "POST",
      body: JSON.stringify({
        name,
        value,
        tenant_id: secretTenantInput.value === "__global__" ? null : secretTenantInput.value,
      }),
    });
    secretNameInput.value = "";
    secretValueInput.value = "";
    await fetchEnvSecrets();
  } catch (err) {
    secretError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save secret.";
  } finally {
    savingSecret.value = false;
  }
}

async function handleDeleteSecret(id: string) {
  secretError.value = null;
  try {
    await apiFetch(`/api/secrets/${encodeURIComponent(id)}`, { method: "DELETE" });
    await fetchEnvSecrets();
  } catch (err) {
    secretError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to delete secret.";
  }
}

async function copySecretPlaceholder(name: string) {
  await navigator.clipboard.writeText(`{{$secret.${name}}}`);
  copiedSecretRef.value = name;
  setTimeout(() => {
    if (copiedSecretRef.value === name) copiedSecretRef.value = null;
  }, 1500);
}

const mcpEndpoint = computed(() => `${origin.value}/api/mcp`);
const mcpConfigSnippet = computed(() => {
  const tokenDisplay = createdKeySecret.value || generatedToken.value || "<YOUR_SCOPED_API_KEY>";
  return JSON.stringify(
    {
      mcpServers: {
        flatbase: {
          url: mcpEndpoint.value,
          headers: {
            Authorization: `Bearer ${tokenDisplay}`,
          },
        },
      },
    },
    null,
    2
  );
});

async function copyMcpConfig() {
  await navigator.clipboard.writeText(mcpConfigSnippet.value);
  copiedMcpConfig.value = true;
  setTimeout(() => {
    copiedMcpConfig.value = false;
  }, 1500);
}

async function fetchApiKeys() {
  loadingKeys.value = true;
  try {
    const res = await apiFetch<{ data: ScopedApiKey[] }>("/api/keys");
    apiKeys.value = res.data;
  } catch {
    apiKeys.value = [];
  } finally {
    loadingKeys.value = false;
  }
}

watch(
  isTokensSection,
  (active) => {
    if (active) {
      void fetchApiKeys();
      void fetchTenants();
      void fetchEnvSecrets();
    } else {
      void fetchSystemStatus();
    }
  },
  { immediate: true }
);

async function handleCreateApiKey() {
  const name = keyNameInput.value.trim();
  if (!name || creatingKey.value) return;
  creatingKey.value = true;
  keyError.value = null;
  createdKeySecret.value = null;
  try {
    const days = keyExpiryInput.value === "never" ? null : Number(keyExpiryInput.value);
    const scopes =
      keyScopeInput.value === "custom"
        ? customScopesInput.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : keyScopeInput.value === "write"
          ? ["read", "write"]
          : [keyScopeInput.value];

    if (scopes.length === 0) {
      keyError.value = "Provide at least one scope (e.g. posts:read, files:upload_private).";
      creatingKey.value = false;
      return;
    }

    const allowedOrigins =
      keyTypeInput.value === "publishable" && keyAllowedOriginsInput.value.trim()
        ? keyAllowedOriginsInput.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : null;

    const tenantId =
      keyTenantInput.value && keyTenantInput.value !== "__none__" ? keyTenantInput.value : null;

    const res = await apiFetch<{ data: ScopedApiKey & { token: string } }>("/api/keys", {
      method: "POST",
      body: JSON.stringify({
        name,
        key_type: keyTypeInput.value,
        scopes,
        tenant_id: tenantId,
        allowed_origins: allowedOrigins,
        expires_in_days: days,
      }),
    });
    createdKeySecret.value = res.data.token;
    keyNameInput.value = "";
    customScopesInput.value = "";
    keyAllowedOriginsInput.value = "";
    await fetchApiKeys();
  } catch (err) {
    keyError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to create API key.";
  } finally {
    creatingKey.value = false;
  }
}

async function handleRevokeApiKey(id: string) {
  keyError.value = null;
  try {
    await apiFetch(`/api/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
    await fetchApiKeys();
  } catch (err) {
    keyError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to revoke API key.";
  }
}

async function copyKeySecret() {
  if (!createdKeySecret.value) return;
  await navigator.clipboard.writeText(createdKeySecret.value);
  copiedKeySecret.value = true;
  setTimeout(() => {
    copiedKeySecret.value = false;
  }, 1500);
}

const activeAnchor = ref<string>("sec-workspace");

// Phase 11 — Backups & Active Sessions
interface BackupItem {
  key: string;
  size: number;
  uploaded: string;
  version: string | null;
  collections: number;
  rows: number;
}
interface SessionItem {
  id: string;
  user_id: string;
  user_email: string | null;
  ip: string | null;
  user_agent: string | null;
  expires_at: string;
  created_at: string;
}

const backups = ref<BackupItem[]>([]);
const backupsStorageEnabled = ref(true);
const loadingBackups = ref(false);
const creatingBackup = ref(false);
const restoringBackupKey = ref<string | null>(null);
const restorePreview = ref<{
  key: string;
  collections: number;
  totalRows: number;
  schemaChanges: number;
} | null>(null);
const restoreSuccess = ref<string | null>(null);
const backupError = ref<string | null>(null);

const sessions = ref<SessionItem[]>([]);
const loadingSessions = ref(false);
const sessionError = ref<string | null>(null);

async function fetchBackups() {
  if (!isAdmin.value) return;
  loadingBackups.value = true;
  backupError.value = null;
  try {
    const res = await apiFetch<{ data: BackupItem[]; meta?: { storage_enabled?: boolean } }>("/api/backups");
    backups.value = res.data;
    backupsStorageEnabled.value = res.meta?.storage_enabled !== false;
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : "Failed to load backups.";
  } finally {
    loadingBackups.value = false;
  }
}

async function handleCreateBackup() {
  if (creatingBackup.value) return;
  creatingBackup.value = true;
  backupError.value = null;
  try {
    await apiFetch("/api/backups", { method: "POST" });
    await fetchBackups();
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : "Failed to create backup.";
  } finally {
    creatingBackup.value = false;
  }
}

async function handleDeleteBackup(key: string) {
  backupError.value = null;
  try {
    await apiFetch(`/api/backups/${encodeURIComponent(key)}`, { method: "DELETE" });
    await fetchBackups();
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : "Failed to delete backup.";
  }
}

async function previewRestoreBackup(key: string) {
  backupError.value = null;
  restoreSuccess.value = null;
  try {
    const res = await apiFetch<{
      data: { key: string; collections: number; totalRows: number; schemaChanges: number };
    }>(`/api/backups/${encodeURIComponent(key)}/restore`, {
      method: "POST",
      body: JSON.stringify({ dryRun: true }),
    });
    restorePreview.value = res.data;
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : "Failed to preview backup restore.";
  }
}

async function confirmRestoreBackup() {
  if (!restorePreview.value || restoringBackupKey.value) return;
  const key = restorePreview.value.key;
  restoringBackupKey.value = key;
  backupError.value = null;
  try {
    const res = await apiFetch<{
      data: { restoredCollections: number; restoredRows: number };
    }>(`/api/backups/${encodeURIComponent(key)}/restore`, {
      method: "POST",
      body: JSON.stringify({ confirm: true }),
    });
    restorePreview.value = null;
    restoreSuccess.value = `Restored ${res.data.restoredRows} rows across ${res.data.restoredCollections} collections from ${key}.`;
    await schemaStore.fetchSchema(true);
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : "Failed to restore backup.";
  } finally {
    restoringBackupKey.value = null;
  }
}

async function fetchSessions() {
  loadingSessions.value = true;
  sessionError.value = null;
  try {
    const res = await apiFetch<{ data: SessionItem[] }>(
      isAdmin.value ? "/api/auth/sessions?all=1" : "/api/auth/sessions"
    );
    sessions.value = res.data;
  } catch (err) {
    sessionError.value = err instanceof Error ? err.message : "Failed to load sessions.";
  } finally {
    loadingSessions.value = false;
  }
}

async function handleRevokeSession(id: string) {
  sessionError.value = null;
  try {
    await apiFetch(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    await fetchSessions();
  } catch (err) {
    sessionError.value = err instanceof Error ? err.message : "Failed to revoke session.";
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

onMounted(() => {
  fetchBackups().catch(() => {});
  fetchSessions().catch(() => {});
});

const scrollspyItems = computed(() =>
  isTokensSection.value
    ? [
        { id: "sec-keys", label: "Scoped & Publishable Keys" },
        ...(isAdmin.value ? [{ id: "sec-secrets", label: "Encrypted Secrets" }] : []),
        { id: "sec-static-token", label: "Personal Static Token" },
        { id: "sec-mcp", label: "MCP Server" },
      ]
    : [
        { id: "sec-workspace", label: "Workspace Identity" },
        { id: "sec-appearance", label: "Appearance & Themes" },
        { id: "sec-runtime", label: "Runtime & System" },
        ...(isAdmin.value ? [{ id: "sec-backups", label: "D1 Backups (R2)" }] : []),
        { id: "sec-sessions", label: "Active Sessions" },
      ]
);

watch(
  isTokensSection,
  (tokens) => {
    activeAnchor.value = tokens ? "sec-keys" : "sec-workspace";
  },
  { immediate: true }
);

function scrollToSection(id: string) {
  activeAnchor.value = id;
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function formatKeyDate(iso: string | null): string {
  if (!iso) return "Never";
  return iso.slice(0, 10);
}

async function copyText(text: string, target: "token" | "curl") {
  await navigator.clipboard.writeText(text);
  if (target === "token") {
    copiedToken.value = true;
    setTimeout(() => {
      copiedToken.value = false;
    }, 1500);
  } else {
    copiedCurl.value = true;
    setTimeout(() => {
      copiedCurl.value = false;
    }, 1500);
  }
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-6">
    <!-- Title Row -->
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">
          {{ isTokensSection ? "API Tokens" : "General Settings" }}
        </h1>
        <p class="mt-0.5 text-[13px] text-muted">
          {{
            isTokensSection
              ? "Generate long-lived static bearer tokens for scripts, CI pipelines, and external frontends."
              : "Manage workspace identity, schema runtime status, and public API specifications."
          }}
        </p>
      </div>

      <Button
        v-if="!isTokensSection"
        variant="outline"
        size="md"
        :disabled="schemaStore.state.loading"
        @click="schemaStore.fetchSchema(true)"
      >
        <RefreshCw :class="['h-3.5 w-3.5', schemaStore.state.loading && 'animate-spin']" />
        <span>Re-introspect Schema</span>
      </Button>
    </div>

    <!-- Section Switcher (visible on mobile / quick toggle) -->
    <div class="flex items-center gap-6 border-b border-rule text-[13px] lg:hidden">
      <button
        type="button"
        @click="router.push('/settings')"
        :class="[
          'relative pb-2.5 transition-colors cursor-pointer',
          !isTokensSection ? 'font-semibold text-ink' : 'text-muted hover:text-ink',
        ]"
      >
        <span>General</span>
        <span v-if="!isTokensSection" class="absolute inset-x-0 bottom-0 h-[2px] bg-accent" />
      </button>
      <button
        type="button"
        @click="router.push('/settings/tokens')"
        :class="[
          'relative pb-2.5 transition-colors cursor-pointer',
          isTokensSection ? 'font-semibold text-ink' : 'text-muted hover:text-ink',
        ]"
      >
        <span>API Tokens</span>
        <span v-if="isTokensSection" class="absolute inset-x-0 bottom-0 h-[2px] bg-accent" />
      </button>
    </div>

    <!-- General Settings with Sticky Scrollspy Rail -->
    <div v-if="!isTokensSection" class="grid gap-8 lg:grid-cols-[190px_minmax(0,1fr)] lg:items-start">
      <nav aria-label="General settings sections" class="hidden space-y-0.5 lg:sticky lg:top-6 lg:block">
        <button
          v-for="item in scrollspyItems"
          :key="item.id"
          type="button"
          :class="[
            'flex w-full cursor-pointer items-center rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
            activeAnchor === item.id
              ? 'bg-subtle font-medium text-ink shadow-[inset_2px_0_0_var(--accent)]'
              : 'text-muted hover:bg-subtle hover:text-ink',
          ]"
          @click="scrollToSection(item.id)"
        >
          {{ item.label }}
        </button>
      </nav>

      <div class="max-w-3xl space-y-5">
      <div v-if="isAdmin" id="sec-visual-editor" class="scroll-mt-6">
        <VisualEditorSitesCard />
      </div>
      <Card id="sec-workspace" class="scroll-mt-6 overflow-hidden">
        <div class="border-b border-rule px-5 py-3.5">
          <h2 class="text-[14px] font-semibold text-ink">Workspace Identity</h2>
          <p class="mt-0.5 text-xs text-muted">
            Displayed in the navigation header, page titles, and generated OpenAPI schema.
          </p>
        </div>

        <form class="space-y-3 p-5" @submit.prevent="saveProjectSettings">
          <div class="flex flex-wrap items-center gap-2.5">
            <input
              v-model="projectNameInput"
              type="text"
              maxlength="80"
              :readonly="!isAdmin"
              placeholder="Workspace name"
              class="h-8 min-w-[240px] flex-1 rounded-[6px] border border-control bg-surface px-3 text-[13px] text-ink read-only:bg-subtle focus:border-ink focus:outline-none"
            />
            <Button
              v-if="isAdmin"
              type="submit"
              size="md"
              :disabled="savingSettings || !projectNameInput.trim()"
            >
              {{ savingSettings ? "Saving..." : settingsSaved ? "Saved" : "Save Name" }}
            </Button>
          </div>
          <p v-if="!isAdmin" class="text-xs text-faint">
            Only administrators can rename the workspace.
          </p>
          <p v-if="settingsError" class="text-xs text-negative-ink">{{ settingsError }}</p>
        </form>
      </Card>

      <Card id="sec-appearance" class="scroll-mt-6 overflow-hidden">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
          <div>
            <h2 class="text-[14px] font-semibold text-ink">Appearance &amp; Themes</h2>
            <p class="mt-0.5 text-xs text-muted">
              Choose your personal Studio theme in this browser, or configure the workspace default.
            </p>
          </div>
          <Button
            v-if="themeStore.userPreference.value !== null"
            variant="ghost"
            size="sm"
            @click="themeStore.setUserTheme(null)"
          >
            <RotateCcw class="h-3 w-3" />
            <span>Use workspace default</span>
          </Button>
        </div>

        <div class="space-y-4 p-5">
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <!-- System Auto Card -->
            <button
              type="button"
              @click="themeStore.setUserTheme('system')"
              :class="[
                'group flex flex-col overflow-hidden rounded-[8px] border text-left transition-colors cursor-pointer',
                themeStore.effectivePreference.value === 'system'
                  ? 'border-accent ring-2 ring-accent/20 bg-subtle'
                  : 'border-line bg-surface hover:border-control',
              ]"
            >
              <div class="relative flex h-20 w-full overflow-hidden border-b border-rule">
                <div class="flex w-1/2 bg-[#f5f5f3] p-2">
                  <div class="h-full w-3 rounded-l-[4px] bg-[#efeee9]" />
                  <div class="flex-1 rounded-r-[4px] border border-[#e6e5e1] bg-white p-1.5">
                    <div class="h-1.5 w-6 rounded-full bg-[#d9580e]" />
                    <div class="mt-1.5 h-1.5 w-9 rounded-full bg-[#141413]/20" />
                  </div>
                </div>
                <div class="flex w-1/2 bg-[#0e0f11] p-2">
                  <div class="h-full w-3 rounded-l-[4px] bg-[#1a1c21]" />
                  <div class="flex-1 rounded-r-[4px] border border-[#252830] bg-[#141518] p-1.5">
                    <div class="h-1.5 w-6 rounded-full bg-[#7c86ff]" />
                    <div class="mt-1.5 h-1.5 w-9 rounded-full bg-[#f2f3f5]/25" />
                  </div>
                </div>
              </div>
              <div class="flex items-start justify-between gap-2 px-3 py-2.5">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <Monitor class="h-3.5 w-3.5 text-muted" />
                    <span class="text-[13px] font-medium text-ink">System</span>
                  </div>
                  <p class="mt-0.5 truncate text-[11px] text-faint">Auto light/dark from OS</p>
                </div>
                <span
                  v-if="themeStore.effectivePreference.value === 'system'"
                  class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-white"
                >
                  <Check class="h-2.5 w-2.5" />
                </span>
              </div>
            </button>

            <!-- Curated Presets -->
            <button
              v-for="theme in STUDIO_THEMES"
              :key="theme.id"
              type="button"
              @click="themeStore.setUserTheme(theme.id)"
              :class="[
                'group flex flex-col overflow-hidden rounded-[8px] border text-left transition-colors cursor-pointer',
                themeStore.effectivePreference.value === theme.id
                  ? 'border-accent ring-2 ring-accent/20 bg-subtle'
                  : 'border-line bg-surface hover:border-control',
              ]"
            >
              <div
                class="flex h-20 w-full gap-1.5 border-b border-rule p-2.5"
                :style="{ backgroundColor: theme.swatches.ground }"
              >
                <div
                  class="flex w-5 flex-col items-center gap-1 rounded-[4px] py-1"
                  :style="{ borderRight: `1px solid ${theme.swatches.border}` }"
                >
                  <span
                    class="h-2 w-2 rounded-[4px]"
                    :style="{ backgroundColor: theme.swatches.accent }"
                  />
                  <span
                    class="h-1.5 w-2 rounded-[4px] opacity-30"
                    :style="{ backgroundColor: theme.swatches.ink }"
                  />
                  <span
                    class="h-1.5 w-2 rounded-[4px] opacity-20"
                    :style="{ backgroundColor: theme.swatches.ink }"
                  />
                </div>
                <div
                  class="flex-1 rounded-[6px] p-2"
                  :style="{
                    backgroundColor: theme.swatches.surface,
                    border: `1px solid ${theme.swatches.border}`,
                  }"
                >
                  <div class="flex items-center justify-between">
                    <span
                      class="h-2 w-14 rounded-full opacity-80"
                      :style="{ backgroundColor: theme.swatches.ink }"
                    />
                    <span
                      class="h-2 w-5 rounded-full"
                      :style="{ backgroundColor: theme.swatches.accent }"
                    />
                  </div>
                  <div
                    class="mt-2 h-1.5 w-20 rounded-full opacity-25"
                    :style="{ backgroundColor: theme.swatches.ink }"
                  />
                  <div
                    class="mt-1.5 h-1.5 w-12 rounded-full opacity-15"
                    :style="{ backgroundColor: theme.swatches.ink }"
                  />
                </div>
              </div>

              <div class="flex items-start justify-between gap-2 px-3 py-2.5">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span
                      class="h-2.5 w-2.5 rounded-full border border-line"
                      :style="{ backgroundColor: theme.swatches.accent }"
                    />
                    <span class="text-[13px] font-medium text-ink">{{ theme.label }}</span>
                    <Badge variant="neutral" class="text-[10px]">
                      {{ theme.mode }}
                    </Badge>
                  </div>
                  <p class="mt-0.5 truncate text-[11px] text-faint">{{ theme.description }}</p>
                </div>
                <span
                  v-if="themeStore.effectivePreference.value === theme.id"
                  class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-white"
                >
                  <Check class="h-2.5 w-2.5" />
                </span>
              </div>
            </button>
          </div>

          <div
            v-if="isAdmin"
            class="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-4"
          >
            <div>
              <p class="text-[13px] font-medium text-ink">Workspace Default Theme</p>
              <p class="text-xs text-faint">
                Saved in D1 and applied for teammates without a personal browser override.
              </p>
            </div>
            <div class="flex items-center gap-2">
              <Select
                aria-label="Workspace default theme"
                class="w-40"
                :model-value="defaultThemeInput"
                :options="THEME_PREFERENCES.map((opt) => ({ label: opt.label, value: opt.id }))"
                @update:model-value="
                  (val) => val && (defaultThemeInput = val as StudioThemePreference)
                "
              />
              <Button
                size="md"
                variant="outline"
                :disabled="savingDefaultTheme"
                @click="saveWorkspaceDefaultTheme"
              >
                {{ savingDefaultTheme ? "Saving..." : defaultThemeSaved ? "Saved" : "Save Default" }}
              </Button>
            </div>
          </div>
          <p v-if="defaultThemeError" class="text-xs text-negative-ink">{{ defaultThemeError }}</p>
        </div>
      </Card>

      <Card id="sec-runtime" class="scroll-mt-6 overflow-hidden">
        <div class="border-b border-rule px-5 py-3.5">
          <h2 class="text-[14px] font-semibold text-ink">Cloudflare Runtime &amp; Endpoints</h2>
          <p class="mt-0.5 text-xs text-muted">
            Live D1 binding metadata and machine-readable API specs.
          </p>
        </div>

        <div class="divide-y divide-rule text-[13px]">
          <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <div>
              <p class="font-medium text-ink">Flatbase Version &amp; System Schema</p>
              <p class="text-xs text-faint">
                {{
                  systemStatus && !systemStatus.upToDate
                    ? `${systemStatus.pending.length} pending database migration(s) ready to apply`
                    : "Worker runtime and D1 system tables are in sync"
                }}
              </p>
              <p v-if="systemUpdateMessage" class="mt-1 text-xs text-positive-ink">
                {{ systemUpdateMessage }}
              </p>
              <p v-if="systemUpdateError" class="mt-1 text-xs text-negative-ink">
                {{ systemUpdateError }}
              </p>
            </div>
            <div class="flex items-center gap-2">
              <span class="font-mono text-xs text-muted">v{{ systemStatus?.version ?? FLATBASE_VERSION }}</span>
              <Badge
                v-if="systemStatus"
                :variant="systemStatus.upToDate ? 'positive' : 'warning'"
                class="text-[11px]"
              >
                {{ systemStatus.upToDate ? "Up to date" : `${systemStatus.pending.length} pending` }}
              </Badge>
              <Button
                v-if="isAdmin && systemStatus && !systemStatus.upToDate"
                size="sm"
                :disabled="applyingSystemUpdate"
                @click="applySystemUpdate"
              >
                {{ applyingSystemUpdate ? "Applying..." : "Apply System Update" }}
              </Button>
            </div>
          </div>

          <div class="flex items-center justify-between px-5 py-3">
            <div>
              <p class="font-medium text-ink">Schema Version</p>
              <p class="text-xs text-faint">Automatically increments on live DDL updates</p>
            </div>
            <div class="flex items-center gap-2">
              <Badge variant="positive" class="font-mono text-[11px]">D1 connected</Badge>
              <span class="font-mono text-xs text-ink">
                v{{ schemaStore.state.snapshot?.version ?? 1 }}
              </span>
            </div>
          </div>

          <div class="flex items-center justify-between px-5 py-3">
            <div>
              <p class="font-medium text-ink">Introspected Collections</p>
              <p class="text-xs text-faint">User tables &amp; views exposed over REST</p>
            </div>
            <span class="font-mono text-xs tabular-nums text-ink">
              {{ schemaStore.userCollections.value.length }} tables
            </span>
          </div>

          <div class="flex items-center justify-between px-5 py-3">
            <div>
              <p class="font-medium text-ink">OpenAPI 3.1 Specification</p>
              <p class="text-xs text-faint">Live JSON schema for Swagger, Postman, or SDKs</p>
            </div>
            <a
              href="/api/openapi.json"
              target="_blank"
              rel="noreferrer"
              class="inline-flex items-center gap-1 font-mono text-xs font-medium text-accent hover:underline"
            >
              <span>/api/openapi.json</span>
              <ExternalLink class="h-3 w-3" />
            </a>
          </div>

          <div class="flex items-center justify-between px-5 py-3">
            <div>
              <p class="font-medium text-ink">Cloudflare Local Explorer</p>
              <p class="text-xs text-faint">Inspect raw local D1 tables, R2 objects &amp; traces</p>
            </div>
            <a
              href="/cdn-cgi/local/explorer"
              target="_blank"
              rel="noreferrer"
              class="inline-flex items-center gap-1 font-mono text-xs font-medium text-muted hover:text-ink"
            >
              <span>/cdn-cgi/local/explorer</span>
              <ExternalLink class="h-3 w-3" />
            </a>
          </div>
        </div>
      </Card>

      <!-- D1 Backups (R2) -->
      <Card v-if="isAdmin" id="sec-backups" class="scroll-mt-6 overflow-hidden">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
          <div>
            <h2 class="text-[14px] font-semibold text-ink">D1 Backups (R2)</h2>
            <p class="mt-0.5 text-xs text-muted">
              Snapshot all user collections and schema to Cloudflare R2 for disaster recovery.
            </p>
          </div>
          <Button
            size="sm"
            :disabled="creatingBackup || !backupsStorageEnabled"
            @click="handleCreateBackup"
          >
            {{ creatingBackup ? "Snapshotting..." : "Create Snapshot" }}
          </Button>
        </div>

        <div class="p-5">
          <BackupScheduleBar
            v-if="backupsStorageEnabled"
            @completed="fetchBackups"
          />
          <div
            v-if="backupError"
            class="mb-3 rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
          >
            {{ backupError }}
          </div>
          <div
            v-if="restoreSuccess"
            class="mb-3 rounded-[6px] border border-positive-border bg-positive-bg px-3 py-2 text-xs text-positive-ink"
          >
            {{ restoreSuccess }}
          </div>
          <div
            v-if="restorePreview"
            class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-line-strong bg-subtle px-3.5 py-2.5 text-xs"
          >
            <p class="text-ink">
              Restore <strong class="font-mono">{{ restorePreview.key }}</strong>
              ({{ restorePreview.collections }} collections, {{ restorePreview.totalRows }} rows,
              {{ restorePreview.schemaChanges }} additive schema changes)?
            </p>
            <div class="flex items-center gap-2">
              <Button size="sm" variant="outline" @click="restorePreview = null">Cancel</Button>
              <Button
                size="sm"
                :disabled="Boolean(restoringBackupKey)"
                @click="confirmRestoreBackup"
              >
                {{ restoringBackupKey ? "Restoring..." : "Confirm Restore" }}
              </Button>
            </div>
          </div>
          <div v-if="!backupsStorageEnabled" class="text-xs text-muted">
            R2 storage binding (<code>STORAGE</code>) is not configured on this Worker.
          </div>
          <div v-else-if="loadingBackups" class="text-xs text-muted">Loading snapshots...</div>
          <div v-else-if="backups.length === 0" class="text-xs text-muted">
            No snapshots created yet. Click "Create Snapshot" to save a portable JSON backup to R2.
          </div>
          <div v-else class="divide-y divide-rule rounded-[6px] border border-line">
            <div
              v-for="b in backups"
              :key="b.key"
              class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
            >
              <div class="min-w-0">
                <p class="truncate font-mono font-medium text-ink">{{ b.key }}</p>
                <p class="text-[11px] text-faint">
                  {{ b.collections }} collections · {{ b.rows }} rows · {{ formatBytes(b.size) }}
                </p>
              </div>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="rounded-[5px] border border-line px-2 py-1 text-[11px] font-medium text-ink hover:bg-raised"
                  @click="previewRestoreBackup(b.key)"
                >
                  Restore
                </button>
                <a
                  :href="`/api/backups/${encodeURIComponent(b.key)}/download`"
                  class="rounded-[5px] border border-line px-2 py-1 text-[11px] font-medium text-ink hover:bg-raised"
                >
                  Download
                </a>
                <button
                  type="button"
                  class="rounded-[5px] px-2 py-1 text-[11px] text-negative-ink hover:bg-negative-bg"
                  @click="handleDeleteBackup(b.key)"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      </Card>

      <!-- Active Sessions -->
      <Card id="sec-sessions" class="scroll-mt-6 overflow-hidden">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
          <div>
            <h2 class="text-[14px] font-semibold text-ink">Active Sessions</h2>
            <p class="mt-0.5 text-xs text-muted">
              Inspect and revoke active refresh sessions{{ isAdmin ? " across the workspace" : "" }}.
            </p>
          </div>
          <Button size="sm" variant="outline" :disabled="loadingSessions" @click="fetchSessions">
            Refresh
          </Button>
        </div>

        <div class="p-5">
          <div
            v-if="sessionError"
            class="mb-3 rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
          >
            {{ sessionError }}
          </div>
          <div v-if="loadingSessions" class="text-xs text-muted">Loading active sessions...</div>
          <div v-else-if="sessions.length === 0" class="text-xs text-muted">
            No active refresh sessions found.
          </div>
          <div v-else class="divide-y divide-rule rounded-[6px] border border-line">
            <div
              v-for="s in sessions"
              :key="s.id"
              class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
            >
              <div class="min-w-0">
                <p class="truncate font-medium text-ink">
                  {{ s.user_email || s.user_id }}
                  <span v-if="s.ip" class="ml-1.5 font-mono text-[11px] text-faint">{{ s.ip }}</span>
                </p>
                <p class="truncate text-[11px] text-faint">
                  {{ s.user_agent || "Unknown client" }} · expires {{ formatKeyDate(s.expires_at) }}
                </p>
              </div>
              <button
                type="button"
                class="rounded-[5px] px-2 py-1 text-[11px] text-negative-ink hover:bg-negative-bg"
                @click="handleRevokeSession(s.id)"
              >
                Revoke
              </button>
            </div>
          </div>
        </div>
      </Card>
      </div>
    </div>

    <!-- API Tokens Section with Sticky Scrollspy Rail -->
    <div v-else class="grid gap-8 lg:grid-cols-[190px_minmax(0,1fr)] lg:items-start">
      <nav aria-label="API token sections" class="hidden space-y-0.5 lg:sticky lg:top-6 lg:block">
        <button
          v-for="item in scrollspyItems"
          :key="item.id"
          type="button"
          :class="[
            'flex w-full cursor-pointer items-center rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
            activeAnchor === item.id
              ? 'bg-subtle font-medium text-ink shadow-[inset_2px_0_0_var(--accent)]'
              : 'text-muted hover:bg-subtle hover:text-ink',
          ]"
          @click="scrollToSection(item.id)"
        >
          {{ item.label }}
        </button>
      </nav>

      <div class="max-w-3xl space-y-5">
      <!-- Scoped API Keys -->
      <Card id="sec-keys" class="scroll-mt-6 overflow-hidden">
        <div class="border-b border-rule px-5 py-3.5">
          <h2 class="text-[14px] font-semibold text-ink">Scoped API Keys</h2>
          <p class="mt-0.5 text-xs text-muted">
            Create multiple named keys with read-only, read/write, or full scopes and optional expiry dates.
          </p>
        </div>

        <div class="space-y-4 p-5">
          <form class="space-y-3" @submit.prevent="handleCreateApiKey">
            <div class="flex flex-wrap items-center gap-2">
              <Input
                v-model="keyNameInput"
                placeholder="Key name (e.g. Marketing Site Key)"
                class="min-w-[180px] flex-1"
              />
              <Select
                aria-label="Key type"
                class="w-36"
                :model-value="keyTypeInput"
                :options="[
                  { label: 'Secret (flt_k_)', value: 'secret' },
                  { label: 'Publishable (flt_pk_)', value: 'publishable' },
                ]"
                @update:model-value="(val) => val && (keyTypeInput = val as ApiKeyType)"
              />
              <Select
                aria-label="Key scope"
                class="w-36"
                :model-value="keyScopeInput"
                :options="
                  keyTypeInput === 'publishable'
                    ? [
                        { label: 'Read-only', value: 'read' },
                        { label: 'Custom scopes', value: 'custom' },
                      ]
                    : [
                        { label: 'Read-only', value: 'read' },
                        { label: 'Read & Write', value: 'write' },
                        { label: 'Full access', value: '*' },
                        { label: 'Custom scopes', value: 'custom' },
                      ]
                "
                @update:model-value="
                  (val) => val && (keyScopeInput = val as '*' | 'read' | 'write' | 'custom')
                "
              />
              <Select
                aria-label="Key expiry"
                class="w-28"
                :model-value="keyExpiryInput"
                :options="[
                  { label: '30 days', value: '30' },
                  { label: '90 days', value: '90' },
                  { label: '1 year', value: '365' },
                  { label: 'No expiry', value: 'never' },
                ]"
                @update:model-value="(val) => val && (keyExpiryInput = val)"
              />
              <Button type="submit" size="md" :disabled="creatingKey || !keyNameInput.trim()">
                <Plus class="h-3.5 w-3.5" />
                <span>{{ creatingKey ? "Creating..." : "Create Key" }}</span>
              </Button>
            </div>

            <!-- Granular scopes input & quick helpers -->
            <div v-if="keyScopeInput === 'custom'" class="space-y-1.5 rounded-[6px] border border-rule bg-subtle p-3">
              <Input
                v-model="customScopesInput"
                placeholder="Comma-separated scopes: pages:read, submissions:create, files:upload_private"
                class="font-mono text-xs"
              />
              <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span class="text-faint">Quick add:</span>
                <button
                  type="button"
                  class="cursor-pointer rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-muted hover:text-ink"
                  @click="appendCustomScope('files:upload_private')"
                >
                  + files:upload_private
                </button>
                <button
                  v-for="col in schemaStore.userCollections.value.slice(0, 4)"
                  :key="col.collection"
                  type="button"
                  class="cursor-pointer rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-muted hover:text-ink"
                  @click="appendCustomScope(`${col.collection}:read`)"
                >
                  + {{ col.collection }}:read
                </button>
              </div>
            </div>

            <!-- Publishable key tenant & origin binding -->
            <div
              v-if="keyTypeInput === 'publishable' || (isAdmin && tenants.length > 0)"
              class="flex flex-wrap items-center gap-2"
            >
              <Select
                v-if="isAdmin && tenants.length > 0"
                aria-label="Bind to tenant"
                class="w-48"
                :model-value="keyTenantInput"
                :options="[
                  { label: 'No tenant binding', value: '__none__' },
                  ...tenants.map((t) => ({ label: `Tenant: ${t.name}`, value: t.id })),
                ]"
                @update:model-value="(val) => val && (keyTenantInput = val)"
              />
              <Input
                v-if="keyTypeInput === 'publishable'"
                v-model="keyAllowedOriginsInput"
                placeholder="Allowed origins (optional, e.g. https://site.example.com)"
                class="min-w-[240px] flex-1 font-mono text-xs"
              />
            </div>
          </form>

          <Alert v-if="keyError" variant="negative">{{ keyError }}</Alert>

          <div
            v-if="createdKeySecret"
            class="space-y-1.5 rounded-[8px] border border-accent-border bg-accent-soft p-3.5"
          >
            <p class="text-xs font-medium text-accent-ink">
              Copy your new API key now — it is hashed with SHA-256 and will not be shown again.
            </p>
            <div class="flex overflow-hidden rounded-[6px] border border-control bg-surface">
              <input
                type="text"
                readonly
                :value="createdKeySecret"
                class="h-8 min-w-0 flex-1 px-2.5 font-mono text-xs text-ink focus:outline-none"
              />
              <button
                type="button"
                class="flex h-8 cursor-pointer items-center gap-1.5 border-l border-control bg-subtle px-3 text-xs font-medium text-ink hover:bg-raised"
                @click="copyKeySecret"
              >
                <Check v-if="copiedKeySecret" class="h-3.5 w-3.5 text-positive" />
                <Copy v-else class="h-3.5 w-3.5" />
                <span>{{ copiedKeySecret ? "Copied" : "Copy" }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="border-t border-rule bg-surface">
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                  <th class="px-3 font-medium">Name</th>
                  <th class="px-3 font-medium">Prefix</th>
                  <th class="px-3 font-medium">Scope</th>
                  <th class="px-3 font-medium">Expires</th>
                  <th class="px-3 font-medium">Status</th>
                  <th class="w-20 pr-2" aria-label="Row actions" />
                </tr>
              </thead>
              <tbody class="divide-y divide-rule">
                <tr v-if="!loadingKeys && apiKeys.length === 0">
                  <td colspan="6" class="px-4 py-8 text-center text-xs text-faint">
                    No scoped API keys created yet.
                  </td>
                </tr>
                <tr
                  v-for="key in apiKeys"
                  :key="key.id"
                  class="group h-10 transition-colors hover:bg-subtle"
                >
                  <td class="px-3 font-medium text-ink">
                    <div class="flex items-center gap-1.5">
                      <span>{{ key.name }}</span>
                      <Badge
                        v-if="key.key_type === 'publishable'"
                        variant="accent"
                        class="text-[10px]"
                      >
                        publishable
                      </Badge>
                      <Badge
                        v-if="key.tenant_id"
                        variant="neutral"
                        class="text-[10px]"
                      >
                        {{ tenantNameMap.get(key.tenant_id) ?? key.tenant_id.slice(0, 8) }}
                      </Badge>
                    </div>
                  </td>
                  <td class="px-3 font-mono text-xs text-muted">{{ key.key_prefix }}…</td>
                  <td class="px-3">
                    <Badge variant="outline" class="font-mono text-[10px]">
                      {{ key.scopes.includes('*') ? 'full' : key.scopes.join(', ') }}
                    </Badge>
                  </td>
                  <td class="px-3 font-mono text-xs tabular-nums text-faint">
                    {{ formatKeyDate(key.expires_at) }}
                  </td>
                  <td class="px-3">
                    <Badge
                      dot
                      :variant="
                        key.status === 'active'
                          ? 'positive'
                          : key.status === 'expired'
                            ? 'warning'
                            : 'negative'
                      "
                      class="capitalize"
                    >
                      {{ key.status }}
                    </Badge>
                  </td>
                  <td class="pr-2 text-right">
                    <button
                      v-if="key.status === 'active'"
                      type="button"
                      title="Revoke key"
                      aria-label="Revoke key"
                      class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-xs text-faint opacity-0 transition-opacity hover:bg-negative-bg hover:text-negative group-hover:opacity-100"
                      @click="handleRevokeApiKey(key.id)"
                    >
                      <Trash2 class="h-3 w-3" />
                      <span>Revoke</span>
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <!-- Encrypted Flow & Integration Secrets (Admin only) -->
      <Card v-if="isAdmin" id="sec-secrets" class="scroll-mt-6 overflow-hidden">
        <div class="border-b border-rule px-5 py-3.5">
          <div class="flex items-center gap-2">
            <Lock class="h-4 w-4 text-accent" />
            <h2 class="text-[14px] font-semibold text-ink">Encrypted Secrets</h2>
          </div>
          <p class="mt-0.5 text-xs text-muted">
            AES-256-GCM write-only secrets for Flow HTTP requests. Reference as
            <code class="font-mono text-ink">&#123;&#123;$secret.NAME&#125;&#125;</code>.
          </p>
        </div>

        <div class="space-y-4 p-5">
          <form class="flex flex-wrap items-center gap-2" @submit.prevent="handleSaveSecret">
            <Input
              v-model="secretNameInput"
              placeholder="SECRET_NAME (e.g. RESEND_API_KEY)"
              class="min-w-[180px] flex-1 font-mono text-xs"
            />
            <Input
              v-model="secretValueInput"
              type="password"
              placeholder="Secret value (never shown again)"
              class="min-w-[200px] flex-1 text-xs"
            />
            <Select
              v-if="tenants.length > 0"
              aria-label="Secret tenant scope"
              class="w-40"
              :model-value="secretTenantInput"
              :options="[
                { label: 'Global', value: '__global__' },
                ...tenants.map((t) => ({ label: t.name, value: t.id })),
              ]"
              @update:model-value="(val) => val && (secretTenantInput = val)"
            />
            <Button
              type="submit"
              size="md"
              :disabled="savingSecret || !secretNameInput.trim() || !secretValueInput"
            >
              <Plus class="h-3.5 w-3.5" />
              <span>{{ savingSecret ? "Saving..." : "Save Secret" }}</span>
            </Button>
          </form>

          <Alert v-if="secretError" variant="negative">{{ secretError }}</Alert>
        </div>

        <div class="border-t border-rule bg-surface">
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                  <th class="px-3 font-medium">Name</th>
                  <th class="px-3 font-medium">Scope</th>
                  <th class="px-3 font-medium">Updated</th>
                  <th class="w-36 pr-2" aria-label="Secret actions" />
                </tr>
              </thead>
              <tbody class="divide-y divide-rule">
                <tr v-if="!loadingSecrets && envSecrets.length === 0">
                  <td colspan="4" class="px-4 py-6 text-center text-xs text-faint">
                    No encrypted secrets configured yet.
                  </td>
                </tr>
                <tr
                  v-for="sec in envSecrets"
                  :key="sec.id"
                  class="group h-10 transition-colors hover:bg-subtle"
                >
                  <td class="px-3 font-mono text-xs font-medium text-ink">{{ sec.name }}</td>
                  <td class="px-3">
                    <Badge variant="neutral" class="text-[10px]">
                      {{ sec.tenant_id ? (tenantNameMap.get(sec.tenant_id) ?? sec.tenant_id.slice(0, 8)) : "Global" }}
                    </Badge>
                  </td>
                  <td class="px-3 font-mono text-xs tabular-nums text-faint">
                    {{ formatKeyDate(sec.updated_at) }}
                  </td>
                  <td class="pr-2 text-right">
                    <div class="inline-flex items-center gap-1">
                      <button
                        type="button"
                        class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-xs text-muted hover:bg-raised hover:text-ink"
                        @click="copySecretPlaceholder(sec.name)"
                      >
                        <Check v-if="copiedSecretRef === sec.name" class="h-3 w-3 text-positive" />
                        <Copy v-else class="h-3 w-3" />
                        <span>{{ copiedSecretRef === sec.name ? "Copied" : "Ref" }}</span>
                      </button>
                      <button
                        type="button"
                        title="Delete secret"
                        class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-xs text-faint opacity-0 transition-opacity hover:bg-negative-bg hover:text-negative group-hover:opacity-100"
                        @click="handleDeleteSecret(sec.id)"
                      >
                        <Trash2 class="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <Card id="sec-static-token" class="scroll-mt-6 overflow-hidden">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
          <div>
            <h2 class="text-[14px] font-semibold text-ink">Personal Static Token</h2>
            <p class="mt-0.5 text-xs text-muted">
              Authenticates requests under your current role ({{ auth.state.user?.role_name }}).
              Generating a new token rotates your previous key.
            </p>
          </div>
          <Button size="md" :disabled="generatingToken" @click="handleGenerateToken">
            <KeyRound class="h-3.5 w-3.5" />
            <span>
              {{ generatingToken ? "Generating..." : generatedToken ? "Rotate Token" : "Generate Token" }}
            </span>
          </Button>
        </div>

        <div class="space-y-4 p-5">
          <div
            v-if="tokenError"
            class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
          >
            {{ tokenError }}
          </div>

          <div
            v-if="generatedToken"
            class="space-y-1.5 rounded-[8px] border border-accent-border bg-accent-soft p-3.5"
          >
            <p class="text-xs font-medium text-accent-ink">
              Copy your token now — it is hashed with SHA-256 and cannot be viewed again.
            </p>
            <div class="flex overflow-hidden rounded-[6px] border border-control bg-surface">
              <input
                type="text"
                readonly
                :value="generatedToken"
                class="h-8 min-w-0 flex-1 px-2.5 font-mono text-xs text-ink focus:outline-none"
              />
              <button
                type="button"
                class="flex h-8 items-center gap-1.5 border-l border-control bg-subtle px-3 text-xs font-medium text-ink hover:bg-raised cursor-pointer"
                @click="copyText(generatedToken, 'token')"
              >
                <Check v-if="copiedToken" class="h-3.5 w-3.5 text-positive" />
                <Copy v-else class="h-3.5 w-3.5" />
                <span>{{ copiedToken ? "Copied" : "Copy" }}</span>
              </button>
            </div>
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-xs font-medium text-ink">cURL Quickstart</span>
              <button
                type="button"
                class="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink cursor-pointer"
                @click="copyText(curlSnippet, 'curl')"
              >
                <Check v-if="copiedCurl" class="h-3 w-3 text-positive" />
                <Copy v-else class="h-3 w-3" />
                <span>{{ copiedCurl ? "Copied" : "Copy cURL" }}</span>
              </button>
            </div>
            <pre
              class="overflow-x-auto rounded-[6px] border border-rule bg-subtle p-3 font-mono text-xs leading-relaxed text-ink"
            >{{ curlSnippet }}</pre>
          </div>

          <div class="space-y-2">
            <span class="text-xs font-medium text-ink">JavaScript fetch</span>
            <pre
              class="overflow-x-auto rounded-[6px] border border-rule bg-subtle p-3 font-mono text-xs leading-relaxed text-ink"
            >{{ fetchSnippet }}</pre>
          </div>
        </div>
      </Card>

      <!-- Native MCP Server Card (Phase 9) -->
      <Card id="sec-mcp" class="scroll-mt-6 overflow-hidden">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
          <div>
            <div class="flex items-center gap-2">
              <h2 class="text-[14px] font-semibold text-ink">Model Context Protocol (MCP)</h2>
              <Badge dot variant="positive">Streamable HTTP</Badge>
            </div>
            <p class="mt-0.5 text-xs text-muted">
              Connect Claude Desktop, Cursor, or Antigravity directly to your Flatbase collections using any scoped API key.
            </p>
          </div>
          <span class="font-mono text-xs text-muted">{{ mcpEndpoint }}</span>
        </div>

        <div class="space-y-3 p-5">
          <div class="flex flex-wrap gap-1.5">
            <Badge
              v-for="tool in [
                'list_collections',
                'describe_collection',
                'query_items',
                'get_item',
                'create_item',
                'update_item',
                'delete_item',
                'list_files',
              ]"
              :key="tool"
              variant="outline"
              class="font-mono text-[10px]"
            >
              {{ tool }}
            </Badge>
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-xs font-medium text-ink">MCP Client Configuration (JSON)</span>
              <button
                type="button"
                class="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink cursor-pointer"
                @click="copyMcpConfig"
              >
                <Check v-if="copiedMcpConfig" class="h-3 w-3 text-positive" />
                <Copy v-else class="h-3 w-3" />
                <span>{{ copiedMcpConfig ? "Copied" : "Copy Config" }}</span>
              </button>
            </div>
            <pre
              class="overflow-x-auto rounded-[6px] border border-rule bg-subtle p-3 font-mono text-xs leading-relaxed text-ink"
            >{{ mcpConfigSnippet }}</pre>
            <p class="text-[11px] text-faint">
              Read-only API keys automatically hide and block write tools (<code>create_item</code>, <code>update_item</code>, <code>delete_item</code>).
            </p>
          </div>
        </div>
      </Card>
      </div>
    </div>
  </div>
</template>
