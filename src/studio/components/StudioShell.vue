<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import {
  ArrowRightLeft,
  Braces,
  Database,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  KeyRound,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Table2,
  Tag,
  Terminal,
  Users,
  Webhook,
  Workflow,
  X,
} from "lucide-vue-next";
import { useAuthStore } from "@/stores/auth";
import { useFolderStore } from "@/stores/folders";
import { useSchemaStore } from "@/stores/schema";
import { STUDIO_THEMES, useThemeStore } from "@/stores/theme";
import { humanizeName } from "@/lib/utils";
import YunusMark from "@/components/YunusMark.vue";
import CommandPalette from "@/components/CommandPalette.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const schemaStore = useSchemaStore();
const folderStore = useFolderStore();
const themeStore = useThemeStore();

const mobileOpen = ref(false);
const sidebarCollapsed = ref(false);
const commandOpen = ref(false);
const navFilter = ref("");
const userMenuOpen = ref(false);
const userMenuRef = ref<HTMLElement | null>(null);

const newFolderInline = ref(false);
const newFolderName = ref("");
const creatingFolder = ref(false);

onMounted(() => {
  if (!schemaStore.state.snapshot && !schemaStore.state.loading) {
    schemaStore.fetchSchema().catch(() => {});
  }
});

const isAdmin = computed(() => Boolean(auth.state.user?.admin_access));

type TopMode = "content" | "schema" | "access" | "automate" | "settings";

const activeMode = computed<TopMode>(() => {
  if (route.name === "schema" || route.name === "sql" || route.name === "sandbox") {
    return "schema";
  }
  if (route.name === "access" || route.name === "settings-tokens") {
    return "access";
  }
  if (route.name === "flows" || route.name === "webhooks" || route.name === "activity") {
    return "automate";
  }
  if (route.name === "settings" || route.name === "settings-migrate") {
    return "settings";
  }
  return "content";
});

const topModes = computed(() => {
  const base: Array<{ key: TopMode; label: string; to: string }> = [
    { key: "content", label: "Content", to: "/" },
    { key: "schema", label: "Schema", to: "/schema" },
  ];
  if (isAdmin.value) {
    base.push(
      { key: "access", label: "Access", to: "/access" },
      { key: "automate", label: "Automate", to: "/flows" }
    );
  }
  return base;
});

watch(
  () => route.name,
  (name) => {
    if (name === "files" && !folderStore.state.loaded) {
      folderStore.fetchFolders().catch(() => {});
    }
    mobileOpen.value = false;
  },
  { immediate: true }
);

const filteredCollections = computed(() => {
  const q = navFilter.value.trim().toLowerCase();
  if (!q) return schemaStore.userCollections.value;
  return schemaStore.userCollections.value.filter(
    (c) =>
      c.collection.toLowerCase().includes(q) || humanizeName(c.collection).toLowerCase().includes(q)
  );
});

const schemaTables = computed(() => {
  const includeSystem = route.query.system === "1";
  const base = includeSystem
    ? [...schemaStore.userCollections.value, ...schemaStore.state.systemCollections]
    : schemaStore.userCollections.value;
  const q = navFilter.value.trim().toLowerCase();
  if (!q) return base;
  return base.filter((c) => c.collection.toLowerCase().includes(q));
});

const activeSchemaTable = computed(() => {
  const q = typeof route.query.table === "string" ? route.query.table : "";
  return q || schemaStore.userCollections.value[0]?.collection || "";
});

const activeFilesFolder = computed(() =>
  typeof route.query.folder === "string" ? route.query.folder : "all"
);

const userInitials = computed(() => {
  const first = auth.state.user?.first_name?.[0] ?? "";
  const last = auth.state.user?.last_name?.[0] ?? "";
  if (first || last) return (first + last).toUpperCase();
  return (auth.state.user?.email?.[0] ?? "A").toUpperCase();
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

function selectFilesFolder(folderKey: string) {
  mobileOpen.value = false;
  router.push({ name: "files", query: folderKey === "all" ? {} : { folder: folderKey } });
}

async function handleCreateFolderSidebar() {
  const name = newFolderName.value.trim();
  if (!name || creatingFolder.value) return;
  creatingFolder.value = true;
  try {
    const created = await folderStore.createFolder(name);
    newFolderName.value = "";
    newFolderInline.value = false;
    selectFilesFolder(created.id);
  } finally {
    creatingFolder.value = false;
  }
}

async function handleDeleteFolderSidebar(id: string) {
  await folderStore.deleteFolder(id);
  if (activeFilesFolder.value === id) {
    selectFilesFolder("all");
  }
}

function selectSchemaTable(name: string) {
  mobileOpen.value = false;
  router.push({
    name: "schema",
    query: {
      ...route.query,
      table: name,
    },
  });
}

function toggleSystemTables() {
  const next = route.query.system === "1" ? undefined : "1";
  router.push({
    name: "schema",
    query: {
      ...route.query,
      system: next,
    },
  });
}

async function handleLogout() {
  userMenuOpen.value = false;
  await auth.logout();
  schemaStore.reset();
  await router.push({ name: "login" });
}

async function handleRefresh() {
  await schemaStore.fetchSchema(true);
}

function onDocumentClick(event: MouseEvent) {
  if (userMenuOpen.value && userMenuRef.value && !userMenuRef.value.contains(event.target as Node)) {
    userMenuOpen.value = false;
  }
}

onMounted(() => document.addEventListener("click", onDocumentClick));
onUnmounted(() => document.removeEventListener("click", onDocumentClick));
</script>

<template>
  <div class="flex h-screen w-full flex-col overflow-hidden bg-ground text-ink">
    <!-- Calm Top-Mode Focus Bar (52px) -->
    <header
      class="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line bg-surface px-3 sm:px-4"
    >
      <!-- Left: Brand + 4 Top-Level Modes -->
      <div class="flex min-w-0 items-center gap-3 sm:gap-5">
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[6px] text-muted hover:bg-raised hover:text-ink lg:hidden"
          aria-label="Toggle navigation"
          @click="mobileOpen = !mobileOpen"
        >
          <Menu class="h-4 w-4" />
        </button>

        <RouterLink
          to="/"
          class="flex shrink-0 items-center gap-2 rounded-[6px] py-1 transition-opacity hover:opacity-90"
        >
          <YunusMark :size="24" />
          <span class="text-[14px] font-semibold tracking-tight text-ink">
            {{ auth.state.projectName }}
          </span>
        </RouterLink>

        <div class="hidden h-4 w-px bg-line sm:block" />

        <nav class="hidden items-center gap-1 sm:flex" aria-label="Workspace modes">
          <RouterLink
            v-for="mode in topModes"
            :key="mode.key"
            :to="mode.to"
            :class="[
              'rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
              activeMode === mode.key
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            {{ mode.label }}
          </RouterLink>
        </nav>
      </div>

      <!-- Right: Cmd+K Jump, Refresh, Settings, User Menu -->
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="flex h-8 items-center gap-2 rounded-[6px] border border-line bg-ground px-2.5 text-[12px] text-muted transition-colors hover:border-line-strong hover:text-ink"
          @click="commandOpen = true"
        >
          <Search class="h-3.5 w-3.5 text-faint" />
          <span class="hidden md:inline">Jump to...</span>
          <kbd
            class="hidden rounded-[4px] border border-rule bg-surface px-1 py-px font-mono text-[10px] text-faint sm:inline"
          >
            ⌘K
          </kbd>
        </button>

        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-raised hover:text-ink"
          title="Refresh schema"
          @click="handleRefresh"
        >
          <RefreshCw :class="['h-3.5 w-3.5', schemaStore.state.loading && 'animate-spin']" />
        </button>

        <RouterLink
          v-if="isAdmin"
          to="/settings"
          title="Settings"
          aria-label="Settings"
          :class="[
            'flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
            activeMode === 'settings'
              ? 'bg-active text-ink'
              : 'text-muted hover:bg-raised hover:text-ink',
          ]"
        >
          <Settings class="h-4 w-4" />
        </RouterLink>

        <!-- User & Theme Popover -->
        <div ref="userMenuRef" class="relative">
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-subtle text-[11px] font-semibold text-ink transition-colors hover:border-line-strong"
            :title="auth.state.user?.email"
            @click="userMenuOpen = !userMenuOpen"
          >
            {{ userInitials }}
          </button>

          <div
            v-if="userMenuOpen"
            class="absolute right-0 top-10 z-50 w-60 overflow-hidden rounded-[8px] border border-line bg-surface shadow-lg"
          >
            <div class="border-b border-rule px-3 py-2.5">
              <p class="truncate text-[13px] font-medium text-ink">
                {{ auth.state.user?.first_name || "Admin" }}
                {{ auth.state.user?.last_name || "" }}
              </p>
              <p class="truncate text-[11px] text-faint">{{ auth.state.user?.email }}</p>
            </div>

            <div class="border-b border-rule px-3 py-2.5">
              <p class="mb-2 text-[11px] font-medium text-muted">Theme</p>
              <div class="grid grid-cols-5 gap-1.5">
                <button
                  v-for="t in STUDIO_THEMES"
                  :key="t.id"
                  type="button"
                  :title="t.label"
                  :class="[
                    'flex h-7 items-center justify-center rounded-[5px] border transition-all',
                    themeStore.resolvedTheme.value === t.id
                      ? 'border-accent ring-1 ring-accent'
                      : 'border-line hover:border-line-strong',
                  ]"
                  :style="{ backgroundColor: t.swatches.ground }"
                  @click="themeStore.setUserTheme(t.id)"
                >
                  <span
                    class="h-2.5 w-2.5 rounded-full"
                    :style="{ backgroundColor: t.swatches.accent }"
                  />
                </button>
              </div>
              <button
                type="button"
                class="mt-2 flex w-full items-center gap-1.5 rounded-[4px] px-1.5 py-1 text-[11px] text-muted hover:bg-raised hover:text-ink"
                @click="themeStore.setUserTheme(null)"
              >
                <Monitor class="h-3 w-3" />
                <span>Use workspace default</span>
              </button>
            </div>

            <div class="p-1.5">
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-[12px] text-negative-ink hover:bg-negative-bg"
                @click="handleLogout"
              >
                <LogOut class="h-3.5 w-3.5" />
                <span>Sign out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>

    <!-- Body: Mode-Scoped Left Panel + Main Canvas -->
    <div class="relative flex min-h-0 flex-1 overflow-hidden">
      <!-- Mobile Backdrop -->
      <div
        v-if="mobileOpen"
        class="fixed inset-0 z-30 bg-overlay lg:hidden"
        @click="mobileOpen = false"
      />

      <!-- Single Narrow Mode-Scoped Left Panel -->
      <aside
        :class="[
          'fixed inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-surface transition-all duration-150 lg:static lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
          sidebarCollapsed ? 'lg:w-0 lg:overflow-hidden lg:border-r-0' : 'w-[228px]',
        ]"
      >
        <!-- Mobile Drawer Header (mode switcher only shown below sm where top bar hides it) -->
        <div class="flex items-center justify-between border-b border-rule px-3 py-2.5 lg:hidden">
          <div class="flex flex-wrap gap-1 sm:hidden">
            <RouterLink
              v-for="mode in topModes"
              :key="mode.key"
              :to="mode.to"
              :class="[
                'rounded-[5px] px-2 py-1 text-[12px] font-medium',
                activeMode === mode.key ? 'bg-active text-ink' : 'text-muted',
              ]"
            >
              {{ mode.label }}
            </RouterLink>
          </div>
          <span class="hidden text-[12px] font-medium capitalize text-muted sm:inline">
            {{ activeMode }}
          </span>
          <button
            type="button"
            class="rounded-[4px] p-1 text-muted hover:text-ink"
            aria-label="Close navigation"
            @click="mobileOpen = false"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <div class="flex-1 overflow-y-auto px-2.5 py-3">
          <!-- MODE 1: CONTENT -->
          <template v-if="activeMode === 'content'">
            <div class="space-y-0.5">
              <RouterLink
                to="/"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'dashboard'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <LayoutDashboard class="h-3.5 w-3.5 shrink-0" />
                <span>Overview</span>
              </RouterLink>

              <RouterLink
                to="/files"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'files'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <FolderOpen class="h-3.5 w-3.5 shrink-0" />
                <span>Files</span>
              </RouterLink>
            </div>

            <!-- Media Folders Sub-list when on Files -->
            <div v-if="route.name === 'files'" class="mt-4 space-y-1">
              <div class="flex items-center justify-between px-2.5">
                <span class="text-[11px] font-medium text-faint">Folders</span>
                <button
                  v-if="isAdmin"
                  type="button"
                  class="rounded-[4px] p-0.5 text-faint hover:bg-raised hover:text-ink"
                  title="New folder"
                  @click="newFolderInline = !newFolderInline"
                >
                  <FolderPlus class="h-3.5 w-3.5" />
                </button>
              </div>

              <form
                v-if="newFolderInline"
                class="flex items-center gap-1 px-1.5 py-1"
                @submit.prevent="handleCreateFolderSidebar"
              >
                <input
                  v-model="newFolderName"
                  type="text"
                  placeholder="Folder name"
                  class="h-7 min-w-0 flex-1 rounded-[5px] border border-line bg-ground px-2 text-[12px] text-ink focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  class="h-7 rounded-[5px] bg-primary px-2 text-[11px] font-medium text-primary-ink"
                  :disabled="creatingFolder"
                >
                  Add
                </button>
              </form>

              <button
                type="button"
                :class="[
                  'flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                  activeFilesFolder === 'all'
                    ? 'bg-active font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
                @click="selectFilesFolder('all')"
              >
                <Folder class="h-3.5 w-3.5 shrink-0" />
                <span>All files</span>
              </button>

              <div
                v-for="folder in folderStore.state.folders"
                :key="folder.id"
                class="group flex items-center justify-between rounded-[6px] px-2.5 py-1.5 text-[12.5px] transition-colors"
                :class="
                  activeFilesFolder === folder.id
                    ? 'bg-active font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink'
                "
              >
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-2 truncate text-left"
                  @click="selectFilesFolder(folder.id)"
                >
                  <Folder class="h-3.5 w-3.5 shrink-0" />
                  <span class="truncate">{{ folder.name }}</span>
                </button>
                <button
                  v-if="isAdmin"
                  type="button"
                  class="hidden rounded p-0.5 text-faint hover:text-negative-ink group-hover:inline-flex"
                  title="Delete folder"
                  @click="handleDeleteFolderSidebar(folder.id)"
                >
                  <X class="h-3 w-3" />
                </button>
              </div>
            </div>

            <!-- Collections List -->
            <div class="mt-5">
              <div class="mb-1.5 flex items-center justify-between px-2.5">
                <span class="text-[11px] font-medium text-faint">Collections</span>
                <RouterLink
                  v-if="isAdmin"
                  to="/schema?create=1"
                  class="rounded-[4px] p-0.5 text-faint transition-colors hover:bg-raised hover:text-ink"
                  title="New collection"
                >
                  <Plus class="h-3.5 w-3.5" />
                </RouterLink>
              </div>

              <div v-if="schemaStore.userCollections.value.length > 6" class="mb-2 px-1">
                <input
                  v-model="navFilter"
                  type="text"
                  placeholder="Filter collections..."
                  class="h-7 w-full rounded-[5px] border border-line bg-ground px-2 text-[12px] text-ink placeholder:text-faint focus:border-accent focus:outline-none"
                />
              </div>

              <div v-if="filteredCollections.length === 0" class="px-2.5 py-2 text-[12px] text-faint">
                No collections yet.
              </div>

              <div v-else class="space-y-0.5">
                <RouterLink
                  v-for="col in filteredCollections"
                  :key="col.collection"
                  :to="`/content/${col.collection}`"
                  :class="[
                    'flex items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] transition-colors',
                    route.name === 'collection' && route.params.collection === col.collection
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <span class="flex min-w-0 items-center gap-2 truncate">
                    <component :is="iconForCollection(col.icon)" class="h-3.5 w-3.5 shrink-0" />
                    <span class="truncate">{{ humanizeName(col.collection) }}</span>
                  </span>
                  <span class="shrink-0 font-mono text-[11px] tabular-nums text-faint">
                    {{ col.rowCount ?? 0 }}
                  </span>
                </RouterLink>
              </div>
            </div>
          </template>

          <!-- MODE 2: SCHEMA & API -->
          <template v-else-if="activeMode === 'schema'">
            <div class="space-y-0.5">
              <RouterLink
                to="/schema"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'schema'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <Database class="h-3.5 w-3.5 shrink-0" />
                <span>Schema Studio</span>
              </RouterLink>

              <RouterLink
                to="/sandbox"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'sandbox'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <Braces class="h-3.5 w-3.5 shrink-0" />
                <span>API Sandbox</span>
              </RouterLink>

              <RouterLink
                v-if="isAdmin"
                to="/sql"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'sql'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <Terminal class="h-3.5 w-3.5 shrink-0" />
                <span>SQL Console</span>
              </RouterLink>
            </div>

            <!-- Contextual Table List when in Schema Studio -->
            <div v-if="route.name === 'schema'" class="mt-5">
              <div class="mb-1.5 flex items-center justify-between px-2.5">
                <span class="text-[11px] font-medium text-faint">Tables</span>
                <button
                  type="button"
                  class="text-[11px] text-faint hover:text-ink"
                  @click="toggleSystemTables"
                >
                  {{ route.query.system === "1" ? "Hide _cms" : "Show _cms" }}
                </button>
              </div>
              <div class="space-y-0.5">
                <button
                  v-for="t in schemaTables"
                  :key="t.collection"
                  type="button"
                  :class="[
                    'flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                    activeSchemaTable === t.collection
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                  @click="selectSchemaTable(t.collection)"
                >
                  <span class="truncate font-mono">{{ t.collection }}</span>
                  <span class="shrink-0 text-[11px] tabular-nums text-faint">
                    {{ t.fields.length }}
                  </span>
                </button>
              </div>
            </div>
          </template>

          <!-- MODE 3: ACCESS -->
          <template v-else-if="activeMode === 'access'">
            <div class="space-y-0.5">
              <RouterLink
                to="/access"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'access'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <Shield class="h-3.5 w-3.5 shrink-0" />
                <span>Roles, Rules &amp; Tenants</span>
              </RouterLink>

              <RouterLink
                to="/settings/tokens"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'settings-tokens'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <KeyRound class="h-3.5 w-3.5 shrink-0" />
                <span>Scoped API Keys</span>
              </RouterLink>

              <RouterLink
                to="/settings/migrate"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'settings-migrate'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <ArrowRightLeft class="h-3.5 w-3.5 shrink-0" />
                <span>Migrate Instance</span>
              </RouterLink>
            </div>
          </template>

          <!-- MODE 4: AUTOMATE -->
          <template v-else-if="activeMode === 'automate'">
            <div class="space-y-0.5">
              <RouterLink
                to="/flows"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'flows'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <Workflow class="h-3.5 w-3.5 shrink-0" />
                <span>Flows</span>
              </RouterLink>

              <RouterLink
                to="/webhooks"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'webhooks'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <Webhook class="h-3.5 w-3.5 shrink-0" />
                <span>Webhooks</span>
              </RouterLink>

              <RouterLink
                to="/activity"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'activity'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <History class="h-3.5 w-3.5 shrink-0" />
                <span>Activity Log</span>
              </RouterLink>
            </div>
          </template>

          <!-- MODE 5: SETTINGS -->
          <template v-else>
            <div class="space-y-0.5">
              <RouterLink
                to="/settings"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'settings'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <SlidersHorizontal class="h-3.5 w-3.5 shrink-0" />
                <span>General &amp; MCP</span>
              </RouterLink>

              <RouterLink
                to="/settings/tokens"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'settings-tokens'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <KeyRound class="h-3.5 w-3.5 shrink-0" />
                <span>Scoped API Keys</span>
              </RouterLink>

              <RouterLink
                to="/settings/migrate"
                :class="[
                  'flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                  route.name === 'settings-migrate'
                    ? 'bg-active text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <ArrowRightLeft class="h-3.5 w-3.5 shrink-0" />
                <span>Migrate Instance</span>
              </RouterLink>
            </div>
          </template>
        </div>

        <!-- Quiet Collapse Footer -->
        <div class="hidden items-center justify-between border-t border-rule px-3 py-2 lg:flex">
          <span class="truncate font-mono text-[11px] text-faint">yunus-db</span>
          <button
            type="button"
            class="rounded-[5px] p-1 text-faint transition-colors hover:bg-raised hover:text-ink"
            title="Collapse sidebar"
            @click="sidebarCollapsed = true"
          >
            <PanelLeftClose class="h-3.5 w-3.5" />
          </button>
        </div>
      </aside>

      <!-- Floating Expand Trigger when Sidebar is Collapsed -->
      <button
        v-if="sidebarCollapsed"
        type="button"
        class="fixed bottom-4 left-4 z-20 hidden h-8 w-8 items-center justify-center rounded-[6px] border border-line bg-surface text-muted shadow-sm transition-colors hover:text-ink lg:flex"
        title="Expand sidebar"
        @click="sidebarCollapsed = false"
      >
        <PanelLeftOpen class="h-4 w-4" />
      </button>

      <!-- Main Workspace Canvas -->
      <main class="min-w-0 flex-1 overflow-y-auto px-5 py-6 lg:px-8">
        <RouterView />
      </main>
    </div>

    <CommandPalette v-model:open="commandOpen" />
  </div>
</template>
