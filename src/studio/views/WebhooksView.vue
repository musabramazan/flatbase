<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import {
  CheckCircle2,
  History,
  Lock,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
  XCircle,
} from "lucide-vue-next";
import type { CmsTenant, CmsWebhook, CmsWebhookDelivery, WebhookAction, WebhookMethod } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Select from "@/components/ui/Select.vue";
import Sheet from "@/components/ui/Sheet.vue";
import Switch from "@/components/ui/Switch.vue";
import Textarea from "@/components/ui/Textarea.vue";

const schemaStore = useSchemaStore();

const ALL_ACTIONS: WebhookAction[] = ["create", "update", "delete", "upload", "ddl"];

const webhooks = ref<CmsWebhook[]>([]);
const tenants = ref<CmsTenant[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);

const tenantNameMap = computed(() => {
  const m = new Map<string, string>();
  for (const t of tenants.value) m.set(t.id, t.name);
  return m;
});

const testingId = ref<string | null>(null);
const lastPingById = reactive<Record<string, CmsWebhookDelivery | undefined>>({});
const deleteTarget = ref<CmsWebhook | null>(null);
const deletingWebhook = ref(false);

const editorOpen = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref<string | null>(null);

const form = reactive({
  name: "",
  tenant_id: "__global__",
  url: "",
  method: "POST" as WebhookMethod,
  active: true,
  collections: ["*"] as string[],
  actions: ["create", "update", "delete"] as WebhookAction[],
  headersText: "{}",
  secret: "",
  clearSecret: false,
});

const deliveriesOpen = ref(false);
const deliveriesHook = ref<CmsWebhook | null>(null);
const deliveries = ref<CmsWebhookDelivery[]>([]);
const retryingDeliveryId = ref<string | null>(null);
const loadingDeliveries = ref(false);

const availableCollections = computed(() => {
  const names = schemaStore.userCollections.value.map((c) => c.collection);
  return ["*", ...names, "_cms_files"];
});

async function fetchWebhooks() {
  loading.value = true;
  error.value = null;
  try {
    const res = await apiFetch<{ data: CmsWebhook[] }>("/api/webhooks");
    webhooks.value = res.data;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load webhooks.";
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
  fetchWebhooks();
  void fetchTenants();
});

function openCreate() {
  editingId.value = null;
  formError.value = null;
  form.name = "";
  form.tenant_id = "__global__";
  form.url = "";
  form.method = "POST";
  form.active = true;
  form.collections = ["*"];
  form.actions = ["create", "update", "delete"];
  form.headersText = "{}";
  form.secret = "";
  form.clearSecret = false;
  editorOpen.value = true;
}

function openEdit(hook: CmsWebhook) {
  editingId.value = hook.id;
  formError.value = null;
  form.name = hook.name;
  form.tenant_id = hook.tenant_id ?? "__global__";
  form.url = hook.url;
  form.method = hook.method;
  form.active = hook.status === "active";
  form.collections = [...hook.collections];
  form.actions = [...hook.actions];
  form.headersText = JSON.stringify(hook.headers ?? {}, null, 2);
  form.secret = "";
  form.clearSecret = false;
  editorOpen.value = true;
}

function toggleCollection(col: string) {
  if (col === "*") {
    form.collections = ["*"];
    return;
  }
  const withoutStar = form.collections.filter((c) => c !== "*");
  if (withoutStar.includes(col)) {
    const next = withoutStar.filter((c) => c !== col);
    form.collections = next.length > 0 ? next : ["*"];
  } else {
    form.collections = [...withoutStar, col];
  }
}

function toggleAction(action: WebhookAction) {
  if (form.actions.includes(action)) {
    if (form.actions.length <= 1) return;
    form.actions = form.actions.filter((a) => a !== action);
  } else {
    form.actions = [...form.actions, action];
  }
}

function generateSecret() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  form.secret = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  form.clearSecret = false;
}

async function saveWebhook() {
  if (saving.value) return;
  formError.value = null;

  let parsedHeaders: Record<string, string> = {};
  const trimmedHeaders = form.headersText.trim();
  if (trimmedHeaders) {
    try {
      const obj = JSON.parse(trimmedHeaders);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        formError.value = "Headers must be a valid JSON object.";
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        parsedHeaders[k] = String(v);
      }
    } catch {
      formError.value = "Headers must be valid JSON.";
      return;
    }
  }

  saving.value = true;
  try {
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      tenant_id: form.tenant_id === "__global__" ? null : form.tenant_id,
      url: form.url.trim(),
      method: form.method,
      status: form.active ? "active" : "inactive",
      collections: form.collections,
      actions: form.actions,
      headers: parsedHeaders,
    };

    if (form.clearSecret) {
      payload.secret = null;
    } else if (form.secret.trim()) {
      payload.secret = form.secret.trim();
    }

    if (editingId.value) {
      await apiFetch(`/api/webhooks/${editingId.value}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    } else {
      await apiFetch("/api/webhooks", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }

    editorOpen.value = false;
    await fetchWebhooks();
  } catch (err) {
    formError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to save webhook.";
  } finally {
    saving.value = false;
  }
}

async function toggleWebhookStatus(hook: CmsWebhook, nextActive: boolean) {
  try {
    const res = await apiFetch<{ data: CmsWebhook }>(`/api/webhooks/${hook.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: nextActive ? "active" : "inactive" }),
    });
    webhooks.value = webhooks.value.map((w) => (w.id === hook.id ? res.data : w));
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to update webhook.";
  }
}

async function sendTestPing(hook: CmsWebhook) {
  testingId.value = hook.id;
  error.value = null;
  try {
    const res = await apiFetch<{ data: CmsWebhookDelivery }>(`/api/webhooks/${hook.id}/test`, {
      method: "POST",
    });
    lastPingById[hook.id] = res.data;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Test ping failed.";
  } finally {
    testingId.value = null;
  }
}

async function confirmDeleteWebhook() {
  if (!deleteTarget.value || deletingWebhook.value) return;
  deletingWebhook.value = true;
  try {
    await apiFetch(`/api/webhooks/${deleteTarget.value.id}`, { method: "DELETE" });
    deleteTarget.value = null;
    await fetchWebhooks();
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to delete webhook.";
  } finally {
    deletingWebhook.value = false;
  }
}

async function openDeliveries(hook: CmsWebhook) {
  deliveriesHook.value = hook;
  deliveriesOpen.value = true;
  loadingDeliveries.value = true;
  try {
    const res = await apiFetch<{ data: CmsWebhookDelivery[] }>(
      `/api/webhooks/${hook.id}/deliveries`
    );
    deliveries.value = res.data;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load deliveries.";
    deliveries.value = [];
  } finally {
    loadingDeliveries.value = false;
  }
}
async function retryDelivery(del: CmsWebhookDelivery) {
  if (!deliveriesHook.value || retryingDeliveryId.value) return;
  retryingDeliveryId.value = del.id;
  error.value = null;
  try {
    const res = await apiFetch<{ data: CmsWebhookDelivery }>(
      `/api/webhooks/${encodeURIComponent(deliveriesHook.value.id)}/deliveries/${encodeURIComponent(del.id)}/retry`,
      { method: "POST" }
    );
    deliveries.value = [res.data, ...deliveries.value];
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to retry delivery.";
  } finally {
    retryingDeliveryId.value = null;
  }
}
</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Header -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">Webhooks</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Trigger non-blocking HMAC-signed HTTP webhooks via <code class="font-mono">waitUntil</code> on data, asset, and schema changes.
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Button variant="outline" size="md" :disabled="loading" @click="fetchWebhooks">
          <RefreshCw :class="['h-3.5 w-3.5', loading && 'animate-spin']" />
          <span>Refresh</span>
        </Button>
        <Button size="md" @click="openCreate">
          <Plus class="h-3.5 w-3.5" />
          <span>New Webhook</span>
        </Button>
      </div>
    </div>

    <div
      v-if="error"
      class="rounded-[6px] border border-negative-border bg-negative-bg px-4 py-2.5 text-xs text-negative-ink"
    >
      {{ error }}
    </div>

    <!-- Empty State -->
    <Card
      v-if="!loading && webhooks.length === 0"
      class="flex flex-col items-center justify-center py-14 text-center"
    >
      <Webhook class="h-8 w-8 text-control" />
      <p class="mt-3 text-sm font-medium text-ink">No webhooks configured</p>
      <p class="mt-1 max-w-sm text-xs text-faint">
        Subscribe external Workers, CI pipelines, or search indexers to D1 writes and R2 uploads.
      </p>
      <Button size="md" class="mt-4" @click="openCreate">
        <Plus class="h-3.5 w-3.5" />
        <span>Create Webhook</span>
      </Button>
    </Card>

    <!-- Webhooks List -->
    <div v-else class="space-y-3">
      <Card v-for="hook in webhooks" :key="hook.id" class="p-4">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="min-w-0 flex-1 space-y-2">
            <div class="flex flex-wrap items-center gap-2.5">
              <Switch
                :model-value="hook.status === 'active'"
                @update:model-value="(val) => toggleWebhookStatus(hook, val)"
              />
              <h2 class="text-[15px] font-semibold text-ink">{{ hook.name }}</h2>
              <Badge v-if="hook.tenant_id" variant="neutral" class="text-[10px]">
                {{ tenantNameMap.get(hook.tenant_id) ?? hook.tenant_id.slice(0, 8) }}
              </Badge>
              <Badge :variant="hook.status === 'active' ? 'positive' : 'neutral'" class="text-[10px]">
                {{ hook.status }}
              </Badge>
              <Badge v-if="hook.has_secret" variant="accent" class="gap-1 font-mono text-[10px]">
                <Lock class="h-2.5 w-2.5" />
                <span>HMAC-SHA256</span>
              </Badge>
            </div>

            <div class="flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
              <Badge variant="outline" class="font-mono text-[10px]">{{ hook.method }}</Badge>
              <span class="truncate">{{ hook.url }}</span>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
              <span class="text-faint">Collections:</span>
              <Badge v-for="col in hook.collections" :key="col" variant="neutral" class="font-mono">
                {{ col === "*" ? "* (all)" : col }}
              </Badge>
              <span class="ml-2 text-faint">Actions:</span>
              <Badge v-for="act in hook.actions" :key="act" variant="outline" class="font-mono">
                {{ act }}
              </Badge>
            </div>

            <div
              v-if="lastPingById[hook.id]"
              class="inline-flex items-center gap-2 rounded-[6px] border border-line bg-subtle px-2.5 py-1 text-xs"
            >
              <CheckCircle2
                v-if="lastPingById[hook.id]!.success"
                class="h-3.5 w-3.5 text-positive"
              />
              <XCircle v-else class="h-3.5 w-3.5 text-negative" />
              <span class="font-mono">
                {{ lastPingById[hook.id]!.response_status ?? "ERR" }} ·
                {{ lastPingById[hook.id]!.duration_ms }}ms
              </span>
              <span v-if="lastPingById[hook.id]!.error" class="text-negative-ink">
                {{ lastPingById[hook.id]!.error }}
              </span>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              :disabled="testingId === hook.id"
              @click="sendTestPing(hook)"
            >
              <Play class="h-3 w-3" />
              <span>{{ testingId === hook.id ? "Pinging..." : "Test Ping" }}</span>
            </Button>
            <Button variant="outline" size="sm" @click="openDeliveries(hook)">
              <History class="h-3 w-3" />
              <span>Deliveries</span>
            </Button>
            <Button variant="outline" size="sm" @click="openEdit(hook)">
              <Pencil class="h-3 w-3" />
              <span>Edit</span>
            </Button>

            <Button
              variant="ghost"
              size="icon"
              aria-label="Delete webhook"
              @click="deleteTarget = hook"
            >
              <Trash2 class="h-3.5 w-3.5 text-negative" />
            </Button>
          </div>
        </div>
      </Card>
    </div>

    <!-- Create / Edit Webhook Sheet -->
    <Sheet
      :open="editorOpen"
      :title="editingId ? 'Edit Webhook' : 'New Webhook'"
      description="Configure target URL, subscribed collections/actions, and HMAC signing."
      @update:open="(val) => (editorOpen = val)"
    >
      <form id="webhook-form" class="space-y-4" @submit.prevent="saveWebhook">
        <div
          v-if="formError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ formError }}
        </div>

        <div class="space-y-1.5">
          <Label>Name</Label>
          <Input v-model="form.name" placeholder="e.g. Rebuild Astro Frontend" required />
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
        </div>

        <div class="grid grid-cols-[110px_1fr] gap-2">
          <div class="space-y-1.5">
            <Label>Method</Label>
            <Select
              v-model="form.method"
              :options="[
                { label: 'POST', value: 'POST' },
                { label: 'PUT', value: 'PUT' },
                { label: 'PATCH', value: 'PATCH' },
              ]"
            />
          </div>
          <div class="space-y-1.5">
            <Label>Endpoint URL</Label>
            <Input v-model="form.url" placeholder="https://example.com/webhook" class="font-mono text-xs" required />
          </div>
        </div>

        <div class="flex items-center justify-between rounded-[6px] border border-line bg-subtle px-3 py-2">
          <span class="text-xs font-medium text-ink">Webhook enabled</span>
          <Switch v-model="form.active" />
        </div>

        <div class="space-y-1.5">
          <Label>Collections</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="col in availableCollections"
              :key="col"
              type="button"
              @click="toggleCollection(col)"
              :class="[
                'h-7 rounded-[6px] border px-2.5 font-mono text-xs transition-colors cursor-pointer',
                form.collections.includes(col)
                  ? 'border-primary bg-primary text-primary-ink'
                  : 'border-line bg-subtle text-muted hover:text-ink',
              ]"
            >
              {{ col === "*" ? "* All" : col }}
            </button>
          </div>
        </div>

        <div class="space-y-1.5">
          <Label>Actions</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="act in ALL_ACTIONS"
              :key="act"
              type="button"
              @click="toggleAction(act)"
              :class="[
                'h-7 rounded-[6px] border px-2.5 font-mono text-xs transition-colors cursor-pointer',
                form.actions.includes(act)
                  ? 'border-accent bg-accent-soft font-medium text-accent-ink'
                  : 'border-line bg-subtle text-muted hover:text-ink',
              ]"
            >
              {{ act }}
            </button>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <Label>Signing Secret (HMAC-SHA256)</Label>
            <button
              type="button"
              @click="generateSecret"
              class="text-[11px] font-medium text-accent hover:underline cursor-pointer"
            >
              Generate hex key
            </button>
          </div>
          <Input
            v-model="form.secret"
            type="text"
            :placeholder="editingId ? 'Leave blank to keep existing secret' : 'Optional signing secret'"
            class="font-mono text-xs"
          />
          <label v-if="editingId" class="flex items-center gap-2 text-[11px] text-muted cursor-pointer">
            <Checkbox v-model="form.clearSecret" aria-label="Remove signing secret" />
            <span>Remove signing secret</span>
          </label>
        </div>

        <div class="space-y-1.5">
          <Label>Custom Headers (JSON)</Label>
          <Textarea v-model="form.headersText" :rows="3" class="font-mono text-xs" />
        </div>
      </form>

      <template #footer>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="editorOpen = false">Cancel</Button>
          <Button type="submit" form="webhook-form" :disabled="saving">
            {{ saving ? "Saving..." : editingId ? "Save Changes" : "Create Webhook" }}
          </Button>
        </div>
      </template>
    </Sheet>

    <!-- Delivery History Sheet -->
    <Sheet
      :open="deliveriesOpen"
      :title="`Deliveries · ${deliveriesHook?.name ?? ''}`"
      :description="deliveriesHook?.url"
      @update:open="(val) => (deliveriesOpen = val)"
    >
      <div v-if="loadingDeliveries" class="space-y-2">
        <div v-for="n in 4" :key="n" class="h-16 rounded-[6px] bg-raised/70" />
      </div>

      <div v-else-if="deliveries.length === 0" class="py-10 text-center text-xs text-faint">
        No deliveries recorded yet for this webhook. Click Test Ping to verify delivery.
      </div>

      <div v-else class="space-y-2.5">
        <div
          v-for="del in deliveries"
          :key="del.id"
          class="space-y-1.5 rounded-[8px] border border-line bg-subtle p-3 text-xs"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Badge :variant="del.success ? 'positive' : 'negative'" class="font-mono text-[10px]">
                {{ del.response_status ?? "ERR" }}
              </Badge>
              <span class="font-mono font-medium text-ink">{{ del.event }}</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="tabular-nums text-[11px] text-faint">{{ del.duration_ms }} ms</span>
              <button
                type="button"
                class="rounded-[4px] border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink transition-colors hover:bg-raised disabled:opacity-50"
                :disabled="retryingDeliveryId === del.id"
                @click="retryDelivery(del)"
              >
                {{ retryingDeliveryId === del.id ? "Retrying..." : "Retry" }}
              </button>
            </div>
          </div>

          <p class="font-mono text-[11px] text-faint">{{ del.created_at }}</p>

          <p v-if="del.error" class="font-mono text-[11px] text-negative-ink">
            Error: {{ del.error }}
          </p>
          <pre
            v-if="del.response_body"
            class="max-h-24 overflow-auto rounded border border-line bg-surface p-2 font-mono text-[10px] text-muted"
          >{{ del.response_body }}</pre>
        </div>
      </div>
    </Sheet>

    <Dialog
      :open="Boolean(deleteTarget)"
      :title="`Delete webhook ${deleteTarget?.name ?? ''}?`"
      description="This permanently removes the webhook subscription and its delivery history."
      @update:open="(open) => !open && (deleteTarget = null)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="deleteTarget = null">Cancel</Button>
        <Button variant="destructive" :disabled="deletingWebhook" @click="confirmDeleteWebhook">
          {{ deletingWebhook ? "Deleting..." : "Delete Webhook" }}
        </Button>
      </div>
    </Dialog>
  </div>
</template>
