<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import {
  History,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Workflow,
} from "lucide-vue-next";
import type { CmsTenant } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Select from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Switch from "@/components/ui/Switch.vue";
import Textarea from "@/components/ui/Textarea.vue";

interface FlowRecord {
  id: string;
  tenant_id?: string | null;
  name: string;
  description: string | null;
  status: "active" | "inactive";
  trigger_type: "event" | "schedule" | "manual";
  trigger_config: {
    collections?: string[];
    actions?: Array<"create" | "update" | "delete">;
    condition?: { field: string; equals: string | number | boolean } | null;
    cron?: string;
  };
  operations: Array<Record<string, unknown>>;
  run_count?: number;
  last_status?: string | null;
  created_at: string;
}

interface FlowRunRecord {
  id: string;
  status: "success" | "error" | "skipped";
  steps_output: Array<{
    index: number;
    type: string;
    name: string;
    status: "success" | "error";
    output?: unknown;
    error?: string;
    duration_ms: number;
  }>;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

const schemaStore = useSchemaStore();

const flows = ref<FlowRecord[]>([]);
const tenants = ref<CmsTenant[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);

const tenantNameMap = computed(() => {
  const m = new Map<string, string>();
  for (const t of tenants.value) m.set(t.id, t.name);
  return m;
});

const sheetOpen = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const sheetError = ref<string | null>(null);

const form = reactive({
  name: "",
  description: "",
  tenant_id: "__global__",
  status: true,
  trigger_type: "event" as "event" | "schedule" | "manual",
  collection: "*",
  action: "update" as "create" | "update" | "delete",
  conditionField: "",
  conditionEquals: "",
  cron: "0 * * * *",
  operationsJson: JSON.stringify(
    [
      {
        type: "log",
        name: "Log event",
        message: "Flow ran for {{collection}} #{{item}}",
      },
    ],
    null,
    2
  ),
});

const runsOpen = ref(false);
const runsFlow = ref<FlowRecord | null>(null);
const runs = ref<FlowRunRecord[]>([]);
const loadingRuns = ref(false);
const runningId = ref<string | null>(null);
const deleteTarget = ref<FlowRecord | null>(null);

const collectionOptions = computed(() => [
  { label: "All collections (*)", value: "*" },
  ...schemaStore.userCollections.value.map((c) => ({
    label: c.collection,
    value: c.collection,
  })),
]);

async function fetchFlows() {
  loading.value = true;
  error.value = null;
  try {
    const res = await apiFetch<{ data: FlowRecord[] }>("/api/flows");
    flows.value = res.data;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load flows.";
  } finally {
    loading.value = false;
  }
}

async function fetchTenants() {
  try {
    const res = await apiFetch<{ data: CmsTenant[] }>("/api/tenants");
    tenants.value = res.data;
  } catch {
    tenants.value = [];
  }
}

onMounted(() => {
  void fetchFlows();
  void fetchTenants();
});

function openCreate() {
  editingId.value = null;
  sheetError.value = null;
  form.name = "";
  form.description = "";
  form.tenant_id = "__global__";
  form.status = true;
  form.trigger_type = "event";
  form.collection = schemaStore.userCollections.value[0]?.collection ?? "*";
  form.action = "update";
  form.conditionField = "";
  form.conditionEquals = "";
  form.cron = "0 * * * *";
  form.operationsJson = JSON.stringify(
    [
      {
        type: "log",
        name: "Audit message",
        message: "Triggered on {{collection}} #{{item}}",
      },
    ],
    null,
    2
  );
  sheetOpen.value = true;
}

function openEdit(flow: FlowRecord) {
  editingId.value = flow.id;
  sheetError.value = null;
  form.name = flow.name;
  form.description = flow.description ?? "";
  form.tenant_id = flow.tenant_id ?? "__global__";
  form.status = flow.status === "active";
  form.trigger_type = flow.trigger_type;
  form.collection = flow.trigger_config.collections?.[0] ?? "*";
  form.action = flow.trigger_config.actions?.[0] ?? "update";
  form.conditionField = flow.trigger_config.condition?.field ?? "";
  form.conditionEquals =
    flow.trigger_config.condition?.equals !== undefined
      ? String(flow.trigger_config.condition.equals)
      : "";
  form.cron = flow.trigger_config.cron ?? "0 * * * *";
  form.operationsJson = JSON.stringify(flow.operations, null, 2);
  sheetOpen.value = true;
}

function applyPreset(preset: "http" | "stamp" | "spawn") {
  if (preset === "http") {
    form.operationsJson = JSON.stringify(
      [
        {
          type: "http_request",
          name: "Notify endpoint",
          method: "POST",
          url: "https://hooks.example.com/notify",
          body: '{"event":"{{action}}","collection":"{{collection}}","item":"{{item}}"}',
        },
      ],
      null,
      2
    );
  } else if (preset === "stamp") {
    form.operationsJson = JSON.stringify(
      [
        {
          type: "update_item",
          name: "Stamp updated_at",
          data: { updated_at: "{{now}}" },
        },
      ],
      null,
      2
    );
  } else {
    form.operationsJson = JSON.stringify(
      [
        {
          type: "create_item",
          name: "Spawn follow-up record",
          collection: schemaStore.userCollections.value[0]?.collection ?? "posts",
          data: { title: "Follow-up for #{{item}}", status: "draft" },
        },
      ],
      null,
      2
    );
  }
}

async function handleSave() {
  sheetError.value = null;
  let operations: unknown;
  try {
    operations = JSON.parse(form.operationsJson);
    if (!Array.isArray(operations) || operations.length === 0) {
      sheetError.value = "Operations must be a non-empty JSON array.";
      return;
    }
  } catch {
    sheetError.value = "Operations must be valid JSON.";
    return;
  }

  const trigger_config: Record<string, unknown> =
    form.trigger_type === "event"
      ? {
          collections: [form.collection],
          actions: [form.action],
          condition: form.conditionField.trim()
            ? { field: form.conditionField.trim(), equals: form.conditionEquals }
            : null,
        }
      : form.trigger_type === "schedule"
        ? { cron: form.cron.trim() || "0 * * * *" }
        : {};

  saving.value = true;
  try {
    const payload = {
      name: form.name.trim(),
      description: form.description.trim() || null,
      tenant_id: form.tenant_id === "__global__" ? null : form.tenant_id,
      status: form.status ? "active" : "inactive",
      trigger_type: form.trigger_type,
      trigger_config,
      operations,
    };

    if (editingId.value) {
      await apiFetch(`/api/flows/${encodeURIComponent(editingId.value)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    } else {
      await apiFetch("/api/flows", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    sheetOpen.value = false;
    await fetchFlows();
  } catch (err) {
    sheetError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save flow.";
  } finally {
    saving.value = false;
  }
}

async function toggleFlowStatus(flow: FlowRecord, active: boolean) {
  try {
    await apiFetch(`/api/flows/${encodeURIComponent(flow.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: active ? "active" : "inactive" }),
    });
    flow.status = active ? "active" : "inactive";
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to update flow.";
  }
}

async function triggerFlowNow(flow: FlowRecord) {
  runningId.value = flow.id;
  error.value = null;
  try {
    await apiFetch(`/api/flows/${encodeURIComponent(flow.id)}/trigger`, {
      method: "POST",
      body: JSON.stringify({
        collection: flow.trigger_config.collections?.[0] ?? "posts",
        item: "manual-test",
        payload: { status: "published" },
      }),
    });
    await fetchFlows();
    await openRuns(flow);
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to trigger flow.";
  } finally {
    runningId.value = null;
  }
}

async function openRuns(flow: FlowRecord) {
  runsFlow.value = flow;
  runsOpen.value = true;
  loadingRuns.value = true;
  try {
    const res = await apiFetch<{ data: FlowRunRecord[] }>(
      `/api/flows/${encodeURIComponent(flow.id)}/runs`
    );
    runs.value = res.data;
  } catch {
    runs.value = [];
  } finally {
    loadingRuns.value = false;
  }
}

async function confirmDelete() {
  if (!deleteTarget.value) return;
  try {
    await apiFetch(`/api/flows/${encodeURIComponent(deleteTarget.value.id)}`, {
      method: "DELETE",
    });
    deleteTarget.value = null;
    await fetchFlows();
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to delete flow.";
  }
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">Flows &amp; Automations</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Event-driven, scheduled, and manual workflows that transform data, spawn records, or call external APIs.
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Button variant="outline" size="md" :disabled="loading" @click="fetchFlows">
          <RefreshCw :class="['h-3.5 w-3.5', loading && 'animate-spin']" />
          <span>Refresh</span>
        </Button>
        <Button size="md" @click="openCreate">
          <Plus class="h-3.5 w-3.5" />
          <span>New Flow</span>
        </Button>
      </div>
    </div>

    <Alert v-if="error" variant="negative">{{ error }}</Alert>

    <div class="border-t border-rule bg-surface">
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-[13px]">
          <thead>
            <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
              <th class="px-3 font-medium">Flow</th>
              <th class="px-3 font-medium">Trigger</th>
              <th class="px-3 font-medium">Steps</th>
              <th class="px-3 font-medium">Runs</th>
              <th class="px-3 font-medium">Active</th>
              <th class="w-36 pr-2" aria-label="Flow actions" />
            </tr>
          </thead>
          <tbody class="divide-y divide-rule">
            <tr v-if="!loading && flows.length === 0">
              <td colspan="6">
                <EmptyState
                  title="No flows configured"
                  description="Automate item updates, spawn follow-up records, or notify external services on content changes."
                >
                  <template #icon>
                    <Workflow class="h-7 w-7" />
                  </template>
                  <Button size="md" @click="openCreate">
                    <Plus class="h-3.5 w-3.5" />
                    <span>Create your first flow</span>
                  </Button>
                </EmptyState>
              </td>
            </tr>

            <tr
              v-for="flow in flows"
              :key="flow.id"
              class="group h-11 transition-colors hover:bg-subtle"
            >
              <td class="px-3">
                <div class="flex items-center gap-1.5">
                  <p class="font-medium text-ink">{{ flow.name }}</p>
                  <Badge v-if="flow.tenant_id" variant="neutral" class="text-[10px]">
                    {{ tenantNameMap.get(flow.tenant_id) ?? flow.tenant_id.slice(0, 8) }}
                  </Badge>
                </div>
                <p v-if="flow.description" class="truncate text-[11px] text-faint">
                  {{ flow.description }}
                </p>
              </td>
              <td class="px-3">
                <div class="flex items-center gap-1.5">
                  <Badge variant="outline" class="font-mono text-[10px]">
                    {{ flow.trigger_type }}
                  </Badge>
                  <span v-if="flow.trigger_type === 'event'" class="font-mono text-xs text-muted">
                    {{ (flow.trigger_config.collections ?? ["*"]).join(",") }} ·
                    {{ (flow.trigger_config.actions ?? []).join(",") }}
                  </span>
                  <span v-else-if="flow.trigger_type === 'schedule'" class="font-mono text-xs text-muted">
                    {{ flow.trigger_config.cron || "cron" }}
                  </span>
                </div>
              </td>
              <td class="px-3 font-mono text-xs tabular-nums text-muted">
                {{ flow.operations.length }}
              </td>
              <td class="px-3">
                <div class="flex items-center gap-1.5">
                  <span class="font-mono text-xs tabular-nums text-muted">
                    {{ flow.run_count ?? 0 }}
                  </span>
                  <Badge
                    v-if="flow.last_status"
                    dot
                    :variant="
                      flow.last_status === 'success'
                        ? 'positive'
                        : flow.last_status === 'error'
                          ? 'negative'
                          : 'neutral'
                    "
                  >
                    {{ flow.last_status }}
                  </Badge>
                </div>
              </td>
              <td class="px-3">
                <Switch
                  :model-value="flow.status === 'active'"
                  @update:model-value="(val) => toggleFlowStatus(flow, val)"
                />
              </td>
              <td class="pr-2 text-right">
                <div
                  class="inline-flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                >
                  <button
                    type="button"
                    title="Run now"
                    :disabled="runningId === flow.id"
                    class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-raised hover:text-ink"
                    @click="triggerFlowNow(flow)"
                  >
                    <Play class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="View runs"
                    class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-raised hover:text-ink"
                    @click="openRuns(flow)"
                  >
                    <History class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Edit flow"
                    class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-raised hover:text-ink"
                    @click="openEdit(flow)"
                  >
                    <Pencil class="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete flow"
                    class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-negative-bg hover:text-negative"
                    @click="deleteTarget = flow"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Create / Edit Flow Sheet -->
    <Sheet
      :open="sheetOpen"
      :title="editingId ? 'Edit Flow' : 'New Flow'"
      description="Define when this automation triggers and the ordered steps it executes."
      @update:open="(val) => (sheetOpen = val)"
    >
      <form id="flow-editor-form" class="space-y-4" @submit.prevent="handleSave">
        <Alert v-if="sheetError" variant="negative">{{ sheetError }}</Alert>

        <div class="space-y-1.5">
          <Label>Name</Label>
          <Input v-model="form.name" required placeholder="e.g. Notify Slack on Publish" />
        </div>

        <div class="space-y-1.5">
          <Label>Description</Label>
          <Input v-model="form.description" placeholder="Optional note" />
        </div>

        <div v-if="tenants.length > 0" class="space-y-1.5">
          <Label>Tenant Scope</Label>
          <Select
            :model-value="form.tenant_id"
            :options="[
              { label: 'Global (all tenants)', value: '__global__' },
              ...tenants.map((t) => ({ label: `Tenant: ${t.name}`, value: t.id })),
            ]"
            @update:model-value="(val) => val && (form.tenant_id = val)"
          />
          <p class="text-[11px] text-faint">
            Tenant-scoped flows only fire on that tenant's events and use only that tenant's secrets.
          </p>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <Label>Trigger Type</Label>
            <Select
              :model-value="form.trigger_type"
              :options="[
                { label: 'Collection Event', value: 'event' },
                { label: 'Scheduled (Cron)', value: 'schedule' },
                { label: 'Manual Trigger', value: 'manual' },
              ]"
              @update:model-value="
                (val) => val && (form.trigger_type = val as 'event' | 'schedule' | 'manual')
              "
            />
          </div>

          <div class="flex items-end justify-between rounded-[6px] border border-line bg-subtle px-3 py-2">
            <span class="text-xs text-muted">Active</span>
            <Switch v-model="form.status" />
          </div>
        </div>

        <template v-if="form.trigger_type === 'event'">
          <div class="grid grid-cols-2 gap-3">
            <div class="space-y-1.5">
              <Label>Collection</Label>
              <Select
                :model-value="form.collection"
                :options="collectionOptions"
                @update:model-value="(val) => val && (form.collection = val)"
              />
            </div>
            <div class="space-y-1.5">
              <Label>Action</Label>
              <Select
                :model-value="form.action"
                :options="[
                  { label: 'create', value: 'create' },
                  { label: 'update', value: 'update' },
                  { label: 'delete', value: 'delete' },
                ]"
                @update:model-value="
                  (val) => val && (form.action = val as 'create' | 'update' | 'delete')
                "
              />
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="space-y-1.5">
              <Label>Condition Field (optional)</Label>
              <Input v-model="form.conditionField" placeholder="e.g. status" class="font-mono text-xs" />
            </div>
            <div class="space-y-1.5">
              <Label>Equals Value</Label>
              <Input v-model="form.conditionEquals" placeholder="e.g. published" class="font-mono text-xs" />
            </div>
          </div>
        </template>

        <div v-else-if="form.trigger_type === 'schedule'" class="space-y-1.5">
          <Label>Cron Expression</Label>
          <Input v-model="form.cron" placeholder="0 * * * *" class="font-mono text-xs" />
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <Label>Operations (JSON array)</Label>
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="rounded-[4px] border border-line bg-subtle px-1.5 py-0.5 text-[10px] text-muted hover:text-ink cursor-pointer"
                @click="applyPreset('http')"
              >
                HTTP
              </button>
              <button
                type="button"
                class="rounded-[4px] border border-line bg-subtle px-1.5 py-0.5 text-[10px] text-muted hover:text-ink cursor-pointer"
                @click="applyPreset('stamp')"
              >
                Update
              </button>
              <button
                type="button"
                class="rounded-[4px] border border-line bg-subtle px-1.5 py-0.5 text-[10px] text-muted hover:text-ink cursor-pointer"
                @click="applyPreset('spawn')"
              >
                Create
              </button>
            </div>
          </div>
          <Textarea v-model="form.operationsJson" :rows="9" class="font-mono text-xs" />
          <p class="text-[11px] text-faint">
            Supports template interpolation: <code>&#123;&#123;collection&#125;&#125;</code>,
            <code>&#123;&#123;item&#125;&#125;</code>, <code>&#123;&#123;payload.field&#125;&#125;</code>,
            <code>&#123;&#123;now&#125;&#125;</code>.
          </p>
        </div>
      </form>

      <template #footer>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="sheetOpen = false">Cancel</Button>
          <Button type="submit" form="flow-editor-form" :disabled="saving || !form.name.trim()">
            {{ saving ? "Saving..." : editingId ? "Save Flow" : "Create Flow" }}
          </Button>
        </div>
      </template>
    </Sheet>

    <!-- Run History Sheet -->
    <Sheet
      :open="runsOpen"
      :title="`Runs · ${runsFlow?.name ?? ''}`"
      description="Recent execution logs and per-step outputs."
      @update:open="(val) => (runsOpen = val)"
    >
      <div v-if="loadingRuns" class="py-8 text-center text-xs text-faint">Loading runs...</div>
      <div v-else-if="runs.length === 0" class="py-8 text-center text-xs text-faint">
        No executions recorded yet.
      </div>
      <div v-else class="space-y-3">
        <div
          v-for="run in runs"
          :key="run.id"
          class="space-y-2 rounded-[8px] border border-line bg-subtle p-3 text-xs"
        >
          <div class="flex items-center justify-between gap-2">
            <Badge
              dot
              :variant="
                run.status === 'success' ? 'positive' : run.status === 'error' ? 'negative' : 'neutral'
              "
            >
              {{ run.status }}
            </Badge>
            <span class="font-mono text-[11px] tabular-nums text-faint">
              {{ run.duration_ms }}ms · {{ run.created_at }}
            </span>
          </div>
          <p v-if="run.error" class="text-negative-ink">{{ run.error }}</p>
          <div v-for="step in run.steps_output" :key="step.index" class="rounded-[6px] border border-rule bg-surface p-2">
            <div class="flex items-center justify-between text-[11px]">
              <span class="font-medium text-ink">{{ step.name }}</span>
              <span class="font-mono text-faint">{{ step.type }} · {{ step.duration_ms }}ms</span>
            </div>
            <pre
              v-if="step.output || step.error"
              class="mt-1 max-h-32 overflow-auto font-mono text-[10.5px] text-muted"
            >{{ step.error || JSON.stringify(step.output, null, 2) }}</pre>
          </div>
        </div>
      </div>
    </Sheet>

    <Dialog
      :open="Boolean(deleteTarget)"
      :title="`Delete flow ${deleteTarget?.name ?? ''}?`"
      description="This permanently deletes the flow and its run history."
      @update:open="(open) => !open && (deleteTarget = null)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="deleteTarget = null">Cancel</Button>
        <Button variant="destructive" @click="confirmDelete">Delete Flow</Button>
      </div>
    </Dialog>
  </div>
</template>
