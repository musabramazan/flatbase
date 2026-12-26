<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { CalendarClock, Play, ArrowUpRight, Check } from "lucide-vue-next";
import { apiFetch, ApiError } from "@/lib/api";
import Button from "@/components/ui/Button.vue";

interface BackupFlowRecord {
  id: string;
  name: string;
  status: "active" | "inactive";
  trigger_type: "event" | "schedule" | "manual";
  trigger_config: { cron?: string };
  operations: Array<{ type: string; retain_count?: number; name?: string }>;
}

const emit = defineEmits<{
  completed: [];
}>();

const router = useRouter();

const CRON_PRESETS = [
  { label: "Daily at 03:00 UTC", value: "0 3 * * *" },
  { label: "Every 6 hours", value: "0 */6 * * *" },
  { label: "Weekly (Sun 03:00 UTC)", value: "0 3 * * 0" },
  { label: "Hourly", value: "0 * * * *" },
];

const existingFlow = ref<BackupFlowRecord | null>(null);
const cron = ref("0 3 * * *");
const retainCount = ref(14);
const active = ref(true);
const loading = ref(false);
const saving = ref(false);
const running = ref(false);
const savedNotice = ref(false);
const errorMessage = ref<string | null>(null);

async function loadBackupFlow() {
  loading.value = true;
  errorMessage.value = null;
  try {
    const res = await apiFetch<{ data: BackupFlowRecord[] }>("/api/flows");
    const match = (res.data ?? []).find(
      (f) =>
        f.trigger_type === "schedule" &&
        Array.isArray(f.operations) &&
        f.operations.some((op) => op.type === "backup_d1")
    );
    existingFlow.value = match ?? null;
    if (match) {
      cron.value = match.trigger_config?.cron || "0 3 * * *";
      const backupOp = match.operations.find((op) => op.type === "backup_d1");
      retainCount.value = backupOp?.retain_count ?? 14;
      active.value = match.status === "active";
    }
  } catch {
    existingFlow.value = null;
  } finally {
    loading.value = false;
  }
}

async function saveSchedule() {
  saving.value = true;
  errorMessage.value = null;
  savedNotice.value = false;
  try {
    const payload = {
      name: "Scheduled D1 Backup",
      description: "Automated D1 → R2 JSON snapshot with retention pruning.",
      status: active.value ? "active" : "inactive",
      trigger_type: "schedule",
      trigger_config: { cron: cron.value },
      operations: [
        {
          type: "backup_d1",
          name: "Snapshot D1 to R2",
          retain_count: Number(retainCount.value) || 14,
        },
      ],
    };

    if (existingFlow.value) {
      const res = await apiFetch<{ data: BackupFlowRecord }>(
        `/api/flows/${encodeURIComponent(existingFlow.value.id)}`,
        { method: "PATCH", body: JSON.stringify(payload) }
      );
      existingFlow.value = res.data;
    } else {
      const res = await apiFetch<{ data: BackupFlowRecord }>("/api/flows", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      existingFlow.value = res.data;
    }
    savedNotice.value = true;
    setTimeout(() => (savedNotice.value = false), 2000);
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to save backup schedule.";
  } finally {
    saving.value = false;
  }
}

async function runNow() {
  if (!existingFlow.value || running.value) return;
  running.value = true;
  errorMessage.value = null;
  try {
    await apiFetch(`/api/flows/${encodeURIComponent(existingFlow.value.id)}/run`, {
      method: "POST",
    });
    emit("completed");
  } catch (err) {
    errorMessage.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "Failed to run backup flow.";
  } finally {
    running.value = false;
  }
}

onMounted(() => {
  void loadBackupFlow();
});
</script>

<template>
  <div class="mb-4 rounded-[12px] bg-subtle p-3.5 text-xs space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <CalendarClock class="h-4 w-4 text-accent" />
        <span class="font-semibold text-ink">Automated Cron Backup Flow</span>
        <span
          v-if="existingFlow"
          :class="[
            'rounded-full px-2 py-0.5 font-mono text-[10px] font-medium',
            existingFlow.status === 'active'
              ? 'bg-positive-bg text-positive-ink'
              : 'bg-raised text-muted',
          ]"
        >
          {{ existingFlow.status }}
        </span>
      </div>
      <button
        v-if="existingFlow"
        type="button"
        class="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-ink cursor-pointer"
        @click="router.push('/flows')"
      >
        <span>View in Flows</span>
        <ArrowUpRight class="h-3 w-3" />
      </button>
    </div>

    <div
      v-if="errorMessage"
      class="rounded-[6px] border border-negative-border bg-negative-bg px-2.5 py-1.5 text-negative-ink"
    >
      {{ errorMessage }}
    </div>

    <div v-if="loading" class="text-muted">Checking scheduled backup flow...</div>
    <div v-else class="flex flex-wrap items-end gap-2.5">
      <div class="space-y-1">
        <label class="block text-[11px] font-medium text-muted">Schedule (UTC)</label>
        <select
          v-model="cron"
          class="h-8 rounded-[8px] bg-raised px-2.5 text-xs text-ink focus:outline-none"
        >
          <option v-for="p in CRON_PRESETS" :key="p.value" :value="p.value">
            {{ p.label }} ({{ p.value }})
          </option>
        </select>
      </div>

      <div class="space-y-1">
        <label class="block text-[11px] font-medium text-muted">Keep latest</label>
        <select
          v-model.number="retainCount"
          class="h-8 rounded-[8px] bg-raised px-2.5 text-xs text-ink focus:outline-none"
        >
          <option :value="7">7 snapshots</option>
          <option :value="14">14 snapshots</option>
          <option :value="30">30 snapshots</option>
          <option :value="60">60 snapshots</option>
        </select>
      </div>

      <label class="inline-flex h-8 items-center gap-1.5 px-1 text-xs text-ink cursor-pointer">
        <input v-model="active" type="checkbox" class="accent-[var(--accent)]" />
        <span>Enabled</span>
      </label>

      <div class="ml-auto flex items-center gap-1.5">
        <Button
          v-if="existingFlow"
          size="sm"
          variant="outline"
          :disabled="running"
          @click="runNow"
        >
          <Play class="mr-1 h-3 w-3" />
          {{ running ? "Running..." : "Run Now" }}
        </Button>
        <Button size="sm" :disabled="saving" @click="saveSchedule">
          <Check v-if="savedNotice" class="mr-1 h-3 w-3" />
          {{
            saving
              ? "Saving..."
              : savedNotice
                ? "Saved"
                : existingFlow
                  ? "Update Schedule"
                  : "Create Backup Flow"
          }}
        </Button>
      </div>
    </div>

    <p class="text-[11px] text-faint">
      Triggered by Cloudflare Workers <code class="font-mono text-muted">triggers.crons</code>
      (<code class="font-mono text-muted">"0 * * * *"</code> in <code class="font-mono text-muted">wrangler.jsonc</code>).
    </p>
  </div>
</template>
