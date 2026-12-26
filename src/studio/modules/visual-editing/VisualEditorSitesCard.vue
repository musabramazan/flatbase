<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { Check, Copy, ExternalLink, MousePointerClick, Plus, Trash2 } from "lucide-vue-next";
import type { VisualEditorSiteConfig } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";

const router = useRouter();
const flatbaseOrigin = window.location.origin;

const sites = ref<VisualEditorSiteConfig[]>([]);
const loading = ref(false);
const saving = ref(false);
const errorMessage = ref<string | null>(null);
const copiedCsp = ref(false);
const showAddForm = ref(false);

const draft = reactive({
  id: "",
  name: "",
  previewUrl: "",
  allowedOrigins: "",
  pagesCollection: "",
  pagesPathField: "path",
  pagesTitleField: "title",
  pagesStatusField: "status",
});

async function loadSites() {
  loading.value = true;
  errorMessage.value = null;
  try {
    const res = await apiFetch<{ data: VisualEditorSiteConfig[] }>("/api/preview/sites");
    sites.value = res.data ?? [];
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to load Visual Editor sites.";
  } finally {
    loading.value = false;
  }
}

async function persistSites(nextSites: VisualEditorSiteConfig[]) {
  saving.value = true;
  errorMessage.value = null;
  try {
    const res = await apiFetch<{ data: VisualEditorSiteConfig[] }>("/api/preview/sites", {
      method: "PUT",
      body: JSON.stringify({ sites: nextSites }),
    });
    sites.value = res.data ?? [];
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to save Visual Editor sites.";
  } finally {
    saving.value = false;
  }
}

async function addSite() {
  const previewUrl = draft.previewUrl.trim();
  const id =
    draft.id.trim() ||
    draft.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  if (!id || !draft.name.trim() || !previewUrl) {
    errorMessage.value = "Site name, ID, and Preview URL are required.";
    return;
  }

  let parsedOrigin = "";
  try {
    parsedOrigin = new URL(previewUrl).origin;
  } catch {
    errorMessage.value = "Preview URL must be a valid http:// or https:// URL.";
    return;
  }

  const origins = draft.allowedOrigins
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (origins.length === 0) origins.push(parsedOrigin);

  const nextSite: VisualEditorSiteConfig = {
    id,
    name: draft.name.trim(),
    previewUrl,
    allowedOrigins: Array.from(new Set(origins)),
    ...(draft.pagesCollection.trim()
      ? {
          pages: {
            collection: draft.pagesCollection.trim(),
            pathField: draft.pagesPathField.trim() || "path",
            ...(draft.pagesTitleField.trim() ? { titleField: draft.pagesTitleField.trim() } : {}),
            ...(draft.pagesStatusField.trim() ? { statusField: draft.pagesStatusField.trim() } : {}),
          },
        }
      : {}),
  };

  await persistSites([...sites.value, nextSite]);
  if (!errorMessage.value) {
    draft.id = "";
    draft.name = "";
    draft.previewUrl = "";
    draft.allowedOrigins = "";
    draft.pagesCollection = "";
    showAddForm.value = false;
  }
}

async function removeSite(id: string) {
  await persistSites(sites.value.filter((s) => s.id !== id));
}

async function copyCsp() {
  try {
    await navigator.clipboard.writeText(
      `Content-Security-Policy: frame-ancestors ${flatbaseOrigin}`
    );
    copiedCsp.value = true;
    setTimeout(() => (copiedCsp.value = false), 2000);
  } catch {
    // ignore clipboard errors
  }
}

onMounted(() => {
  void loadSites();
});
</script>

<template>
  <section class="rounded-[16px] bg-raised p-5 space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div class="flex items-center gap-2">
          <MousePointerClick class="h-4 w-4 text-accent" />
          <h2 class="text-sm font-semibold text-ink">Visual Editor Sites</h2>
        </div>
        <p class="mt-1 text-xs text-muted">
          Register external frontends running <code class="font-mono text-ink">@flatbase/visual-editing</code>
          for click-to-edit client handoff (<code class="font-mono text-ink">/edit/:siteId</code>).
        </p>
      </div>
      <Button size="sm" variant="outline" @click="showAddForm = !showAddForm">
        <Plus class="mr-1 h-3.5 w-3.5" />
        Add Site
      </Button>
    </div>

    <div
      v-if="errorMessage"
      class="rounded-[8px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
    >
      {{ errorMessage }}
    </div>

    <!-- Required CSP header helper -->
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-subtle px-3 py-2 text-xs">
      <div class="min-w-0 truncate text-muted">
        Required on client site:
        <code class="ml-1 font-mono text-[11px] text-ink">
          Content-Security-Policy: frame-ancestors {{ flatbaseOrigin }}
        </code>
      </div>
      <Button size="sm" variant="outline" @click="copyCsp">
        <Check v-if="copiedCsp" class="mr-1 h-3 w-3" />
        <Copy v-else class="mr-1 h-3 w-3" />
        {{ copiedCsp ? "Copied" : "Copy" }}
      </Button>
    </div>

    <!-- Add Site Form -->
    <form
      v-if="showAddForm"
      class="space-y-3 rounded-[12px] bg-subtle p-4"
      @submit.prevent="addSite"
    >
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1">
          <Label>Site Name</Label>
          <Input v-model="draft.name" placeholder="Draftwrap Marketing" />
        </div>
        <div class="space-y-1">
          <Label>Site ID (slug)</Label>
          <Input v-model="draft.id" placeholder="draftwrap-landing" class="font-mono text-xs" />
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1">
          <Label>Preview URL</Label>
          <Input v-model="draft.previewUrl" placeholder="https://draftwrap.com" class="font-mono text-xs" />
        </div>
        <div class="space-y-1">
          <Label>Allowed Origins (comma-separated)</Label>
          <Input
            v-model="draft.allowedOrigins"
            placeholder="https://draftwrap.com, http://localhost:3000"
            class="font-mono text-xs"
          />
        </div>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="space-y-1">
          <Label>Pages Collection (optional)</Label>
          <Input v-model="draft.pagesCollection" placeholder="pages" class="font-mono text-xs" />
        </div>
        <div class="space-y-1">
          <Label>Path Field</Label>
          <Input v-model="draft.pagesPathField" placeholder="path" class="font-mono text-xs" />
        </div>
        <div class="space-y-1">
          <Label>Status Field</Label>
          <Input v-model="draft.pagesStatusField" placeholder="status" class="font-mono text-xs" />
        </div>
      </div>

      <div class="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" @click="showAddForm = false">
          Cancel
        </Button>
        <Button type="submit" size="sm" :disabled="saving">
          {{ saving ? "Saving..." : "Save Site" }}
        </Button>
      </div>
    </form>

    <!-- Configured Sites List -->
    <div v-if="loading" class="text-xs text-muted">Loading sites...</div>
    <div v-else-if="sites.length === 0" class="text-xs text-muted">
      No Visual Editor sites configured yet.
    </div>
    <div v-else class="space-y-2">
      <div
        v-for="site in sites"
        :key="site.id"
        class="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-subtle px-3.5 py-2.5"
      >
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="text-xs font-semibold text-ink">{{ site.name }}</span>
            <code class="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-muted">
              /edit/{{ site.id }}
            </code>
          </div>
          <p class="mt-0.5 truncate font-mono text-[11px] text-muted">{{ site.previewUrl }}</p>
        </div>
        <div class="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            @click="router.push({ name: 'client-visual-editor', params: { siteId: site.id } })"
          >
            <ExternalLink class="mr-1 h-3 w-3" />
            Open Editor
          </Button>
          <Button
            size="sm"
            variant="outline"
            :disabled="saving"
            title="Remove site"
            @click="removeSite(site.id)"
          >
            <Trash2 class="h-3.5 w-3.5 text-negative-ink" />
          </Button>
        </div>
      </div>
    </div>
  </section>
</template>
