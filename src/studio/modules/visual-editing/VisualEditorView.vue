<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Laptop,
  MousePointerClick,
  Plus,
  Pointer,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Smartphone,
  Tablet,
} from "lucide-vue-next";
import type {
  CollectionSchema,
  VisualEditorLocale,
  VisualEditorQuickDrawer,
  VisualEditorSiteConfig,
} from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import ItemDrawer from "@/components/ItemDrawer.vue";
import YunusMark from "@/components/YunusMark.vue";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import {
  createVisualEditorHost,
  type VisualEditMode,
  type VisualEditTarget,
  type VisualEditorHostHandle,
} from "../../../../packages/visual-editing/src/host";

const route = useRoute();
const router = useRouter();
const schemaStore = useSchemaStore();

const isClientMode = computed(() => route.name === "client-visual-editor");
const flatbaseOrigin = window.location.origin;

// Configured sites from GET /api/preview/sites
const sites = ref<VisualEditorSiteConfig[]>([]);
const selectedSiteId = ref<string>(
  typeof route.params.siteId === "string" ? route.params.siteId : ""
);

const activeSite = computed<VisualEditorSiteConfig | null>(
  () => sites.value.find((s) => s.id === selectedSiteId.value) ?? null
);

const urlInput = ref(
  typeof route.query.url === "string" && route.query.url.trim()
    ? route.query.url.trim()
    : ""
);
const activeUrl = ref(urlInput.value);
const currentPath = ref("/");
const pageDir = ref<"ltr" | "rtl">("ltr");
const mode = ref<VisualEditMode>("edit");
const viewport = ref<"desktop" | "tablet" | "mobile">("desktop");
const activeLocaleCode = ref<string>("");

// Page switcher & Publish state
const pagesList = ref<Record<string, unknown>[]>([]);
const publishing = ref(false);

const iframeRef = ref<HTMLIFrameElement | null>(null);
const connected = ref(false);
const timedOut = ref(false);
const copiedHeader = ref(false);
const errorBanner = ref<string | null>(null);

// Scoped ItemDrawer state
const drawerOpen = ref(false);
const drawerCollection = ref<CollectionSchema | null>(null);
const drawerItem = ref<Record<string, unknown> | null>(null);
const drawerVisibleFields = ref<string[] | null>(null);
const drawerTitle = ref<string | null>(null);
const activeTarget = ref<VisualEditTarget | null>(null);
const creatingNewPage = ref(false);

let hostHandle: VisualEditorHostHandle | null = null;
let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
let tokenRefreshTimer: ReturnType<typeof setInterval> | null = null;

const activeOrigin = computed<string | null>(() => {
  if (!activeUrl.value) return null;
  try {
    const parsed = new URL(activeUrl.value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
});

const allowedOrigins = computed<string[]>(() => {
  const out = new Set<string>();
  if (activeSite.value) {
    for (const o of activeSite.value.allowedOrigins) out.add(o);
  }
  if (activeOrigin.value) {
    out.add(activeOrigin.value);
  }
  return Array.from(out);
});

const currentPageRecord = computed<Record<string, unknown> | null>(() => {
  const pagesCfg = activeSite.value?.pages;
  if (!pagesCfg || pagesList.value.length === 0) return null;
  const cleanCurrent = currentPath.value.split("?")[0]?.split("#")[0]?.replace(/\/+$/, "") || "/";
  return (
    pagesList.value.find((row) => {
      const raw = String(row[pagesCfg.pathField] ?? "").trim();
      const normalized = raw.replace(/\/+$/, "") || "/";
      return normalized === cleanCurrent;
    }) ?? null
  );
});

const isCurrentPageDraft = computed(() => {
  const statusField = activeSite.value?.pages?.statusField;
  if (!statusField || !currentPageRecord.value) return false;
  return String(currentPageRecord.value[statusField] ?? "").toLowerCase() !== "published";
});

const frameWidthClass = computed(() => {
  if (viewport.value === "mobile") return "w-[390px] max-w-full rounded-[16px] shadow-xl";
  if (viewport.value === "tablet") return "w-[768px] max-w-full rounded-[16px] shadow-xl";
  return "w-full h-full";
});

const cspSnippet = computed(
  () => `Content-Security-Policy: frame-ancestors ${flatbaseOrigin}`
);

function clearTimers() {
  if (handshakeTimer) {
    clearTimeout(handshakeTimer);
    handshakeTimer = null;
  }
  if (tokenRefreshTimer) {
    clearInterval(tokenRefreshTimer);
    tokenRefreshTimer = null;
  }
}

function startHandshakeTimer() {
  if (handshakeTimer) clearTimeout(handshakeTimer);
  connected.value = false;
  timedOut.value = false;
  if (!activeUrl.value) return;
  handshakeTimer = setTimeout(() => {
    if (!connected.value) timedOut.value = true;
  }, 5000);
}

async function mintPreviewToken(): Promise<{ token: string; expiresAt?: number } | null> {
  try {
    const res = await apiFetch<{ data: { token: string; expires_at?: number } }>(
      "/api/auth/preview-token",
      {
        method: "POST",
        body: JSON.stringify(activeSite.value ? { siteId: activeSite.value.id } : {}),
      }
    );
    return { token: res.data.token, expiresAt: res.data.expires_at };
  } catch {
    return null;
  }
}

function teardownHost() {
  clearTimers();
  hostHandle?.destroy();
  hostHandle = null;
}

function setupHost() {
  teardownHost();
  if (!activeOrigin.value) return;

  if (activeOrigin.value === flatbaseOrigin) {
    errorBanner.value =
      "Preview URL must be on a different origin than Flatbase Studio to isolate sessions safely.";
    return;
  }
  errorBanner.value = null;

  hostHandle = createVisualEditorHost({
    getIframe: () => iframeRef.value,
    allowedOrigins: allowedOrigins.value,
    initialMode: mode.value,
    siteId: activeSite.value?.id,
    getPreviewToken: () => mintPreviewToken(),
    onReady: ({ path, dir }) => {
      connected.value = true;
      timedOut.value = false;
      if (handshakeTimer) {
        clearTimeout(handshakeTimer);
        handshakeTimer = null;
      }
      currentPath.value = path;
      if (!activeLocaleCode.value) {
        pageDir.value = dir;
      }
      // Silently refresh preview token every 12 minutes (before 15-min TTL)
      if (!tokenRefreshTimer) {
        tokenRefreshTimer = setInterval(async () => {
          const fresh = await mintPreviewToken();
          if (fresh?.token && hostHandle) {
            hostHandle.sendToken(fresh.token, fresh.expiresAt);
          }
        }, 12 * 60_000);
      }
    },
    onNavigate: ({ path, dir }) => {
      currentPath.value = path;
      if (!activeLocaleCode.value) {
        pageDir.value = dir;
      }
    },
    onEdit: (target) => {
      creatingNewPage.value = false;
      void openTargetInDrawer(target);
    },
  });

  startHandshakeTimer();
}

async function loadPagesForSite(site: VisualEditorSiteConfig | null) {
  pagesList.value = [];
  if (!site?.pages?.collection) return;
  try {
    const res = await apiFetch<{ data: Record<string, unknown>[] }>(
      `/api/items/${encodeURIComponent(site.pages.collection)}?limit=100`
    );
    pagesList.value = res.data ?? [];
  } catch {
    pagesList.value = [];
  }
}

function buildUrlForPathAndLocale(pathStr: string, locale?: VisualEditorLocale | null): string {
  const base = activeSite.value?.previewUrl || activeUrl.value;
  if (!base) return "";
  try {
    const u = new URL(base);
    let cleanPath = pathStr.startsWith("/") ? pathStr : `/${pathStr}`;
    if (locale) {
      if (locale.mode === "pathPrefix") {
        // Strip existing locale prefix if present
        for (const loc of activeSite.value?.locales ?? []) {
          if (cleanPath === `/${loc.code}` || cleanPath.startsWith(`/${loc.code}/`)) {
            cleanPath = cleanPath.slice(loc.code.length + 1) || "/";
            break;
          }
        }
        cleanPath = `/${locale.code}${cleanPath === "/" ? "" : cleanPath}`;
      } else {
        u.searchParams.set(locale.param || "lang", locale.code);
      }
    }
    u.pathname = cleanPath;
    return u.toString();
  } catch {
    return base;
  }
}

function navigateToPagePath(pathStr: string) {
  const loc = activeSite.value?.locales?.find((l) => l.code === activeLocaleCode.value) ?? null;
  const nextUrl = buildUrlForPathAndLocale(pathStr, loc);
  if (nextUrl) {
    activeUrl.value = nextUrl;
    urlInput.value = nextUrl;
  }
}

function switchLocale(code: string) {
  activeLocaleCode.value = code;
  const loc = activeSite.value?.locales?.find((l) => l.code === code) ?? null;
  pageDir.value = loc?.dir ?? "ltr";
  navigateToPagePath(currentPath.value.split("?")[0] || "/");
}

async function openTargetInDrawer(target: VisualEditTarget) {
  errorBanner.value = null;
  if (!schemaStore.state.snapshot) {
    await schemaStore.fetchSchema();
  }
  const col = schemaStore.getCollection(target.collection);
  if (!col || col.isSystem) {
    errorBanner.value = `Collection "${target.collection}" is not available or you do not have access.`;
    return;
  }

  try {
    const res = await apiFetch<{ data: Record<string, unknown> }>(
      `/api/items/${encodeURIComponent(col.collection)}/${encodeURIComponent(target.item)}`
    );
    activeTarget.value = target;
    drawerCollection.value = col;
    drawerItem.value = res.data;
    drawerVisibleFields.value = target.fields && target.fields.length > 0 ? target.fields : null;
    drawerTitle.value = target.label ?? null;
    drawerOpen.value = true;
  } catch (err) {
    errorBanner.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : `Failed to load ${target.collection} #${target.item}.`;
  }
}

async function openQuickDrawer(qd: VisualEditorQuickDrawer) {
  creatingNewPage.value = false;
  let itemId = qd.item;
  if (!itemId && currentPageRecord.value && activeSite.value?.pages) {
    const col = schemaStore.getCollection(activeSite.value.pages.collection);
    const pk = col?.primaryKey ?? "id";
    if (currentPageRecord.value[pk] !== undefined && currentPageRecord.value[pk] !== null) {
      itemId = String(currentPageRecord.value[pk]);
    }
  }
  if (!itemId) {
    errorBanner.value = `No matching record found for "${qd.label}" on this path.`;
    return;
  }
  await openTargetInDrawer({
    collection: qd.collection,
    item: itemId,
    fields: qd.fields,
    label: qd.label,
  });
}

async function openNewPageDrawer() {
  const pagesCfg = activeSite.value?.pages;
  if (!pagesCfg) return;
  if (!schemaStore.state.snapshot) {
    await schemaStore.fetchSchema();
  }
  const col = schemaStore.getCollection(pagesCfg.collection);
  if (!col) {
    errorBanner.value = `Pages collection "${pagesCfg.collection}" not found.`;
    return;
  }
  creatingNewPage.value = true;
  activeTarget.value = null;
  drawerCollection.value = col;
  drawerItem.value = null;
  drawerVisibleFields.value = null;
  drawerTitle.value = `New Page (${pagesCfg.collection})`;
  drawerOpen.value = true;
}

async function publishCurrentPage() {
  const pagesCfg = activeSite.value?.pages;
  if (!pagesCfg?.statusField || !currentPageRecord.value || publishing.value) return;
  const col = schemaStore.getCollection(pagesCfg.collection);
  const pk = col?.primaryKey ?? "id";
  const id = currentPageRecord.value[pk];
  if (id === undefined || id === null) return;

  publishing.value = true;
  errorBanner.value = null;
  try {
    await apiFetch(`/api/items/${encodeURIComponent(pagesCfg.collection)}/${encodeURIComponent(String(id))}`, {
      method: "PATCH",
      body: JSON.stringify({ [pagesCfg.statusField]: "published" }),
    });
    await loadPagesForSite(activeSite.value);
    hostHandle?.notifySaved({
      collection: pagesCfg.collection,
      item: String(id),
      fields: [pagesCfg.statusField],
    });
  } catch (err) {
    errorBanner.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to publish page.";
  } finally {
    publishing.value = false;
  }
}

async function handleDrawerSaved(savedRecord?: Record<string, unknown>) {
  if (creatingNewPage.value && activeSite.value?.pages && savedRecord) {
    creatingNewPage.value = false;
    await loadPagesForSite(activeSite.value);
    const nextPath = savedRecord[activeSite.value.pages.pathField];
    if (typeof nextPath === "string" && nextPath.trim()) {
      navigateToPagePath(nextPath.trim());
    }
    return;
  }
  if (activeTarget.value && hostHandle) {
    hostHandle.notifySaved({
      collection: activeTarget.value.collection,
      item: activeTarget.value.item,
      fields: activeTarget.value.fields,
    });
    if (activeSite.value?.pages?.collection === activeTarget.value.collection) {
      await loadPagesForSite(activeSite.value);
    }
  }
}

function selectSite(siteId: string) {
  selectedSiteId.value = siteId;
  const site = sites.value.find((s) => s.id === siteId);
  if (!site) return;
  activeLocaleCode.value = site.locales?.[0]?.code ?? "";
  pageDir.value = site.locales?.[0]?.dir ?? "ltr";
  activeUrl.value = site.previewUrl;
  urlInput.value = site.previewUrl;
  void loadPagesForSite(site);
  router.replace({
    name: isClientMode.value ? "client-visual-editor" : "visual-editor",
    params: { siteId: site.id },
  });
}

function toggleMode(nextMode: VisualEditMode) {
  mode.value = nextMode;
  hostHandle?.setMode(nextMode);
}

function loadUrl() {
  const trimmed = urlInput.value.trim();
  if (!trimmed) return;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      errorBanner.value = "Preview URL must start with http:// or https://";
      return;
    }
    activeUrl.value = parsed.toString();
    router.replace({ query: { ...route.query, url: activeUrl.value } });
  } catch {
    errorBanner.value = "Enter a valid preview URL (e.g. http://localhost:3000 or https://example.com).";
  }
}

function reloadIframe() {
  if (!iframeRef.value || !activeUrl.value) return;
  startHandshakeTimer();
  iframeRef.value.src = activeUrl.value;
}

async function copyCspSnippet() {
  try {
    await navigator.clipboard.writeText(cspSnippet.value);
    copiedHeader.value = true;
    setTimeout(() => (copiedHeader.value = false), 2000);
  } catch {
    // ignore clipboard failures
  }
}

watch(activeUrl, () => {
  setupHost();
});

onMounted(async () => {
  await Promise.all([
    schemaStore.state.snapshot ? Promise.resolve() : schemaStore.fetchSchema(),
    apiFetch<{ data: VisualEditorSiteConfig[] }>("/api/preview/sites")
      .then((res) => {
        sites.value = res.data ?? [];
      })
      .catch(() => {
        sites.value = [];
      }),
  ]);

  if (!activeUrl.value && sites.value.length > 0) {
    const targetSite =
      sites.value.find((s) => s.id === selectedSiteId.value) ?? sites.value[0]!;
    selectedSiteId.value = targetSite.id;
    activeLocaleCode.value = targetSite.locales?.[0]?.code ?? "";
    pageDir.value = targetSite.locales?.[0]?.dir ?? "ltr";
    activeUrl.value = targetSite.previewUrl;
    urlInput.value = targetSite.previewUrl;
    await loadPagesForSite(targetSite);
  } else if (activeSite.value) {
    await loadPagesForSite(activeSite.value);
  }

  if (activeUrl.value) {
    setupHost();
  }
});

onUnmounted(() => {
  teardownHost();
});
</script>

<template>
  <div class="flex h-screen w-screen flex-col bg-surface text-ink">
    <!-- Top Bar -->
    <header class="flex h-14 shrink-0 items-center justify-between gap-2 bg-raised px-4">
      <div class="flex min-w-0 items-center gap-2.5">
        <button
          v-if="!isClientMode"
          type="button"
          class="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted transition-colors hover:bg-active hover:text-ink cursor-pointer"
          title="Back to Studio"
          @click="router.push('/')"
        >
          <ArrowLeft class="h-4 w-4" />
        </button>

        <div class="flex items-center gap-2">
          <YunusMark class="h-6 w-6 shrink-0" />
          <select
            v-if="sites.length > 1"
            :value="selectedSiteId"
            class="h-8 rounded-[8px] bg-subtle px-2 text-xs font-semibold text-ink focus:outline-none"
            @change="(e) => selectSite((e.target as HTMLSelectElement).value)"
          >
            <option v-for="s in sites" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <span v-else class="hidden text-sm font-semibold tracking-tight sm:inline">
            {{ activeSite?.name || "Visual Editor" }}
          </span>
        </div>

        <!-- Page Switcher (when site.pages configured) -->
        <div v-if="activeSite?.pages" class="flex items-center gap-1.5">
          <select
            :value="currentPath.split('?')[0] || '/'"
            class="h-8 max-w-[200px] rounded-[8px] bg-subtle px-2.5 font-mono text-[11px] text-ink focus:outline-none"
            @change="(e) => navigateToPagePath((e.target as HTMLSelectElement).value)"
          >
            <option
              v-for="row in pagesList"
              :key="String(row[activeSite.pages.pathField])"
              :value="String(row[activeSite.pages.pathField] ?? '/')"
            >
              {{
                activeSite.pages.titleField && row[activeSite.pages.titleField]
                  ? `${String(row[activeSite.pages.titleField])} (${String(row[activeSite.pages.pathField])})`
                  : String(row[activeSite.pages.pathField] ?? "/")
              }}
            </option>
          </select>
          <Button size="sm" variant="outline" title="Create new page" @click="openNewPageDrawer">
            <Plus class="h-3.5 w-3.5" />
          </Button>
        </div>

        <span
          v-else
          class="inline-flex items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 font-mono text-[11px] text-muted"
        >
          <span
            :class="[
              'h-1.5 w-1.5 rounded-full',
              connected ? 'bg-positive-ink' : activeUrl ? 'bg-accent animate-pulse' : 'bg-faint',
            ]"
          />
          <span>{{ connected ? currentPath : activeUrl ? "Connecting..." : "No site loaded" }}</span>
        </span>
      </div>

      <!-- Center: Quick Drawers OR ad-hoc URL input -->
      <div
        v-if="activeSite?.quickDrawers && activeSite.quickDrawers.length > 0"
        class="hidden items-center gap-1.5 lg:flex"
      >
        <button
          v-for="qd in activeSite.quickDrawers"
          :key="qd.label"
          type="button"
          class="inline-flex h-7 items-center gap-1.5 rounded-[8px] bg-subtle px-2.5 text-xs font-medium text-muted transition-colors hover:bg-active hover:text-ink cursor-pointer"
          @click="openQuickDrawer(qd)"
        >
          <SlidersHorizontal class="h-3 w-3" />
          <span>{{ qd.label }}</span>
        </button>
      </div>

      <form
        v-else-if="!isClientMode"
        class="hidden max-w-sm flex-1 items-center gap-1.5 md:flex"
        @submit.prevent="loadUrl"
      >
        <Input
          v-model="urlInput"
          placeholder="https://your-site.com or http://localhost:3000"
          class="h-8 text-xs font-mono"
        />
        <Button type="submit" size="sm" variant="outline">Load</Button>
      </form>

      <!-- Right Controls: Locale + Publish + Edit/Browse + Viewport + Reload -->
      <div class="flex items-center gap-2">
        <!-- Locale Switcher -->
        <div
          v-if="activeSite?.locales && activeSite.locales.length > 0"
          class="hidden items-center gap-1 rounded-[10px] bg-subtle px-2 py-0.5 sm:inline-flex"
        >
          <Globe class="h-3.5 w-3.5 text-muted" />
          <select
            :value="activeLocaleCode"
            class="h-7 bg-transparent text-xs font-medium text-ink focus:outline-none"
            @change="(e) => switchLocale((e.target as HTMLSelectElement).value)"
          >
            <option v-for="loc in activeSite.locales" :key="loc.code" :value="loc.code">
              {{ loc.label }}
            </option>
          </select>
        </div>

        <!-- 1-Click Publish -->
        <Button
          v-if="isCurrentPageDraft"
          size="sm"
          :disabled="publishing"
          @click="publishCurrentPage"
        >
          <Send class="mr-1 h-3 w-3" />
          {{ publishing ? "Publishing..." : "Publish" }}
        </Button>

        <!-- Edit / Browse toggle -->
        <div class="inline-flex rounded-[10px] bg-subtle p-0.5">
          <button
            type="button"
            :class="[
              'inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-xs font-medium transition-colors cursor-pointer',
              mode === 'edit' ? 'bg-raised text-ink shadow-xs' : 'text-muted hover:text-ink',
            ]"
            @click="toggleMode('edit')"
          >
            <MousePointerClick class="h-3.5 w-3.5" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            :class="[
              'inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-xs font-medium transition-colors cursor-pointer',
              mode === 'browse' ? 'bg-raised text-ink shadow-xs' : 'text-muted hover:text-ink',
            ]"
            @click="toggleMode('browse')"
          >
            <Pointer class="h-3.5 w-3.5" />
            <span>Browse</span>
          </button>
        </div>

        <!-- Viewport Switcher -->
        <div class="hidden items-center rounded-[10px] bg-subtle p-0.5 sm:inline-flex">
          <button
            type="button"
            title="Desktop"
            :class="[
              'inline-flex h-7 w-7 items-center justify-center rounded-[8px] transition-colors cursor-pointer',
              viewport === 'desktop' ? 'bg-raised text-ink shadow-xs' : 'text-muted hover:text-ink',
            ]"
            @click="viewport = 'desktop'"
          >
            <Laptop class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Tablet (768px)"
            :class="[
              'inline-flex h-7 w-7 items-center justify-center rounded-[8px] transition-colors cursor-pointer',
              viewport === 'tablet' ? 'bg-raised text-ink shadow-xs' : 'text-muted hover:text-ink',
            ]"
            @click="viewport = 'tablet'"
          >
            <Tablet class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Mobile (390px)"
            :class="[
              'inline-flex h-7 w-7 items-center justify-center rounded-[8px] transition-colors cursor-pointer',
              viewport === 'mobile' ? 'bg-raised text-ink shadow-xs' : 'text-muted hover:text-ink',
            ]"
            @click="viewport = 'mobile'"
          >
            <Smartphone class="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          v-if="activeUrl"
          type="button"
          title="Reload preview"
          class="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted transition-colors hover:bg-active hover:text-ink cursor-pointer"
          @click="reloadIframe"
        >
          <RefreshCw class="h-3.5 w-3.5" />
        </button>

        <a
          v-if="activeUrl"
          :href="activeUrl"
          target="_blank"
          rel="noopener noreferrer"
          title="Open live site in new tab"
          class="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-muted transition-colors hover:bg-active hover:text-ink"
        >
          <ExternalLink class="h-3.5 w-3.5" />
        </a>
      </div>
    </header>

    <!-- Error / Handshake Timeout Banner -->
    <div
      v-if="errorBanner"
      class="flex items-center justify-between gap-3 bg-negative-bg px-4 py-2 text-xs text-negative-ink"
    >
      <span>{{ errorBanner }}</span>
      <button type="button" class="font-medium underline cursor-pointer" @click="errorBanner = null">
        Dismiss
      </button>
    </div>

    <div
      v-else-if="timedOut && !connected && activeUrl"
      class="flex flex-wrap items-center justify-between gap-3 bg-subtle px-4 py-2.5 text-xs text-muted"
    >
      <div class="flex items-center gap-2">
        <AlertTriangle class="h-4 w-4 shrink-0 text-accent" />
        <span>
          Waiting for <code class="font-mono text-ink">@flatbase/visual-editing</code> handshake.
          Ensure your site calls <code class="font-mono text-ink">apply({ flatbaseUrl: "{{ flatbaseOrigin }}" })</code>
          and sends:
          <code class="ml-1 rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink">{{ cspSnippet }}</code>
        </span>
      </div>
      <Button size="sm" variant="outline" @click="copyCspSnippet">
        <Check v-if="copiedHeader" class="mr-1 h-3 w-3" />
        <Copy v-else class="mr-1 h-3 w-3" />
        {{ copiedHeader ? "Copied" : "Copy CSP Header" }}
      </Button>
    </div>

    <!-- Preview Stage -->
    <main class="relative flex flex-1 items-center justify-center overflow-auto bg-canvas p-0">
      <div
        v-if="!activeUrl"
        class="mx-4 max-w-md rounded-[16px] bg-raised p-6 text-center shadow-sm"
      >
        <div class="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-[12px] bg-subtle">
          <MousePointerClick class="h-5 w-5 text-accent" />
        </div>
        <h1 class="text-base font-semibold tracking-tight text-ink">Open a site in Visual Editor</h1>
        <p class="mt-1.5 text-xs leading-relaxed text-muted">
          Enter any frontend URL running <code class="font-mono text-ink">@flatbase/visual-editing</code>
          or configure sites in <strong>Settings → Visual Editor</strong>.
        </p>
        <form class="mt-4 flex items-center gap-2" @submit.prevent="loadUrl">
          <Input
            v-model="urlInput"
            placeholder="http://localhost:3000"
            class="text-xs font-mono"
          />
          <Button type="submit" size="sm">Open</Button>
        </form>
      </div>

      <iframe
        v-else
        ref="iframeRef"
        :src="activeUrl"
        title="Flatbase Visual Editor Preview"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
        :class="[
          'bg-white transition-all duration-200',
          viewport === 'desktop' ? 'h-full w-full' : `my-4 h-[calc(100%-2rem)] ${frameWidthClass}`,
        ]"
      />
    </main>

    <!-- Scoped ItemDrawer (auto-docks left for RTL pages) -->
    <ItemDrawer
      v-if="drawerCollection"
      :open="drawerOpen"
      :collection="drawerCollection"
      :item="drawerItem"
      :visible-fields="drawerVisibleFields"
      :title-override="drawerTitle"
      :drawer-side="pageDir === 'rtl' ? 'left' : 'right'"
      :dim-overlay="false"
      @update:open="(val) => (drawerOpen = val)"
      @saved="handleDrawerSaved"
    />
  </div>
</template>
