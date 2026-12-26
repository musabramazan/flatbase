<script setup lang="ts">
import { ref, watch } from "vue";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { FileText, Image as ImageIcon, Upload, X } from "lucide-vue-next";
import type { CmsFile } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import SearchInput from "@/components/ui/SearchInput.vue";

interface Props {
  open: boolean;
  imagesOnly?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  imagesOnly: false,
});

const emit = defineEmits<{
  "update:open": [value: boolean];
  select: [file: CmsFile];
}>();

const search = ref("");
const files = ref<CmsFile[]>([]);
const loading = ref(false);
const uploading = ref(false);
const error = ref<string | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function fetchFiles() {
  loading.value = true;
  error.value = null;
  try {
    const params = new URLSearchParams();
    params.set("limit", "48");
    if (search.value.trim()) {
      params.set("search", search.value.trim());
    }
    if (props.imagesOnly) {
      params.set("type", "image");
    }
    const res = await apiFetch<{ data: CmsFile[] }>(`/api/files?${params.toString()}`);
    files.value = res.data;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load files.";
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      search.value = "";
      fetchFiles();
    }
  }
);

function onSearchInput(val: string) {
  search.value = val;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    fetchFiles();
  }, 200);
}

async function handleUploadChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  uploading.value = true;
  error.value = null;
  try {
    const fd = new FormData();
    fd.append("file", file);
    const res = await apiFetch<{ data: CmsFile }>("/api/files", {
      method: "POST",
      body: fd,
    });
    files.value = [res.data, ...files.value];
    emit("select", res.data);
    emit("update:open", false);
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to upload asset.";
  } finally {
    uploading.value = false;
    input.value = "";
  }
}

function chooseFile(file: CmsFile) {
  emit("select", file);
  emit("update:open", false);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
</script>

<template>
  <DialogRoot :open="props.open" @update:open="(val) => emit('update:open', val)">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-overlay" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-50 flex max-h-[82vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-line bg-surface shadow-xl focus:outline-none"
      >
        <div class="flex items-start justify-between border-b border-rule px-5 py-4">
          <div>
            <DialogTitle class="text-[15px] font-semibold text-ink">
              {{ props.imagesOnly ? "Select Image Asset" : "Select File Asset" }}
            </DialogTitle>
            <DialogDescription class="mt-0.5 text-xs text-muted">
              Pick an existing Cloudflare R2 asset or upload a new file directly.
            </DialogDescription>
          </div>
          <DialogClose
            class="rounded-[6px] p-1 text-faint hover:bg-raised hover:text-ink focus:outline-none"
            aria-label="Close"
          >
            <X class="h-4 w-4" />
          </DialogClose>
        </div>

        <!-- Search & Direct Upload Bar -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-subtle px-5 py-3">
          <SearchInput
            :model-value="search"
            placeholder="Search R2 assets..."
            class="min-w-[200px] flex-1"
            input-class="text-xs"
            @update:model-value="onSearchInput"
          />

          <input
            ref="fileInputRef"
            type="file"
            :accept="props.imagesOnly ? 'image/*' : undefined"
            class="hidden"
            @change="handleUploadChange"
          />
          <Button size="md" :disabled="uploading" @click="fileInputRef?.click()">
            <Upload class="h-3.5 w-3.5" />
            <span>{{ uploading ? "Uploading..." : "Upload New" }}</span>
          </Button>
        </div>

        <!-- Body Grid -->
        <div class="flex-1 overflow-y-auto p-5">
          <Alert v-if="error" variant="negative" class="mb-3">
            {{ error }}
          </Alert>

          <div v-if="loading" class="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div v-for="n in 6" :key="n" class="h-32 rounded-[8px] bg-raised/70" />
          </div>

          <div
            v-else-if="files.length === 0"
            class="flex flex-col items-center justify-center py-12 text-center"
          >
            <ImageIcon v-if="props.imagesOnly" class="h-7 w-7 text-control" />
            <FileText v-else class="h-7 w-7 text-control" />
            <p class="mt-2 text-[13px] font-medium text-ink">No matching assets in R2</p>
            <p class="mt-0.5 text-xs text-faint">
              Click Upload New above to store a file in your R2 bucket.
            </p>
          </div>

          <div v-else class="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <button
              v-for="file in files"
              :key="file.id"
              type="button"
              @click="chooseFile(file)"
              class="group flex flex-col overflow-hidden rounded-[8px] border border-line bg-surface text-left transition-colors hover:border-ink cursor-pointer"
            >
              <div class="flex h-24 w-full items-center justify-center overflow-hidden bg-ground">
                <img
                  v-if="file.type.startsWith('image/')"
                  :src="file.preview_url || file.url"
                  :alt="file.title || file.filename_download"
                  class="h-full w-full object-cover transition-transform duration-150 group-hover:scale-[1.03]"
                />
                <div v-else class="flex flex-col items-center gap-1 text-faint">
                  <FileText class="h-6 w-6" />
                  <span class="font-mono text-[10px] uppercase">
                    {{ file.type.split("/")[1] || "file" }}
                  </span>
                </div>
              </div>
              <div class="space-y-1 p-2.5">
                <p class="truncate text-xs font-medium text-ink">
                  {{ file.title || file.filename_download }}
                </p>
                <div class="flex items-center justify-between gap-1 text-[10px] text-faint">
                  <Badge variant="outline" class="truncate font-mono text-[10px]">
                    {{ file.type.split("/")[1] || file.type }}
                  </Badge>
                  <span class="tabular-nums shrink-0">{{ formatBytes(file.filesize) }}</span>
                </div>
              </div>
            </button>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
