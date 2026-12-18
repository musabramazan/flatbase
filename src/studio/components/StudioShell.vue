<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import {
  Braces,
  ChevronRight,
  Code2,
  Database,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Monitor,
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

const firstCollectionPath = computed(() => {
  const first = schemaStore.userCollections.value[0];
  return first ? `/content/${first.collection}` : "/schema";
});

type ModuleKey = "overview" | "content" | "files" | "schema" | "developer" | "settings";

const activeModule = computed<ModuleKey>(() => {
  if (route.name === "collection") return "content";
  if (route.name === "files") return "files";
  if (route.name === "schema") return "schema";
  if (route.name === "sandbox" || route.name === "sql") return "developer";
  if (
    route.name === "settings" ||
    route.name === "settings-tokens" ||
    route.name === "access" ||
    route.name === "webhooks" ||
    route.name === "flows" ||
    route.name === "activity"
  ) {
    return "settings";
  }
  return "overview";
});

watch(
  activeModule,
  (mod) => {
    if (mod === "files" && !folderStore.state.loaded) {
      folderStore.fetchFolders().catch(() => {});
    }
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

const breadcrumbItems = computed(() => {
  const rootLabel = auth.state.projectName || "Yunus";
  const items: Array<{ label: string; to?: string }> = [{ label: rootLabel, to: "/" }];
  if (route.name === "dashboard") {
    items.push({ label: "Overview" });
  } else if (route.name === "collection" && typeof route.params.collection === "string") {
    items.push({ label: "Content", to: firstCollectionPath.value });
    items.push({ label: humanizeName(route.params.collection) });
  } else if (route.name === "files") {
    items.push({ label: "Files" });
  } else if (route.name === "schema") {
    items.push({ label: "Data Model" });
  } else if (route.name === "sandbox") {
    items.push({ label: "Developer", to: "/sandbox" });
    items.push({ label: "API Sandbox" });
  } else if (route.name === "sql") {
    items.push({ label: "Developer", to: "/sandbox" });
    items.push({ label: "SQL Console" });
  } else if (route.name === "settings") {
    items.push({ label: "Settings", to: "/settings" });
    items.push({ label: "General" });
  } else if (route.name === "settings-tokens") {
    items.push({ label: "Settings", to: "/settings" });
    items.push({ label: "API Tokens" });
  } else if (route.name === "access") {
    items.push({ label: "Settings", to: "/settings" });
    items.push({ label: "Access Control" });
  } else if (route.name === "webhooks") {
    items.push({ label: "Settings", to: "/settings" });
    items.push({ label: "Webhooks" });
  } else if (route.name === "activity") {
    items.push({ label: "Settings", to: "/settings" });
    items.push({ label: "Activity Log" });
  }
  return items;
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
  <div class="flex h-screen w-full overflow-hidden bg-ground text-ink">
    <!-- Mobile Backdrop -->
    <div
      v-if="mobileOpen"
      class="fixed inset-0 z-30 bg-overlay lg:hidden"
      @click="mobileOpen = false"
    />

    <!-- Navigation Sidebar on L-Frame -->
    <aside
      :class="[
        'fixed inset-y-0 left-0 z-40 flex bg-ground transition-transform duration-150 lg:static lg:translate-x-0',
        mobileOpen ? 'translate-x-0' : '-translate-x-full',
      ]"
    >
      <!-- Grouped Primary Module Rail (48px) -->
      <div
        class="flex w-[48px] shrink-0 flex-col items-center justify-between border-r border-line py-2.5"
      >
        <div class="flex flex-col items-center gap-1.5">
          <RouterLink
            to="/"
            title="Overview"
            class="mb-1 flex h-8 w-8 items-center justify-center rounded-[6px] transition-opacity hover:opacity-90"
            @click="mobileOpen = false"
          >
            <YunusMark :size="26" />
          </RouterLink>

          <div class="my-0.5 h-px w-5 bg-line" />

          <!-- Editorial Zone -->
          <RouterLink
            to="/"
            title="Overview"
            aria-label="Overview"
            @click="mobileOpen = false"
            :class="[
              'relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
              activeModule === 'overview'
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            <span
              v-if="activeModule === 'overview'"
              class="absolute -left-[8px] h-4 w-[2.5px] rounded-r bg-accent"
            />
            <LayoutDashboard class="h-[16px] w-[16px]" />
          </RouterLink>

          <RouterLink
            :to="firstCollectionPath"
            title="Content"
            aria-label="Content"
            @click="mobileOpen = false"
            :class="[
              'relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
              activeModule === 'content'
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            <span
              v-if="activeModule === 'content'"
              class="absolute -left-[8px] h-4 w-[2.5px] rounded-r bg-accent"
            />
            <Table2 class="h-[16px] w-[16px]" />
          </RouterLink>

          <RouterLink
            to="/files"
            title="File Library"
            aria-label="File Library"
            @click="mobileOpen = false"
            :class="[
              'relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
              activeModule === 'files'
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            <span
              v-if="activeModule === 'files'"
              class="absolute -left-[8px] h-4 w-[2.5px] rounded-r bg-accent"
            />
            <FolderOpen class="h-[16px] w-[16px]" />
          </RouterLink>

          <div class="my-1 h-px w-5 bg-line" />

          <!-- Build & Developer Zone -->
          <RouterLink
            to="/schema"
            title="Data Model & Schema"
            aria-label="Data Model & Schema"
            @click="mobileOpen = false"
            :class="[
              'relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
              activeModule === 'schema'
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            <span
              v-if="activeModule === 'schema'"
              class="absolute -left-[8px] h-4 w-[2.5px] rounded-r bg-accent"
            />
            <Layers class="h-[16px] w-[16px]" />
          </RouterLink>

          <RouterLink
            to="/sandbox"
            title="Developer Workbench"
            aria-label="Developer Workbench"
            @click="mobileOpen = false"
            :class="[
              'relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
              activeModule === 'developer'
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            <span
              v-if="activeModule === 'developer'"
              class="absolute -left-[8px] h-4 w-[2.5px] rounded-r bg-accent"
            />
            <Braces class="h-[16px] w-[16px]" />
          </RouterLink>
        </div>

        <!-- Bottom Pinned Admin & User Menu -->
        <div class="flex flex-col items-center gap-2">
          <RouterLink
            to="/settings"
            title="Settings"
            aria-label="Settings"
            @click="mobileOpen = false"
            :class="[
              'relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors',
              activeModule === 'settings'
                ? 'bg-active text-ink'
                : 'text-muted hover:bg-raised hover:text-ink',
            ]"
          >
            <span
              v-if="activeModule === 'settings'"
              class="absolute -left-[8px] h-4 w-[2.5px] rounded-r bg-accent"
            />
            <Settings class="h-[16px] w-[16px]" />
          </RouterLink>

          <div ref="userMenuRef" class="relative">
            <button
              type="button"
              :title="auth.state.user?.email ?? 'Account'"
              aria-label="Account menu"
              @click="userMenuOpen = !userMenuOpen"
              class="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-ink transition-opacity hover:opacity-90 cursor-pointer"
            >
              {{ userInitials }}
            </button>

            <div
              v-if="userMenuOpen"
              class="absolute bottom-0 left-11 z-50 w-56 rounded-[8px] border border-line bg-surface p-1.5 shadow-lg"
            >
              <div class="border-b border-rule px-2.5 py-2">
                <p class="truncate text-xs font-semibold text-ink">
                  {{ auth.state.user?.first_name || auth.state.user?.email }}
                </p>
                <p class="truncate text-[11px] text-faint">
                  {{ auth.state.user?.email }} · {{ auth.state.user?.role_name }}
                </p>
              </div>
              <div class="border-b border-rule px-2.5 py-2">
                <p class="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-faint">
                  Theme
                </p>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    title="System (Auto)"
                    aria-label="Theme: System"
                    @click="themeStore.setUserTheme('system')"
                    :class="[
                      'flex h-6 w-6 items-center justify-center rounded-full border transition-all cursor-pointer',
                      themeStore.effectivePreference.value === 'system'
                        ? 'border-accent ring-2 ring-accent/25 text-ink bg-subtle'
                        : 'border-line text-muted bg-ground hover:border-control',
                    ]"
                  >
                    <Monitor class="h-3 w-3" />
                  </button>
                  <button
                    v-for="theme in STUDIO_THEMES"
                    :key="theme.id"
                    type="button"
                    :title="`${theme.label} (${theme.mode})`"
                    :aria-label="`Theme: ${theme.label}`"
                    @click="themeStore.setUserTheme(theme.id)"
                    :class="[
                      'relative flex h-6 w-6 items-center justify-center rounded-full border transition-all cursor-pointer',
                      themeStore.effectivePreference.value === theme.id
                        ? 'border-accent ring-2 ring-accent/25 scale-105'
                        : 'border-line hover:scale-105',
                    ]"
                    :style="{ backgroundColor: theme.swatches.surface }"
                  >
                    <span
                      class="h-2.5 w-2.5 rounded-full"
                      :style="{ backgroundColor: theme.swatches.accent }"
                    />
                  </button>
                </div>
              </div>
              <div class="py-1">
                <RouterLink
                  to="/settings/tokens"
                  @click="
                    () => {
                      userMenuOpen = false;
                      mobileOpen = false;
                    }
                  "
                  class="flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-xs text-ink hover:bg-ground"
                >
                  <KeyRound class="h-3.5 w-3.5 text-muted" />
                  <span>API Tokens</span>
                </RouterLink>
                <button
                  type="button"
                  @click="handleLogout"
                  class="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-xs text-negative-ink hover:bg-negative-bg cursor-pointer"
                >
                  <LogOut class="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Contextual Secondary Sidebar (Hidden on Overview desktop for full-width Linear calm) -->
      <div
        :class="[
          'flex w-[216px] shrink-0 flex-col px-2.5 py-2.5',
          activeModule === 'overview' ? 'lg:hidden' : '',
        ]"
      >
        <div class="flex h-8 items-center justify-between px-1.5">
          <p class="truncate text-[13px] font-semibold text-ink">
            {{
              activeModule === "content"
                ? "Content"
                : activeModule === "files"
                  ? "Files & Media"
                  : activeModule === "schema"
                    ? "Data Model"
                    : activeModule === "developer"
                      ? "Developer"
                      : activeModule === "settings"
                        ? "Settings"
                        : auth.state.projectName
            }}
          </p>
          <button
            class="rounded p-1 text-muted hover:bg-active lg:hidden"
            @click="mobileOpen = false"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <!-- Module 1: CONTENT Sidebar -->
        <template v-if="activeModule === 'content'">
          <div class="mt-2 px-1">
            <div class="relative">
              <Search class="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-faint" />
              <input
                v-model="navFilter"
                type="text"
                placeholder="Filter collections..."
                class="h-7 w-full rounded-[6px] border border-line bg-surface/80 pl-7 pr-2 text-xs text-ink placeholder:text-faint focus:border-control focus:bg-surface focus:outline-none"
              />
            </div>
          </div>

          <div class="mt-3 flex flex-1 flex-col overflow-y-auto px-1">
            <div class="mb-1 flex items-center justify-between px-1.5">
              <span class="text-[11px] font-medium text-faint">Collections</span>
              <button
                type="button"
                title="Refresh schema"
                class="rounded p-0.5 text-faint hover:bg-active hover:text-ink cursor-pointer"
                @click="handleRefresh"
              >
                <RefreshCw :class="['h-3 w-3', schemaStore.state.loading && 'animate-spin']" />
              </button>
            </div>

            <nav class="space-y-0.5">
              <RouterLink
                v-for="col in filteredCollections"
                :key="col.collection"
                :to="`/content/${col.collection}`"
                @click="mobileOpen = false"
                :class="[
                  'flex h-7 items-center justify-between rounded-[6px] px-2 text-[13px] transition-colors',
                  route.params.collection === col.collection
                    ? 'bg-active font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <span class="flex items-center gap-2 truncate">
                  <component :is="iconForCollection(col.icon)" class="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span class="truncate">{{ humanizeName(col.collection) }}</span>
                </span>
                <span v-if="col.rowCount !== undefined" class="tabular-nums text-[11px] text-faint">
                  {{ col.rowCount }}
                </span>
              </RouterLink>
            </nav>

            <div v-if="isAdmin" class="mt-auto pt-3">
              <RouterLink
                to="/schema?create=1"
                @click="mobileOpen = false"
                class="flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-xs text-muted hover:bg-raised hover:text-ink"
              >
                <Plus class="h-3.5 w-3.5" />
                <span>New collection</span>
              </RouterLink>
            </div>
          </div>
        </template>

        <!-- Module 2: FILES Sidebar -->
        <template v-else-if="activeModule === 'files'">
          <div class="mt-3 flex flex-1 flex-col overflow-y-auto px-1">
            <div class="mb-1 flex items-center justify-between px-1.5">
              <span class="text-[11px] font-medium text-faint">Folders</span>
              <button
                type="button"
                title="New folder"
                @click="newFolderInline = !newFolderInline"
                class="rounded p-0.5 text-faint hover:bg-active hover:text-ink cursor-pointer"
              >
                <FolderPlus class="h-3.5 w-3.5" />
              </button>
            </div>

            <form
              v-if="newFolderInline"
              class="mb-2 flex items-center gap-1 px-1"
              @submit.prevent="handleCreateFolderSidebar"
            >
              <input
                v-model="newFolderName"
                type="text"
                placeholder="Folder name..."
                autofocus
                class="h-7 min-w-0 flex-1 rounded-[6px] border border-control bg-surface px-2 text-xs focus:border-ink focus:outline-none"
              />
              <button
                type="submit"
                :disabled="creatingFolder || !newFolderName.trim()"
                class="h-7 rounded-[6px] bg-primary px-2 text-[11px] font-medium text-primary-ink disabled:opacity-45 cursor-pointer"
              >
                Add
              </button>
            </form>

            <nav class="space-y-0.5">
              <button
                type="button"
                @click="selectFilesFolder('all')"
                :class="[
                  'flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[13px] transition-colors cursor-pointer',
                  activeFilesFolder === 'all'
                    ? 'bg-active font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <FolderOpen class="h-3.5 w-3.5 opacity-75" />
                <span>All Files</span>
              </button>

              <button
                type="button"
                @click="selectFilesFolder('root')"
                :class="[
                  'flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-left text-[13px] transition-colors cursor-pointer',
                  activeFilesFolder === 'root'
                    ? 'bg-active font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <FileText class="h-3.5 w-3.5 opacity-75" />
                <span>Unfiled</span>
              </button>

              <div
                v-for="folder in folderStore.state.folders"
                :key="folder.id"
                class="group flex items-center"
              >
                <button
                  type="button"
                  @click="selectFilesFolder(folder.id)"
                  :class="[
                    'flex h-7 min-w-0 flex-1 items-center justify-between rounded-[6px] px-2 text-left text-[13px] transition-colors cursor-pointer',
                    activeFilesFolder === folder.id
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <Folder class="h-3.5 w-3.5 shrink-0 opacity-75" />
                    <span class="truncate">{{ folder.name }}</span>
                  </span>
                  <span
                    role="button"
                    title="Delete folder"
                    @click.stop="handleDeleteFolderSidebar(folder.id)"
                    class="hidden rounded px-1 text-xs text-faint hover:text-negative-ink group-hover:inline-block"
                  >
                    ×
                  </span>
                </button>
              </div>
            </nav>
          </div>
        </template>

        <!-- Module 3: DATA MODEL Sidebar -->
        <template v-else-if="activeModule === 'schema'">
          <div class="mt-2 px-1">
            <div class="relative">
              <Search class="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-faint" />
              <input
                v-model="navFilter"
                type="text"
                placeholder="Filter tables..."
                class="h-7 w-full rounded-[6px] border border-line bg-surface/80 pl-7 pr-2 text-xs text-ink placeholder:text-faint focus:border-control focus:bg-surface focus:outline-none"
              />
            </div>
          </div>

          <div class="mt-3 flex flex-1 flex-col overflow-y-auto px-1">
            <div class="mb-1 flex items-center justify-between px-1.5">
              <span class="text-[11px] font-medium text-faint">Tables</span>
              <button
                v-if="isAdmin"
                type="button"
                @click="toggleSystemTables"
                class="text-[11px] text-muted hover:text-ink cursor-pointer"
              >
                {{ route.query.system === "1" ? "Hide _cms" : "Show _cms" }}
              </button>
            </div>

            <nav class="space-y-0.5">
              <button
                v-for="col in schemaTables"
                :key="col.collection"
                type="button"
                @click="selectSchemaTable(col.collection)"
                :class="[
                  'flex h-7 w-full items-center justify-between rounded-[6px] px-2 text-left font-mono text-xs transition-colors cursor-pointer',
                  activeSchemaTable === col.collection
                    ? 'bg-active font-medium text-ink'
                    : 'text-muted hover:bg-raised hover:text-ink',
                ]"
              >
                <span class="truncate">{{ col.collection }}</span>
                <span class="tabular-nums text-[11px] text-faint">{{ col.fields.length }}</span>
              </button>
            </nav>

            <div v-if="isAdmin" class="mt-auto pt-3">
              <RouterLink
                to="/schema?create=1"
                @click="mobileOpen = false"
                class="flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-xs text-muted hover:bg-raised hover:text-ink"
              >
                <Plus class="h-3.5 w-3.5" />
                <span>New table</span>
              </RouterLink>
            </div>
          </div>
        </template>

        <!-- Module 4: DEVELOPER Sidebar -->
        <template v-else-if="activeModule === 'developer'">
          <div class="mt-3 flex flex-1 flex-col overflow-y-auto px-1 space-y-5">
            <div>
              <div class="mb-1 px-1.5 text-[11px] font-medium text-faint">Tools</div>
              <nav class="space-y-0.5">
                <RouterLink
                  to="/sandbox"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'sandbox'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <Braces class="h-3.5 w-3.5 opacity-75" />
                  <span>API Sandbox</span>
                </RouterLink>
                <RouterLink
                  v-if="isAdmin"
                  to="/sql"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'sql'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <Terminal class="h-3.5 w-3.5 opacity-75" />
                  <span>SQL Console</span>
                </RouterLink>
                <RouterLink
                  v-if="isAdmin"
                  to="/schema?tab=codegen"
                  @click="mobileOpen = false"
                  class="flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
                >
                  <Code2 class="h-3.5 w-3.5 opacity-75" />
                  <span>Types &amp; SDK</span>
                </RouterLink>
              </nav>
            </div>

            <div>
              <div class="mb-1 px-1.5 text-[11px] font-medium text-faint">References</div>
              <nav class="space-y-0.5">
                <a
                  href="/api/openapi.json"
                  target="_blank"
                  rel="noreferrer"
                  class="flex h-7 items-center justify-between rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
                >
                  <span class="flex items-center gap-2">
                    <FileText class="h-3.5 w-3.5 opacity-75" />
                    <span>OpenAPI 3.1</span>
                  </span>
                  <ExternalLink class="h-3 w-3 text-faint" />
                </a>
                <a
                  href="/cdn-cgi/local/explorer"
                  target="_blank"
                  rel="noreferrer"
                  class="flex h-7 items-center justify-between rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
                >
                  <span class="flex items-center gap-2">
                    <Database class="h-3.5 w-3.5 opacity-75" />
                    <span>Local Explorer</span>
                  </span>
                  <ExternalLink class="h-3 w-3 text-faint" />
                </a>
              </nav>
            </div>

            <div>
              <div class="mb-1 px-1.5 text-[11px] font-medium text-faint">Tables</div>
              <div class="space-y-0.5">
                <RouterLink
                  v-for="col in schemaStore.userCollections.value"
                  :key="col.collection"
                  :to="{ name: 'sandbox', query: { collection: col.collection } }"
                  @click="mobileOpen = false"
                  class="flex h-7 items-center justify-between rounded-[6px] px-2 font-mono text-xs text-muted hover:bg-raised hover:text-ink"
                >
                  <span class="truncate">{{ col.collection }}</span>
                  <span class="tabular-nums text-[11px] text-faint">{{ col.rowCount ?? 0 }}</span>
                </RouterLink>
              </div>
            </div>
          </div>
        </template>

        <!-- Module 5: SETTINGS Sidebar -->
        <template v-else-if="activeModule === 'settings'">
          <div class="mt-3 flex flex-1 flex-col overflow-y-auto px-1 space-y-5">
            <div>
              <div class="mb-1 px-1.5 text-[11px] font-medium text-faint">Workspace</div>
              <nav class="space-y-0.5">
                <RouterLink
                  to="/settings"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'settings'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <SlidersHorizontal class="h-3.5 w-3.5 opacity-75" />
                  <span>General</span>
                </RouterLink>
                <RouterLink
                  to="/settings/tokens"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'settings-tokens'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <KeyRound class="h-3.5 w-3.5 opacity-75" />
                  <span>API Tokens</span>
                </RouterLink>
              </nav>
            </div>

            <div v-if="isAdmin">
              <div class="mb-1 px-1.5 text-[11px] font-medium text-faint">Security</div>
              <nav class="space-y-0.5">
                <RouterLink
                  to="/access"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'access'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <Shield class="h-3.5 w-3.5 opacity-75" />
                  <span>Access Control</span>
                </RouterLink>
              </nav>
            </div>

            <div v-if="isAdmin">
              <div class="mb-1 px-1.5 text-[11px] font-medium text-faint">Automation &amp; Audit</div>
              <nav class="space-y-0.5">
                <RouterLink
                  to="/flows"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'flows'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <Workflow class="h-3.5 w-3.5 opacity-75" />
                  <span>Flows</span>
                </RouterLink>
                <RouterLink
                  to="/webhooks"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'webhooks'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <Webhook class="h-3.5 w-3.5 opacity-75" />
                  <span>Webhooks</span>
                </RouterLink>
                <RouterLink
                  to="/activity"
                  @click="mobileOpen = false"
                  :class="[
                    'flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors',
                    route.name === 'activity'
                      ? 'bg-active font-medium text-ink'
                      : 'text-muted hover:bg-raised hover:text-ink',
                  ]"
                >
                  <History class="h-3.5 w-3.5 opacity-75" />
                  <span>Activity Log</span>
                </RouterLink>
              </nav>
            </div>
          </div>
        </template>

        <!-- Mobile-only Overview Menu -->
        <template v-else>
          <nav class="mt-3 space-y-0.5 px-1">
            <RouterLink
              :to="firstCollectionPath"
              @click="mobileOpen = false"
              class="flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
            >
              <Table2 class="h-3.5 w-3.5" />
              <span>Content</span>
            </RouterLink>
            <RouterLink
              to="/files"
              @click="mobileOpen = false"
              class="flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
            >
              <FolderOpen class="h-3.5 w-3.5" />
              <span>File Library</span>
            </RouterLink>
            <RouterLink
              to="/schema"
              @click="mobileOpen = false"
              class="flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
            >
              <Layers class="h-3.5 w-3.5" />
              <span>Data Model</span>
            </RouterLink>
            <RouterLink
              to="/sandbox"
              @click="mobileOpen = false"
              class="flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
            >
              <Braces class="h-3.5 w-3.5" />
              <span>API Sandbox</span>
            </RouterLink>
            <RouterLink
              to="/settings"
              @click="mobileOpen = false"
              class="flex h-7 items-center gap-2 rounded-[6px] px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
            >
              <Settings class="h-3.5 w-3.5" />
              <span>Settings</span>
            </RouterLink>
          </nav>
        </template>
      </div>
    </aside>

    <!-- Right Column: 44px Top Bar on Frame + Inset White Sheet -->
    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-11 shrink-0 items-center justify-between gap-4 px-3 lg:px-4">
        <div class="flex min-w-0 items-center gap-2">
          <button
            type="button"
            class="rounded-[6px] p-1.5 text-muted hover:bg-active lg:hidden"
            aria-label="Open navigation"
            @click="mobileOpen = true"
          >
            <Menu class="h-4 w-4" />
          </button>

          <nav aria-label="Breadcrumb" class="flex items-center gap-1 text-[13px]">
            <template v-for="(crumb, idx) in breadcrumbItems" :key="`${idx}_${crumb.label}`">
              <ChevronRight v-if="idx > 0" class="h-3.5 w-3.5 text-faint" />
              <RouterLink
                v-if="crumb.to"
                :to="crumb.to"
                class="truncate text-muted hover:text-ink"
              >
                {{ crumb.label }}
              </RouterLink>
              <span v-else class="truncate font-medium text-ink">
                {{ crumb.label }}
              </span>
            </template>
          </nav>
        </div>

        <!-- Centered Command Trigger -->
        <button
          type="button"
          class="hidden h-7 w-full max-w-[320px] items-center justify-between rounded-[6px] border border-line bg-surface px-2.5 text-xs text-faint transition-colors hover:border-control sm:flex cursor-pointer"
          @click="commandOpen = true"
        >
          <span class="flex items-center gap-2">
            <Search class="h-3.5 w-3.5" />
            <span>Search or jump...</span>
          </span>
          <kbd
            class="rounded-[4px] border border-line bg-ground px-1.5 py-0.5 font-mono text-[10px] text-muted"
          >
            ⌘K
          </kbd>
        </button>

        <!-- Minimal Status Indicator -->
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="flex h-7 w-7 items-center justify-center rounded-[6px] border border-line bg-surface text-muted sm:hidden"
            aria-label="Search"
            @click="commandOpen = true"
          >
            <Search class="h-3.5 w-3.5" />
          </button>
          <div
            :title="`Cloudflare D1 active (schema v${schemaStore.state.snapshot?.version ?? 1})`"
            class="hidden items-center gap-1.5 rounded-[6px] border border-line bg-surface px-2 py-0.5 font-mono text-[11px] text-muted md:flex"
          >
            <span class="h-1.5 w-1.5 rounded-full bg-positive" />
            <span>D1 v{{ schemaStore.state.snapshot?.version ?? 1 }}</span>
          </div>
        </div>
      </header>

      <!-- Inset White Sheet -->
      <main
        :class="[
          'min-h-0 flex-1 overflow-y-auto border-t border-line bg-surface lg:mb-2 lg:mr-2 lg:rounded-[10px] lg:border',
          activeModule === 'overview' ? 'lg:ml-2' : '',
        ]"
      >
        <div class="p-5 sm:px-7 sm:py-6">
          <RouterView />
        </div>
      </main>
    </div>

    <CommandPalette v-model:open="commandOpen" />
  </div>
</template>
