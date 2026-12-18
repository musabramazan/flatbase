<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ChevronDown, ChevronRight, History, RefreshCw } from "lucide-vue-next";
import type { ActivityAction, CmsActivityEntry } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import SearchInput from "@/components/ui/SearchInput.vue";
import SegmentedControl from "@/components/ui/SegmentedControl.vue";
import Select from "@/components/ui/Select.vue";

const schemaStore = useSchemaStore();

const entries = ref<CmsActivityEntry[]>([]);
const totalCount = ref(0);
const loading = ref(false);
const error = ref<string | null>(null);

const actionFilter = ref<ActivityAction | "all">("all");
const collectionFilter = ref<string>("all");
const search = ref("");
const limit = ref(25);
const offset = ref(0);
const expandedIds = ref<Set<string>>(new Set());

let searchTimer: ReturnType<typeof setTimeout> | null = null;

const ACTIONS: Array<{ label: string; value: ActivityAction | "all" }> = [
  { label: "All", value: "all" },
  { label: "create", value: "create" },
  { label: "update", value: "update" },
  { label: "delete", value: "delete" },
  { label: "upload", value: "upload" },
  { label: "ddl", value: "ddl" },
  { label: "login", value: "login" },
];

const collectionOptions = computed(() => {
  const names = new Set<string>(
    schemaStore.userCollections.value.map((c) => c.collection)
  );
  names.add("_cms_files");
  names.add("_cms_users");
  return Array.from(names).sort();
});

async function fetchActivity() {
  loading.value = true;
  error.value = null;
  try {
    const params = new URLSearchParams();
    params.set("limit", String(limit.value));
    params.set("offset", String(offset.value));
    if (actionFilter.value !== "all") {
      params.set("action", actionFilter.value);
    }
    if (collectionFilter.value !== "all") {
      params.set("collection", collectionFilter.value);
    }
    if (search.value.trim()) {
      params.set("search", search.value.trim());
    }
    const res = await apiFetch<{ data: CmsActivityEntry[]; meta: { total_count: number } }>(
      `/api/activity?${params.toString()}`
    );
    entries.value = res.data;
    totalCount.value = res.meta.total_count;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load activity log.";
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  fetchActivity();
});

function setActionFilter(val: ActivityAction | "all") {
  actionFilter.value = val;
  offset.value = 0;
  fetchActivity();
}

function onCollectionChange() {
  offset.value = 0;
  fetchActivity();
}

function onSearchInput(val: string) {
  search.value = val;
  offset.value = 0;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    fetchActivity();
  }, 220);
}

function toggleExpand(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  expandedIds.value = next;
}

function badgeVariantForAction(
  action: ActivityAction
): "positive" | "warning" | "negative" | "accent" | "outline" {
  switch (action) {
    case "create":
    case "upload":
      return "positive";
    case "update":
      return "warning";
    case "delete":
      return "negative";
    case "ddl":
      return "accent";
    case "login":
    default:
      return "outline";
  }
}

function prevPage() {
  offset.value = Math.max(0, offset.value - limit.value);
  fetchActivity();
}

function nextPage() {
  if (offset.value + limit.value < totalCount.value) {
    offset.value += limit.value;
    fetchActivity();
  }
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Header -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">Activity Log</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Chronological audit trail of item writes, schema DDL changes, R2 uploads, and sign-ins.
        </p>
      </div>

      <Button variant="outline" size="md" :disabled="loading" @click="fetchActivity">
        <RefreshCw :class="['h-3.5 w-3.5', loading && 'animate-spin']" />
        <span>Refresh</span>
      </Button>
    </div>

    <!-- Filter Bar -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        :model-value="actionFilter"
        :options="ACTIONS"
        mono
        aria-label="Filter by action"
        @update:model-value="(val) => setActionFilter(val as ActivityAction | 'all')"
      />

      <div class="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Filter by collection"
          class="w-44 font-mono text-xs"
          :model-value="collectionFilter"
          :options="[
            { label: 'All collections', value: 'all' },
            ...collectionOptions.map((col) => ({ label: col, value: col })),
          ]"
          @update:model-value="
            (val) => {
              if (val) {
                collectionFilter = val;
                onCollectionChange();
              }
            }
          "
        />

        <SearchInput
          :model-value="search"
          placeholder="Search actor, item, comment..."
          class="w-56"
          input-class="text-xs"
          @update:model-value="onSearchInput"
        />
      </div>
    </div>

    <Alert v-if="error" variant="negative">
      {{ error }}
    </Alert>

    <!-- Activity Table -->
    <div class="border-t border-rule bg-surface">
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-[13px]">
          <thead>
            <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
              <th class="w-8 px-2" />
              <th class="px-3 font-medium">Action</th>
              <th class="px-3 font-medium">Target</th>
              <th class="px-3 font-medium">Actor</th>
              <th class="px-3 font-medium">Summary</th>
              <th class="px-3 text-right font-medium">Timestamp</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-rule">
            <tr v-if="!loading && entries.length === 0">
              <td colspan="6">
                <EmptyState
                  title="No matching activity"
                  description="Events from content writes, schema changes, uploads, and logins appear here."
                >
                  <template #icon>
                    <History class="h-7 w-7" />
                  </template>
                </EmptyState>
              </td>
            </tr>

            <template v-for="entry in entries" :key="entry.id">
              <tr
                class="h-10 cursor-pointer transition-colors hover:bg-subtle"
                @click="entry.payload && toggleExpand(entry.id)"
              >
                <td class="px-2 text-faint">
                  <template v-if="entry.payload">
                    <ChevronDown v-if="expandedIds.has(entry.id)" class="h-3.5 w-3.5" />
                    <ChevronRight v-else class="h-3.5 w-3.5" />
                  </template>
                </td>
                <td class="px-3">
                  <Badge :variant="badgeVariantForAction(entry.action)" class="font-mono text-[10px]">
                    {{ entry.action }}
                  </Badge>
                </td>
                <td class="px-3 font-mono text-xs text-ink">
                  <span>{{ entry.collection }}</span>
                  <span v-if="entry.item" class="text-faint">#{{ entry.item }}</span>
                </td>
                <td class="px-3 text-xs text-muted">
                  {{ entry.actor_email || "System / Anonymous" }}
                </td>
                <td class="max-w-[260px] truncate px-3 text-xs text-muted">
                  {{ entry.comment || (entry.payload ? "View payload" : "—") }}
                </td>
                <td class="whitespace-nowrap px-3 text-right font-mono text-xs tabular-nums text-faint">
                  {{ entry.timestamp }}
                </td>
              </tr>

              <tr v-if="entry.payload && expandedIds.has(entry.id)" class="bg-subtle">
                <td colspan="6" class="px-6 py-3">
                  <pre class="overflow-x-auto rounded-[6px] border border-line bg-surface p-3 font-mono text-[11px] leading-relaxed text-ink">{{ JSON.stringify(entry.payload, null, 2) }}</pre>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <!-- Pagination Footer -->
      <div
        class="flex items-center justify-between border-t border-rule px-3 py-2 text-[11px] text-faint"
      >
        <span class="tabular-nums">
          Showing {{ entries.length === 0 ? 0 : offset + 1 }}–{{ Math.min(offset + limit, totalCount) }}
          of {{ totalCount }} events
        </span>
        <div class="flex items-center gap-1.5">
          <Button variant="outline" size="sm" :disabled="offset === 0" @click="prevPage">
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            :disabled="offset + limit >= totalCount"
            @click="nextPage"
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  </div>
</template>
