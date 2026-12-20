<script lang="ts">
// Module-level cache shared across all rows so hovering the same relation is instant
const previewCache = new Map<string, Record<string, unknown>>();
</script>

<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { ArrowUpRight } from "lucide-vue-next";
import { apiFetch } from "@/lib/api";

interface Props {
  collection: string;
  itemId: string | number;
  label: string;
}

const props = defineProps<Props>();

const open = ref(false);
const loading = ref(false);
const record = ref<Record<string, unknown> | null>(null);
let openTimer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

const cacheKey = computed(() => `${props.collection}:${String(props.itemId)}`);

const previewEntries = computed(() => {
  if (!record.value) return [];
  return Object.entries(record.value)
    .filter(
      ([k, v]) =>
        v !== null &&
        v !== undefined &&
        v !== "" &&
        typeof v !== "object" &&
        !["password", "password_hash", "token_hash", "secret"].includes(k)
    )
    .slice(0, 5)
    .map(([k, v]) => ({
      key: k,
      value: String(v).length > 48 ? `${String(v).slice(0, 48)}…` : String(v),
    }));
});

async function loadPreview() {
  const key = cacheKey.value;
  if (previewCache.has(key)) {
    record.value = previewCache.get(key)!;
    return;
  }
  loading.value = true;
  try {
    const res = await apiFetch<{ data: Record<string, unknown> }>(
      `/api/items/${encodeURIComponent(props.collection)}/${encodeURIComponent(String(props.itemId))}`
    );
    previewCache.set(key, res.data);
    record.value = res.data;
  } catch {
    record.value = null;
  } finally {
    loading.value = false;
  }
}

function handleEnter() {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  openTimer = setTimeout(() => {
    open.value = true;
    void loadPreview();
  }, 240);
}

function handleLeave() {
  if (openTimer) {
    clearTimeout(openTimer);
    openTimer = null;
  }
  closeTimer = setTimeout(() => {
    open.value = false;
  }, 140);
}

onUnmounted(() => {
  if (openTimer) clearTimeout(openTimer);
  if (closeTimer) clearTimeout(closeTimer);
});
</script>

<template>
  <span
    class="relative inline-flex"
    @mouseenter="handleEnter"
    @mouseleave="handleLeave"
    @click.stop
  >
    <span
      class="inline-flex max-w-[180px] items-center gap-1 truncate rounded-[5px] border border-line bg-subtle px-1.5 py-0.5 text-[11.5px] font-medium text-ink transition-colors hover:border-line-strong"
    >
      <span class="truncate">{{ props.label }}</span>
    </span>

    <div
      v-if="open"
      class="absolute left-0 top-full z-50 mt-1.5 w-64 rounded-[8px] border border-line bg-surface p-3 shadow-lg"
    >
      <div class="flex items-center justify-between border-b border-rule pb-2">
        <span class="font-mono text-[11px] font-semibold text-ink">
          {{ props.collection }} #{{ props.itemId }}
        </span>
        <RouterLink
          :to="`/content/${props.collection}`"
          class="inline-flex items-center gap-0.5 text-[11px] text-accent hover:underline"
        >
          <span>Open</span>
          <ArrowUpRight class="h-3 w-3" />
        </RouterLink>
      </div>

      <div v-if="loading" class="space-y-1.5 pt-2.5">
        <div class="h-3 w-3/4 animate-pulse rounded bg-subtle" />
        <div class="h-3 w-1/2 animate-pulse rounded bg-subtle" />
      </div>

      <dl v-else-if="previewEntries.length > 0" class="mt-2 space-y-1 text-[11.5px]">
        <div
          v-for="entry in previewEntries"
          :key="entry.key"
          class="flex items-baseline justify-between gap-2"
        >
          <dt class="shrink-0 font-mono text-[10.5px] text-faint">{{ entry.key }}</dt>
          <dd class="truncate text-right text-ink">{{ entry.value }}</dd>
        </div>
      </dl>

      <p v-else class="pt-2 text-[11px] text-faint">No preview available.</p>
    </div>
  </span>
</template>
