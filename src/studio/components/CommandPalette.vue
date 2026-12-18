<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import {
  Braces,
  Database,
  ExternalLink,
  FolderOpen,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Palette,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Table2,
  Terminal,
  Webhook,
} from "lucide-vue-next";
import { useAuthStore } from "@/stores/auth";
import { useSchemaStore } from "@/stores/schema";
import { THEME_PREFERENCES, useThemeStore } from "@/stores/theme";
import { humanizeName } from "@/lib/utils";

interface Props {
  open: boolean;
}

interface CommandItem {
  id: string;
  group: "Collections" | "Create" | "Workspace" | "Theme";
  label: string;
  hint?: string;
  icon: unknown;
  action: () => unknown;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const router = useRouter();
const auth = useAuthStore();
const schemaStore = useSchemaStore();
const themeStore = useThemeStore();

const query = ref("");
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

const commands = computed<CommandItem[]>(() => {
  const list: CommandItem[] = [];

  for (const col of schemaStore.userCollections.value) {
    list.push({
      id: `col:${col.collection}`,
      group: "Collections",
      label: humanizeName(col.collection),
      hint: `${col.collection} · ${col.rowCount ?? 0} rows`,
      icon: Table2,
      action: () => router.push(`/content/${col.collection}`),
    });
  }

  for (const col of schemaStore.userCollections.value) {
    list.push({
      id: `new:${col.collection}`,
      group: "Create",
      label: `New ${humanizeName(col.collection)} record`,
      hint: col.collection,
      icon: Plus,
      action: () => router.push({ path: `/content/${col.collection}`, query: { create: "1" } }),
    });
  }

  list.push(
    {
      id: "nav:overview",
      group: "Workspace",
      label: "Overview",
      hint: "Database summary & API token",
      icon: LayoutDashboard,
      action: () => router.push("/"),
    },
    {
      id: "nav:schema",
      group: "Workspace",
      label: "Data Model & Visual ERD",
      hint: "Inspect tables and foreign keys",
      icon: Layers,
      action: () => router.push("/schema"),
    },
    {
      id: "nav:sandbox",
      group: "Workspace",
      label: "API Sandbox & Query Builder",
      hint: "Test REST endpoints, RBAC & generate snippets",
      icon: Braces,
      action: () => router.push("/sandbox"),
    },
    {
      id: "nav:files",
      group: "Workspace",
      label: "File Library (R2)",
      hint: "Upload, organize & serve media assets",
      icon: FolderOpen,
      action: () => router.push("/files"),
    },
    ...(auth.state.user?.admin_access
      ? [
          {
            id: "nav:access",
            group: "Workspace" as const,
            label: "Access Control & Permissions",
            hint: "Roles, policies & row filters",
            icon: Shield,
            action: () => router.push("/access"),
          },
          {
            id: "nav:activity",
            group: "Workspace" as const,
            label: "Activity Audit Log",
            hint: "Inspect data mutations, DDL & sign-ins",
            icon: History,
            action: () => router.push("/activity"),
          },
          {
            id: "nav:webhooks",
            group: "Workspace" as const,
            label: "Webhooks & Event Delivery",
            hint: "Manage signed HTTP hooks & delivery logs",
            icon: Webhook,
            action: () => router.push("/webhooks"),
          },
          {
            id: "nav:sql",
            group: "Workspace" as const,
            label: "SQL Console",
            hint: "Run ad-hoc D1 SQLite queries",
            icon: Terminal,
            action: () => router.push("/sql"),
          },
        ]
      : []),
    {
      id: "nav:settings",
      group: "Workspace",
      label: "Settings · General",
      hint: "Workspace name, runtime status & OpenAPI",
      icon: Settings,
      action: () => router.push("/settings"),
    },
    {
      id: "nav:tokens",
      group: "Workspace",
      label: "Settings · API Tokens",
      hint: "Generate static bearer tokens",
      icon: KeyRound,
      action: () => router.push("/settings/tokens"),
    },
    {
      id: "act:refresh",
      group: "Workspace",
      label: "Re-introspect D1 schema",
      hint: "Refresh tables & row counts",
      icon: RefreshCw,
      action: async () => {
        await schemaStore.fetchSchema(true);
      },
    },
    {
      id: "act:explorer",
      group: "Workspace",
      label: "Open Cloudflare Local Explorer",
      hint: "/cdn-cgi/local/explorer",
      icon: ExternalLink,
      action: () => {
        window.open("/cdn-cgi/local/explorer", "_blank", "noreferrer");
      },
    },
    {
      id: "act:logout",
      group: "Workspace",
      label: "Sign out",
      hint: auth.state.user?.email ?? undefined,
      icon: LogOut,
      action: async () => {
        await auth.logout();
        schemaStore.reset();
        await router.push({ name: "login" });
      },
    }
  );

  for (const t of THEME_PREFERENCES) {
    list.push({
      id: `theme:${t.id}`,
      group: "Theme",
      label: `Theme: ${t.label}`,
      hint: t.description,
      icon: Palette,
      action: () => {
        themeStore.setUserTheme(t.id);
      },
    });
  }

  return list;
});

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return commands.value;
  return commands.value.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      (item.hint?.toLowerCase().includes(q) ?? false) ||
      item.group.toLowerCase().includes(q)
  );
});

const grouped = computed(() => {
  const groups: Array<{ name: string; items: Array<CommandItem & { flatIndex: number }> }> = [];
  const byGroup = new Map<string, Array<CommandItem & { flatIndex: number }>>();

  filtered.value.forEach((item, idx) => {
    const arr = byGroup.get(item.group) ?? [];
    arr.push({ ...item, flatIndex: idx });
    byGroup.set(item.group, arr);
  });

  for (const [name, items] of byGroup) {
    groups.push({ name, items });
  }
  return groups;
});

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      query.value = "";
      activeIndex.value = 0;
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

watch(filtered, (list) => {
  if (activeIndex.value >= list.length) {
    activeIndex.value = Math.max(0, list.length - 1);
  }
});

async function runItem(item: CommandItem) {
  emit("update:open", false);
  await item.action();
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (filtered.value.length > 0) {
      activeIndex.value = (activeIndex.value + 1) % filtered.value.length;
    }
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    if (filtered.value.length > 0) {
      activeIndex.value = (activeIndex.value - 1 + filtered.value.length) % filtered.value.length;
    }
  } else if (event.key === "Enter") {
    const item = filtered.value[activeIndex.value];
    if (item) {
      event.preventDefault();
      runItem(item);
    }
  }
}

function onGlobalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    emit("update:open", !props.open);
  }
}

onMounted(() => window.addEventListener("keydown", onGlobalKeydown));
onUnmounted(() => window.removeEventListener("keydown", onGlobalKeydown));
</script>

<template>
  <DialogRoot :open="props.open" @update:open="(val) => emit('update:open', val)">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-overlay" />
      <DialogContent
        class="fixed left-1/2 top-[18%] z-50 w-full max-w-[540px] -translate-x-1/2 overflow-hidden rounded-[10px] border border-line bg-surface shadow-xl focus:outline-none"
      >
        <DialogTitle class="sr-only">Command palette</DialogTitle>
        <DialogDescription class="sr-only">
          Search collections, create records, or jump to a studio view.
        </DialogDescription>

        <div class="flex items-center gap-2.5 border-b border-rule px-4 py-3">
          <Search class="h-4 w-4 shrink-0 text-faint" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            placeholder="Jump to a collection, create a record, or run an action..."
            class="w-full bg-transparent text-[14px] text-ink placeholder:text-faint focus:outline-none"
            @keydown="onInputKeydown"
          />
          <kbd
            class="rounded-[4px] border border-line bg-ground px-1.5 py-0.5 font-mono text-[11px] text-muted"
          >
            Esc
          </kbd>
        </div>

        <div class="max-h-[340px] overflow-y-auto p-2">
          <div
            v-if="filtered.length === 0"
            class="flex flex-col items-center justify-center py-10 text-center"
          >
            <Database class="mb-2 h-5 w-5 text-faint" />
            <p class="text-[13px] font-medium text-ink">No matching commands</p>
            <p class="mt-0.5 text-xs text-faint">Try searching for a table name or action.</p>
          </div>

          <div v-else class="space-y-3">
            <div v-for="group in grouped" :key="group.name">
              <div class="px-2.5 py-1 text-[11px] font-medium text-faint">
                {{ group.name }}
              </div>
              <div class="space-y-0.5">
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  @mouseenter="activeIndex = item.flatIndex"
                  @click="runItem(item)"
                  :class="[
                    'flex w-full items-center justify-between gap-3 rounded-[6px] px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer',
                    activeIndex === item.flatIndex
                      ? 'bg-ground text-ink'
                      : 'text-muted hover:bg-subtle',
                  ]"
                >
                  <span class="flex items-center gap-2.5 truncate">
                    <span
                      :class="[
                        'h-4 w-0.5 rounded-full transition-colors',
                        activeIndex === item.flatIndex ? 'bg-accent' : 'bg-transparent',
                      ]"
                    />
                    <component :is="item.icon" class="h-4 w-4 shrink-0 text-muted" />
                    <span class="truncate font-medium text-ink">{{ item.label }}</span>
                  </span>
                  <span v-if="item.hint" class="truncate font-mono text-[11px] text-faint">
                    {{ item.hint }}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
