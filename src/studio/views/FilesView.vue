<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderPlus,
  LayoutGrid,
  List,
  Trash2,
  UploadCloud,
} from "lucide-vue-next";
import type { CmsFile } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useFolderStore } from "@/stores/folders";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import SearchInput from "@/components/ui/SearchInput.vue";
import SegmentedControl from "@/components/ui/SegmentedControl.vue";
import Select from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Textarea from "@/components/ui/Textarea.vue";

const route = useRoute();
const router = useRouter();
const folderStore = useFolderStore();

const files = ref<CmsFile[]>([]);
const totalCount = ref(0);
const loading = ref(false);
const error = ref<string | null>(null);

const selectedType = ref<"all" | "image" | "document" | "other">("all");
const search = ref("");
const viewMode = ref<"grid" | "list">("grid");

const dragActive = ref(false);
let dragDepth = 0;
const uploading = ref(false);
const uploadProgress = ref<string | null>(null);
const uploadInputRef = ref<HTMLInputElement | null>(null);

const newFolderOpen = ref(false);
const newFolderName = ref("");
const creatingFolder = ref(false);

const selectedFile = ref<CmsFile | null>(null);
const inspectorOpen = ref(false);
const editForm = reactive({
  title: "",
  description: "",
  folder: "" as string | null,
  tagsCsv: "",
  visibility: "public" as "public" | "private",
});
const savingMeta = ref(false);
const deleteDialogOpen = ref(false);
const deletingFile = ref(false);
const copiedUrl = ref(false);
const copyingSignedUrl = ref(false);
const copiedSignedUrl = ref(false);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

const selectedFolder = computed(() =>
  typeof route.query.folder === "string" && route.query.folder ? route.query.folder : "all"
);

const totalBytes = computed(() => files.value.reduce((acc, f) => acc + (f.filesize || 0), 0));

const folderOptions = computed(() =>
  folderStore.state.folders.map((f) => ({ label: f.name, value: f.id }))
);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(raw: string): string {
  if (!raw) return "";
  return raw.replace("T", " ").slice(0, 16);
}

async function fetchFiles() {
  loading.value = true;
  error.value = null;
  try {
    const params = new URLSearchParams();
    params.set("limit", "100");
    if (selectedFolder.value !== "all") {
      params.set("folder", selectedFolder.value);
    }
    if (selectedType.value !== "all") {
      params.set("type", selectedType.value);
    }
    if (search.value.trim()) {
      params.set("search", search.value.trim());
    }
    const res = await apiFetch<{ data: CmsFile[]; meta: { total_count: number } }>(
      `/api/files?${params.toString()}`
    );
    files.value = res.data;
    totalCount.value = res.meta.total_count;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load files.";
  } finally {
    loading.value = false;
  }
}

watch(
  selectedFolder,
  () => {
    fetchFiles();
  },
  { immediate: true }
);

function onWindowDragEnter(e: DragEvent) {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
    dragDepth += 1;
    dragActive.value = true;
  }
}

function onWindowDragOver(e: DragEvent) {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
  }
}

function onWindowDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dragActive.value = false;
  }
}

function onWindowDrop(e: DragEvent) {
  dragDepth = 0;
  dragActive.value = false;
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    e.preventDefault();
    uploadFileList(e.dataTransfer.files);
  }
}

onMounted(() => {
  folderStore.fetchFolders().catch(() => {});
  window.addEventListener("dragenter", onWindowDragEnter);
  window.addEventListener("dragover", onWindowDragOver);
  window.addEventListener("dragleave", onWindowDragLeave);
  window.addEventListener("drop", onWindowDrop);
});

onUnmounted(() => {
  window.removeEventListener("dragenter", onWindowDragEnter);
  window.removeEventListener("dragover", onWindowDragOver);
  window.removeEventListener("dragleave", onWindowDragLeave);
  window.removeEventListener("drop", onWindowDrop);
});

function selectFolder(id: string) {
  router.push({ name: "files", query: id === "all" ? {} : { folder: id } });
}

function selectType(t: "all" | "image" | "document" | "other") {
  selectedType.value = t;
  fetchFiles();
}

function onSearchInput(val: string) {
  search.value = val;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    fetchFiles();
  }, 220);
}

async function uploadFileList(list: FileList | File[]) {
  const items = Array.from(list);
  if (items.length === 0) return;

  uploading.value = true;
  error.value = null;
  try {
    for (let i = 0; i < items.length; i++) {
      const file = items[i]!;
      uploadProgress.value = `Uploading ${i + 1} of ${items.length}: ${file.name}`;
      const fd = new FormData();
      fd.append("file", file);
      if (selectedFolder.value !== "all" && selectedFolder.value !== "root") {
        fd.append("folder", selectedFolder.value);
      }
      await apiFetch("/api/files", {
        method: "POST",
        body: fd,
      });
    }
    await fetchFiles();
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Upload failed.";
  } finally {
    uploading.value = false;
    uploadProgress.value = null;
  }
}

function onFileInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    uploadFileList(input.files);
    input.value = "";
  }
}

async function handleCreateFolder() {
  if (!newFolderName.value.trim() || creatingFolder.value) return;
  creatingFolder.value = true;
  try {
    const created = await folderStore.createFolder(newFolderName.value.trim());
    newFolderName.value = "";
    newFolderOpen.value = false;
    selectFolder(created.id);
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to create folder.";
  } finally {
    creatingFolder.value = false;
  }
}

function openInspector(file: CmsFile) {
  selectedFile.value = file;
  editForm.title = file.title ?? "";
  editForm.description = file.description ?? "";
  editForm.folder = file.folder ?? null;
  editForm.tagsCsv = file.tags.join(", ");
  editForm.visibility = file.visibility ?? "public";
  deleteDialogOpen.value = false;
  copiedUrl.value = false;
  copiedSignedUrl.value = false;
  inspectorOpen.value = true;
}

async function copySignedAssetUrl() {
  if (!selectedFile.value || copyingSignedUrl.value) return;
  copyingSignedUrl.value = true;
  try {
    const res = await apiFetch<{ data: { url: string } }>(
      `/api/files/${selectedFile.value.id}/sign`,
      { method: "POST", body: JSON.stringify({ expires_in: 300 }) }
    );
    await navigator.clipboard.writeText(`${window.location.origin}${res.data.url}`);
    copiedSignedUrl.value = true;
    setTimeout(() => {
      copiedSignedUrl.value = false;
    }, 1800);
  } finally {
    copyingSignedUrl.value = false;
  }
}

async function saveFileMeta() {
  if (!selectedFile.value || savingMeta.value) return;
  savingMeta.value = true;
  try {
    const tags = editForm.tagsCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiFetch<{ data: CmsFile }>(`/api/files/${selectedFile.value.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: editForm.title.trim() || null,
        description: editForm.description.trim() || null,
        folder: editForm.folder || null,
        visibility: editForm.visibility,
        tags,
      }),
    });
    selectedFile.value = res.data;
    await fetchFiles();
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to update file.";
  } finally {
    savingMeta.value = false;
  }
}

async function deleteSelectedFile() {
  if (!selectedFile.value || deletingFile.value) return;
  deletingFile.value = true;
  try {
    await apiFetch(`/api/files/${selectedFile.value.id}`, { method: "DELETE" });
    deleteDialogOpen.value = false;
    inspectorOpen.value = false;
    selectedFile.value = null;
    await fetchFiles();
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to delete file.";
  } finally {
    deletingFile.value = false;
  }
}

async function copyAssetUrl(urlPath: string) {
  const full = `${window.location.origin}${urlPath}`;
  await navigator.clipboard.writeText(full);
  copiedUrl.value = true;
  setTimeout(() => {
    copiedUrl.value = false;
  }, 1400);
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Full-Window Drag-Over Overlay -->
    <div
      v-if="dragActive"
      class="fixed inset-4 z-50 flex flex-col items-center justify-center rounded-[10px] border-2 border-dashed border-accent bg-accent-soft backdrop-blur-xs"
    >
      <UploadCloud class="h-10 w-10 text-accent" />
      <p class="mt-2.5 text-sm font-semibold text-ink">Drop files to upload to Cloudflare R2</p>
      <p class="mt-0.5 text-xs text-muted">Up to 25 MB per file</p>
    </div>

    <!-- Header -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">File Library</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          <span class="tabular-nums">{{ totalCount }}</span> assets in R2 ·
          <span class="tabular-nums">{{ formatBytes(totalBytes) }}</span> loaded
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Button variant="outline" size="md" @click="newFolderOpen = true">
          <FolderPlus class="h-3.5 w-3.5" />
          <span>New Folder</span>
        </Button>

        <input
          ref="uploadInputRef"
          type="file"
          multiple
          class="hidden"
          @change="onFileInputChange"
        />
        <Button size="md" :disabled="uploading" @click="uploadInputRef?.click()">
          <UploadCloud class="h-3.5 w-3.5" />
          <span>{{ uploading ? "Uploading..." : "Upload Files" }}</span>
        </Button>
      </div>
    </div>

    <div
      v-if="uploadProgress"
      class="rounded-[6px] border border-accent-border bg-accent-soft px-4 py-2 text-xs font-medium text-accent-ink"
    >
      {{ uploadProgress }}
    </div>

    <div
      v-if="error"
      class="rounded-[6px] border border-negative-border bg-negative-bg px-4 py-2.5 text-xs text-negative-ink"
    >
      {{ error }}
    </div>

    <!-- Type & Search Toolbar (Desktop folders live in contextual sidebar) -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <!-- Mobile-only folder quick filter -->
        <Select
          aria-label="Filter by folder"
          class="w-40 text-xs lg:hidden"
          :model-value="selectedFolder"
          :options="[
            { label: 'All Files', value: 'all' },
            { label: 'Unfiled', value: 'root' },
            ...folderStore.state.folders.map((folder) => ({
              label: folder.name,
              value: folder.id,
            })),
          ]"
          @update:model-value="(val) => val && selectFolder(val)"
        />

        <!-- Type segmented pills -->
        <div class="inline-flex h-8 items-center rounded-[6px] border border-line bg-ground p-0.5 text-xs">
          <button
            v-for="t in (['all', 'image', 'document', 'other'] as const)"
            :key="t"
            type="button"
            @click="selectType(t)"
            :class="[
              'h-7 rounded-[4px] px-2.5 capitalize transition-colors cursor-pointer',
              selectedType === t
                ? 'bg-surface font-medium text-ink shadow-2xs'
                : 'text-muted hover:text-ink',
            ]"
          >
            {{ t === "all" ? "All" : `${t}s` }}
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <SearchInput
          :model-value="search"
          placeholder="Search files..."
          class="w-48"
          input-class="text-xs"
          @update:model-value="onSearchInput"
        />

        <SegmentedControl
          :model-value="viewMode"
          aria-label="Files view mode"
          :options="[
            { value: 'grid', icon: LayoutGrid, ariaLabel: 'Grid view', title: 'Grid view' },
            { value: 'list', icon: List, ariaLabel: 'List view', title: 'List view' },
          ]"
          @update:model-value="(val) => (viewMode = val as 'grid' | 'list')"
        />
      </div>
    </div>

    <!-- Loading Skeleton -->
    <div v-if="loading" class="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
      <div v-for="n in 8" :key="n" class="h-44 rounded-[10px] bg-raised/60" />
    </div>

    <!-- Empty State with Dropzone -->
    <Card
      v-else-if="files.length === 0"
      @click="uploadInputRef?.click()"
      class="flex cursor-pointer flex-col items-center justify-center border-dashed py-14 text-center hover:border-faint"
    >
      <UploadCloud class="h-8 w-8 text-control" />
      <p class="mt-3 text-sm font-medium text-ink">No files yet</p>
      <p class="mt-1 text-xs text-faint">
        Drop files anywhere or click to upload images, JSON, PDFs, or binaries into Cloudflare R2.
      </p>
      <Button size="md" class="mt-4" @click.stop="uploadInputRef?.click()">
        <UploadCloud class="h-3.5 w-3.5" />
        <span>Upload Files</span>
      </Button>
    </Card>

    <!-- Grid View -->
    <div
      v-else-if="viewMode === 'grid'"
      class="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4"
    >
      <button
        v-for="file in files"
        :key="file.id"
        type="button"
        @click="openInspector(file)"
        class="group flex flex-col overflow-hidden rounded-[10px] border border-line bg-surface text-left transition-colors hover:border-ink cursor-pointer"
      >
        <div class="flex h-36 w-full items-center justify-center overflow-hidden bg-ground">
          <img
            v-if="file.type.startsWith('image/')"
            :src="file.preview_url || file.url"
            :alt="file.title || file.filename_download"
            class="h-full w-full object-cover transition-transform duration-150 group-hover:scale-[1.03]"
          />
          <div v-else class="flex flex-col items-center gap-1.5 text-faint">
            <FileText class="h-8 w-8" />
            <span class="rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted">
              {{ file.type.split("/")[1] || "file" }}
            </span>
          </div>
        </div>

        <div class="space-y-1.5 p-3">
          <p class="truncate text-[13px] font-medium text-ink">
            {{ file.title || file.filename_download }}
          </p>
          <div class="flex items-center justify-between gap-2 text-[11px] text-faint">
            <Badge variant="outline" class="truncate font-mono text-[10px]">
              {{ file.type }}
            </Badge>
            <span class="shrink-0 tabular-nums">{{ formatBytes(file.filesize) }}</span>
          </div>
        </div>
      </button>
    </div>

    <!-- List View -->
    <div v-else class="border-t border-rule bg-surface">
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-[13px]">
          <thead>
            <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
              <th class="px-3 font-medium">Asset</th>
              <th class="px-3 font-medium">Type</th>
              <th class="px-3 text-right font-medium">Size</th>
              <th class="px-3 text-right font-medium">Uploaded</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-rule">
            <tr
              v-for="file in files"
              :key="file.id"
              @click="openInspector(file)"
              class="h-12 cursor-pointer transition-colors hover:bg-subtle"
            >
              <td class="px-3 py-1.5">
                <div class="flex items-center gap-3">
                  <img
                    v-if="file.type.startsWith('image/')"
                    :src="file.preview_url || file.url"
                    :alt="file.filename_download"
                    class="h-8 w-8 shrink-0 rounded-[4px] border border-line object-cover"
                  />
                  <div
                    v-else
                    class="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-line bg-ground text-faint"
                  >
                    <FileText class="h-4 w-4" />
                  </div>
                  <div class="min-w-0">
                    <p class="truncate font-medium text-ink">
                      {{ file.title || file.filename_download }}
                    </p>
                    <p class="truncate font-mono text-[11px] text-faint">
                      {{ file.filename_download }}
                    </p>
                  </div>
                </div>
              </td>
              <td class="px-3 font-mono text-xs text-muted">{{ file.type }}</td>
              <td class="whitespace-nowrap px-3 text-right font-mono text-xs tabular-nums text-muted">
                {{ formatBytes(file.filesize) }}
              </td>
              <td class="whitespace-nowrap px-3 text-right font-mono text-xs tabular-nums text-faint">
                {{ formatDate(file.uploaded_on) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- New Folder Dialog -->
    <Dialog
      :open="newFolderOpen"
      title="New Asset Folder"
      description="Group R2 files inside an organizational folder."
      @update:open="(val) => (newFolderOpen = val)"
    >
      <form class="space-y-4" @submit.prevent="handleCreateFolder">
        <div class="space-y-1.5">
          <Label>Folder name</Label>
          <Input v-model="newFolderName" placeholder="e.g. Blog Covers" autofocus />
        </div>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="newFolderOpen = false">Cancel</Button>
          <Button type="submit" :disabled="creatingFolder || !newFolderName.trim()">
            {{ creatingFolder ? "Creating..." : "Create Folder" }}
          </Button>
        </div>
      </form>
    </Dialog>

    <!-- File Metadata Inspector Sheet -->
    <Sheet
      :open="inspectorOpen"
      :title="selectedFile?.title || selectedFile?.filename_download || 'Asset Inspector'"
      :description="selectedFile ? `${selectedFile.type} · ${formatBytes(selectedFile.filesize)}` : ''"
      @update:open="(val) => (inspectorOpen = val)"
    >
      <div v-if="selectedFile" class="space-y-4">
        <div class="overflow-hidden rounded-[8px] border border-line bg-ground">
          <img
            v-if="selectedFile.type.startsWith('image/')"
            :src="selectedFile.preview_url || selectedFile.url"
            :alt="selectedFile.filename_download"
            class="max-h-56 w-full object-contain"
          />
          <div v-else class="flex flex-col items-center justify-center py-8 text-faint">
            <FileText class="h-10 w-10" />
            <span class="mt-2 font-mono text-xs">{{ selectedFile.filename_download }}</span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Button
            v-if="selectedFile.visibility === 'private'"
            variant="outline"
            size="sm"
            :disabled="copyingSignedUrl"
            @click="copySignedAssetUrl"
          >
            <Check v-if="copiedSignedUrl" class="h-3 w-3 text-positive" />
            <Copy v-else class="h-3 w-3" />
            <span>{{ copiedSignedUrl ? "Copied Signed URL" : "Copy Signed URL (5m)" }}</span>
          </Button>
          <Button v-else variant="outline" size="sm" @click="copyAssetUrl(selectedFile.url)">
            <Check v-if="copiedUrl" class="h-3 w-3 text-positive" />
            <Copy v-else class="h-3 w-3" />
            <span>{{ copiedUrl ? "Copied URL" : "Copy URL" }}</span>
          </Button>
          <Badge dot :variant="selectedFile.visibility === 'private' ? 'warning' : 'positive'" class="capitalize">
            {{ selectedFile.visibility ?? "public" }}
          </Badge>
          <a
            :href="`${selectedFile.url}?download=1`"
            class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-control bg-surface px-2.5 text-xs font-medium text-ink hover:bg-ground"
          >
            <Download class="h-3 w-3" />
            <span>Download</span>
          </a>
        </div>

        <div class="space-y-1">
          <Label>Public asset path</Label>
          <code class="block rounded-[6px] border border-rule bg-subtle px-2.5 py-1.5 font-mono text-[11px] text-muted">
            {{ selectedFile.url }}
          </code>
        </div>

        <div class="space-y-1.5">
          <Label>Title</Label>
          <Input v-model="editForm.title" placeholder="Asset display title" />
        </div>

        <div class="space-y-1.5">
          <Label>Visibility</Label>
          <Select
            :model-value="editForm.visibility"
            :options="[
              { label: 'Public (cached edge URL)', value: 'public' },
              { label: 'Private (auth or signed URL)', value: 'private' },
            ]"
            @update:model-value="(val) => val && (editForm.visibility = val as 'public' | 'private')"
          />
        </div>

        <div class="space-y-1.5">
          <Label>Folder</Label>
          <Select
            v-model="editForm.folder"
            :options="folderOptions"
            :nullable="true"
            placeholder="Unfiled (root)"
          />
        </div>

        <div class="space-y-1.5">
          <Label>Description</Label>
          <Textarea v-model="editForm.description" :rows="3" placeholder="Alt text or notes..." />
        </div>

        <div class="space-y-1.5">
          <Label>Tags (comma-separated)</Label>
          <Input v-model="editForm.tagsCsv" placeholder="hero, docs, 2026" />
        </div>

        <div class="flex items-center justify-between border-t border-rule pt-3">
          <span class="text-xs text-muted">Delete from Cloudflare R2 &amp; D1</span>
          <Button variant="outline" size="sm" @click="deleteDialogOpen = true">
            <Trash2 class="h-3.5 w-3.5 text-negative" />
            <span class="text-negative">Delete File</span>
          </Button>
        </div>
      </div>

      <template #footer>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="inspectorOpen = false">Close</Button>
          <Button :disabled="savingMeta" @click="saveFileMeta">
            {{ savingMeta ? "Saving..." : "Save Metadata" }}
          </Button>
        </div>
      </template>
    </Sheet>

    <!-- Delete File Confirmation Dialog -->
    <Dialog
      :open="deleteDialogOpen"
      :title="`Delete ${selectedFile?.filename_download ?? 'file'}?`"
      description="This permanently removes the object from Cloudflare R2 and its metadata from D1."
      @update:open="(val) => (deleteDialogOpen = val)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="deleteDialogOpen = false">Cancel</Button>
        <Button variant="destructive" :disabled="deletingFile" @click="deleteSelectedFile">
          {{ deletingFile ? "Deleting..." : "Delete File" }}
        </Button>
      </div>
    </Dialog>
  </div>
</template>
