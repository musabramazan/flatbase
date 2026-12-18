<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { Check, Copy, Mail, Plus, RefreshCw, Shield, Trash2, UserPlus } from "lucide-vue-next";
import type {
  CmsPermission,
  CmsPolicy,
  CmsRole,
  CmsTenant,
  CmsUserRecord,
  CollectionSchema,
  CrudAction,
} from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useSchemaStore } from "@/stores/schema";
import { useAuthStore } from "@/stores/auth";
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
import PermissionDrawer from "@/components/PermissionDrawer.vue";

const schemaStore = useSchemaStore();
const auth = useAuthStore();

const activeTab = ref<"matrix" | "roles" | "users" | "tenants">("matrix");
const loading = ref(false);
const error = ref<string | null>(null);

const roles = ref<CmsRole[]>([]);
const policies = ref<CmsPolicy[]>([]);
const permissions = ref<CmsPermission[]>([]);
const users = ref<CmsUserRecord[]>([]);
const tenants = ref<CmsTenant[]>([]);
const tenantDialogOpen = ref(false);
const tenantForm = reactive({ name: "", slug: "" });
const savingTenant = ref(false);
const tenantError = ref<string | null>(null);

const selectedPolicyId = ref<string>("public_policy");

// Delete Confirmation Modal state
const deleteConfirm = ref<{
  kind: "role" | "policy" | "user";
  id: string;
  label: string;
} | null>(null);
const deletingTarget = ref(false);

// Permission Drawer state
const permDrawerOpen = ref(false);
const permCollection = ref<CollectionSchema | null>(null);
const permAction = ref<CrudAction>("read");
const permExisting = ref<CmsPermission | null>(null);

// Role Sheet state
const roleSheetOpen = ref(false);
const editingRole = ref<CmsRole | null>(null);
const roleForm = reactive({
  name: "",
  description: "",
  admin_access: false,
  policy_ids: [] as string[],
});

// Policy Sheet state
const policySheetOpen = ref(false);
const policyForm = reactive({
  name: "",
  description: "",
  app_access: true,
});

// User Sheet state
const userSheetOpen = ref(false);
const editingUser = ref<CmsUserRecord | null>(null);
const userForm = reactive({
  email: "",
  password: "",
  first_name: "",
  last_name: "",
  role_id: "public",
  status: "active" as "active" | "suspended" | "invited",
});

const savingModal = ref(false);
const modalError = ref<string | null>(null);

interface InviteRecord {
  id: string;
  email: string;
  role_id: string;
  role_name: string;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

const invites = ref<InviteRecord[]>([]);
const inviteDialogOpen = ref(false);
const inviteForm = reactive({
  email: "",
  role_id: "admin",
  expires_in_days: "7",
});
const inviting = ref(false);
const inviteError = ref<string | null>(null);
const generatedInviteUrl = ref<string | null>(null);
const copiedInviteUrl = ref(false);

const invitableRoleOptions = computed(() =>
  roles.value.filter((r) => r.id !== "public").map((r) => ({ label: r.name, value: r.id }))
);

const pendingInvites = computed(() =>
  invites.value.filter((i) => !i.accepted_at && new Date(i.expires_at).getTime() > Date.now())
);

const ACTIONS: CrudAction[] = ["create", "read", "update", "delete"];

const selectedPolicy = computed(
  () => policies.value.find((p) => p.id === selectedPolicyId.value) ?? policies.value[0] ?? null
);

const roleOptions = computed(() =>
  roles.value.map((r) => ({ label: r.name, value: r.id }))
);

async function loadAll() {
  loading.value = true;
  error.value = null;
  try {
    const [rolesRes, policiesRes, permsRes, usersRes, invitesRes, tenantsRes] = await Promise.all([
      apiFetch<{ data: CmsRole[] }>("/api/roles"),
      apiFetch<{ data: CmsPolicy[] }>("/api/policies"),
      apiFetch<{ data: CmsPermission[] }>("/api/permissions"),
      apiFetch<{ data: CmsUserRecord[] }>("/api/users"),
      apiFetch<{ data: InviteRecord[] }>("/api/invites").catch(() => ({ data: [] as InviteRecord[] })),
      apiFetch<{ data: CmsTenant[] }>("/api/tenants").catch(() => ({ data: [] as CmsTenant[] })),
    ]);
    roles.value = rolesRes.data;
    policies.value = policiesRes.data;
    permissions.value = permsRes.data;
    users.value = usersRes.data;
    invites.value = invitesRes.data;
    tenants.value = tenantsRes.data;

    if (!policies.value.some((p) => p.id === selectedPolicyId.value) && policies.value.length > 0) {
      selectedPolicyId.value = policies.value[0]!.id;
    }
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to load access control.";
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  loadAll().catch(() => {});
});

function findPermission(collection: string, action: CrudAction): CmsPermission | null {
  if (!selectedPolicy.value) return null;
  return (
    permissions.value.find(
      (p) =>
        p.policy_id === selectedPolicy.value!.id &&
        p.collection === collection &&
        p.action === action
    ) ?? null
  );
}

function cellState(collection: string, action: CrudAction): "admin" | "none" | "full" | "custom" {
  if (selectedPolicy.value?.admin_access) return "admin";
  const perm = findPermission(collection, action);
  if (!perm) return "none";

  const hasCustomFields = Array.isArray(perm.fields) && !perm.fields.includes("*");
  const hasFilter = Boolean(perm.permissions && Object.keys(perm.permissions).length > 0);
  const hasValidation = Boolean(perm.validation && Object.keys(perm.validation).length > 0);
  const hasPresets = Boolean(perm.presets && Object.keys(perm.presets).length > 0);
  return hasCustomFields || hasFilter || hasValidation || hasPresets ? "custom" : "full";
}

function openPermissionCell(col: CollectionSchema, action: CrudAction) {
  if (selectedPolicy.value?.admin_access) return;
  permCollection.value = col;
  permAction.value = action;
  permExisting.value = findPermission(col.collection, action);
  permDrawerOpen.value = true;
}

function openCreateRole() {
  editingRole.value = null;
  roleForm.name = "";
  roleForm.description = "";
  roleForm.admin_access = false;
  roleForm.policy_ids = [];
  modalError.value = null;
  roleSheetOpen.value = true;
}

function openEditRole(role: CmsRole) {
  editingRole.value = role;
  roleForm.name = role.name;
  roleForm.description = role.description ?? "";
  roleForm.admin_access = role.admin_access;
  roleForm.policy_ids = [...role.policy_ids];
  modalError.value = null;
  roleSheetOpen.value = true;
}

function toggleRolePolicy(policyId: string) {
  if (roleForm.policy_ids.includes(policyId)) {
    roleForm.policy_ids = roleForm.policy_ids.filter((id) => id !== policyId);
  } else {
    roleForm.policy_ids = [...roleForm.policy_ids, policyId];
  }
}

async function saveRole() {
  savingModal.value = true;
  modalError.value = null;
  try {
    if (editingRole.value) {
      await apiFetch(`/api/roles/${editingRole.value.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: roleForm.name,
          description: roleForm.description || null,
          admin_access: roleForm.admin_access,
          policy_ids: roleForm.policy_ids,
        }),
      });
    } else {
      await apiFetch("/api/roles", {
        method: "POST",
        body: JSON.stringify({
          name: roleForm.name,
          description: roleForm.description || null,
          admin_access: roleForm.admin_access,
          policy_ids: roleForm.policy_ids,
        }),
      });
    }
    roleSheetOpen.value = false;
    await loadAll();
  } catch (err) {
    modalError.value = err instanceof Error ? err.message : "Failed to save role.";
  } finally {
    savingModal.value = false;
  }
}

function requestDeleteRole(role: CmsRole) {
  deleteConfirm.value = { kind: "role", id: role.id, label: `role "${role.name}"` };
}

function openCreatePolicy() {
  policyForm.name = "";
  policyForm.description = "";
  policyForm.app_access = true;
  modalError.value = null;
  policySheetOpen.value = true;
}

async function savePolicy() {
  savingModal.value = true;
  modalError.value = null;
  try {
    const res = await apiFetch<{ data: CmsPolicy }>("/api/policies", {
      method: "POST",
      body: JSON.stringify({
        name: policyForm.name,
        description: policyForm.description || null,
        app_access: policyForm.app_access,
      }),
    });
    policySheetOpen.value = false;
    selectedPolicyId.value = res.data.id;
    await loadAll();
  } catch (err) {
    modalError.value = err instanceof Error ? err.message : "Failed to create policy.";
  } finally {
    savingModal.value = false;
  }
}

function requestDeletePolicy(policy: CmsPolicy) {
  deleteConfirm.value = { kind: "policy", id: policy.id, label: `policy "${policy.name}"` };
}

function openCreateUser() {
  editingUser.value = null;
  userForm.email = "";
  userForm.password = "";
  userForm.first_name = "";
  userForm.last_name = "";
  userForm.role_id = roles.value.find((r) => !r.admin_access && r.id !== "public")?.id ?? "admin";
  userForm.status = "active";
  modalError.value = null;
  userSheetOpen.value = true;
}

function openEditUser(user: CmsUserRecord) {
  editingUser.value = user;
  userForm.email = user.email;
  userForm.password = "";
  userForm.first_name = user.first_name ?? "";
  userForm.last_name = user.last_name ?? "";
  userForm.role_id = user.role_id;
  userForm.status = user.status;
  modalError.value = null;
  userSheetOpen.value = true;
}

async function saveUser() {
  savingModal.value = true;
  modalError.value = null;
  try {
    if (editingUser.value) {
      const payload: Record<string, unknown> = {
        email: userForm.email,
        first_name: userForm.first_name || null,
        last_name: userForm.last_name || null,
        role_id: userForm.role_id,
        status: userForm.status,
      };
      if (userForm.password.trim()) {
        payload.password = userForm.password;
      }
      await apiFetch(`/api/users/${editingUser.value.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    } else {
      await apiFetch("/api/users", {
        method: "POST",
        body: JSON.stringify({
          email: userForm.email,
          password: userForm.password,
          first_name: userForm.first_name || null,
          last_name: userForm.last_name || null,
          role_id: userForm.role_id,
          status: userForm.status,
        }),
      });
    }
    userSheetOpen.value = false;
    await loadAll();
  } catch (err) {
    modalError.value = err instanceof Error ? err.message : "Failed to save user.";
  } finally {
    savingModal.value = false;
  }
}

function requestDeleteUser(user: CmsUserRecord) {
  deleteConfirm.value = { kind: "user", id: user.id, label: `user "${user.email}"` };
}

async function confirmDeleteTarget() {
  if (!deleteConfirm.value || deletingTarget.value) return;
  deletingTarget.value = true;
  const target = deleteConfirm.value;
  try {
    const endpoint =
      target.kind === "role"
        ? `/api/roles/${target.id}`
        : target.kind === "policy"
          ? `/api/policies/${target.id}`
          : `/api/users/${target.id}`;
    await apiFetch(endpoint, { method: "DELETE" });
    deleteConfirm.value = null;
    await loadAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : `Failed to delete ${target.kind}.`;
  } finally {
    deletingTarget.value = false;
  }
}
function openInviteDialog() {
  inviteError.value = null;
  generatedInviteUrl.value = null;
  inviteForm.email = "";
  inviteForm.role_id = invitableRoleOptions.value[0]?.value ?? "admin";
  inviteForm.expires_in_days = "7";
  inviteDialogOpen.value = true;
}

async function handleCreateInvite() {
  if (!inviteForm.email.trim() || inviting.value) return;
  inviting.value = true;
  inviteError.value = null;
  generatedInviteUrl.value = null;
  try {
    const res = await apiFetch<{ data: { invite_url: string } }>("/api/invites", {
      method: "POST",
      body: JSON.stringify({
        email: inviteForm.email.trim(),
        role_id: inviteForm.role_id,
        expires_in_days: Number(inviteForm.expires_in_days),
      }),
    });
    generatedInviteUrl.value = res.data.invite_url;
    await loadAll();
  } catch (err) {
    inviteError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to create invite.";
  } finally {
    inviting.value = false;
  }
}

async function copyInviteUrl() {
  if (!generatedInviteUrl.value) return;
  await navigator.clipboard.writeText(generatedInviteUrl.value);
  copiedInviteUrl.value = true;
  setTimeout(() => {
    copiedInviteUrl.value = false;
  }, 1500);
}

async function revokeInvite(id: string) {
  try {
    await apiFetch(`/api/invites/${encodeURIComponent(id)}`, { method: "DELETE" });
    invites.value = invites.value.filter((i) => i.id !== id);
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to revoke invite.";
  }
}

async function handleCreateTenant() {
  if (!tenantForm.name.trim() || !tenantForm.slug.trim() || savingTenant.value) return;
  savingTenant.value = true;
  tenantError.value = null;
  try {
    await apiFetch("/api/tenants", {
      method: "POST",
      body: JSON.stringify({
        name: tenantForm.name.trim(),
        slug: tenantForm.slug.trim().toLowerCase(),
      }),
    });
    tenantForm.name = "";
    tenantForm.slug = "";
    tenantDialogOpen.value = false;
    await loadAll();
  } catch (err) {
    tenantError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to create tenant.";
  } finally {
    savingTenant.value = false;
  }
}

async function toggleTenantStatus(tenant: CmsTenant) {
  const nextStatus = tenant.status === "active" ? "suspended" : "active";
  try {
    await apiFetch(`/api/tenants/${encodeURIComponent(tenant.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: nextStatus }),
    });
    tenant.status = nextStatus;
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to update tenant.";
  }
}

async function deleteTenant(tenant: CmsTenant) {
  try {
    await apiFetch(`/api/tenants/${encodeURIComponent(tenant.id)}`, { method: "DELETE" });
    tenants.value = tenants.value.filter((t) => t.id !== tenant.id);
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to delete tenant.";
  }
}

</script>

<template>
  <div class="mx-auto max-w-[1240px] space-y-5">
    <!-- Title Row -->
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-[20px] font-semibold tracking-tight text-ink">Access Control</h1>
        <p class="mt-0.5 text-[13px] text-muted">
          Configure roles, policies, field allowlists, and row-level SQL filters across your D1 collections.
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Button variant="outline" size="md" :disabled="loading" @click="loadAll">
          <RefreshCw :class="['h-3.5 w-3.5', loading && 'animate-spin']" />
          <span>Refresh</span>
        </Button>
        <Button v-if="activeTab === 'roles'" size="md" @click="openCreateRole">
          <Plus class="h-3.5 w-3.5" />
          <span>New Role</span>
        </Button>
        <template v-else-if="activeTab === 'users'">
          <Button variant="outline" size="md" @click="openInviteDialog">
            <Mail class="h-3.5 w-3.5" />
            <span>Invite User</span>
          </Button>
          <Button size="md" @click="openCreateUser">
            <UserPlus class="h-3.5 w-3.5" />
            <span>New User</span>
          </Button>
        </template>
        <Button v-else-if="activeTab === 'tenants'" size="md" @click="tenantDialogOpen = true">
          <Plus class="h-3.5 w-3.5" />
          <span>New Tenant</span>
        </Button>
      </div>
    </div>

    <div
      v-if="error"
      class="rounded-[6px] border border-negative-border bg-negative-bg px-4 py-2.5 text-[13px] text-negative-ink"
    >
      {{ error }}
    </div>

    <!-- Underline Tabs -->
    <div class="flex items-center gap-6 border-b border-rule text-[13px]">
      <button
        v-for="tab in [
          { id: 'matrix', label: 'Permission Matrix' },
          { id: 'roles', label: 'Roles & Policies' },
          { id: 'users', label: `Users (${users.length})` },
          { id: 'tenants', label: `Tenants (${tenants.length})` },
        ]"
        :key="tab.id"
        type="button"
        @click="activeTab = tab.id as 'matrix' | 'roles' | 'users' | 'tenants'"
        :class="[
          'relative pb-2.5 transition-colors cursor-pointer',
          activeTab === tab.id
            ? 'font-semibold text-ink'
            : 'text-muted hover:text-ink',
        ]"
      >
        <span>{{ tab.label }}</span>
        <span
          v-if="activeTab === tab.id"
          class="absolute inset-x-0 bottom-0 h-[2px] bg-accent"
        />
      </button>
    </div>

    <!-- Tab 1: Permission Matrix -->
    <div v-if="activeTab === 'matrix'" class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="policy in policies"
            :key="policy.id"
            type="button"
            @click="selectedPolicyId = policy.id"
            :class="[
              'inline-flex h-8 items-center gap-1.5 rounded-[6px] border px-3 text-xs font-medium transition-colors cursor-pointer',
              selectedPolicy?.id === policy.id
                ? 'border-primary bg-primary text-primary-ink'
                : 'border-line bg-surface text-muted hover:border-control hover:text-ink',
            ]"
          >
            <Shield class="h-3.5 w-3.5" />
            <span>{{ policy.name }}</span>
          </button>
        </div>

        <Button variant="outline" size="sm" @click="openCreatePolicy">
          <Plus class="h-3.5 w-3.5" />
          <span>New Policy</span>
        </Button>
      </div>

      <Card class="overflow-hidden">
        <div
          v-if="selectedPolicy?.admin_access"
          class="border-b border-rule bg-subtle px-5 py-2.5 text-xs text-muted"
        >
          <span class="font-medium text-ink">{{ selectedPolicy.name }}</span> has
          <span class="font-mono text-ink">admin_access = true</span> and bypasses per-collection restrictions.
        </div>

        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                <th class="px-5 font-medium">Collection</th>
                <th v-for="act in ACTIONS" :key="act" class="w-32 px-4 text-center font-medium capitalize">
                  {{ act }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-rule">
              <tr
                v-for="col in schemaStore.userCollections.value"
                :key="col.collection"
                class="h-11 transition-colors hover:bg-subtle"
              >
                <td class="px-5">
                  <span class="font-mono text-xs font-medium text-ink">
                    {{ col.collection }}
                  </span>
                  <span v-if="col.note" class="ml-2 text-xs text-faint">{{ col.note }}</span>
                </td>

                <td v-for="act in ACTIONS" :key="act" class="px-4 text-center">
                  <button
                    type="button"
                    :disabled="selectedPolicy?.admin_access"
                    @click="openPermissionCell(col, act)"
                    :class="[
                      'inline-flex h-7 min-w-[78px] items-center justify-center gap-1.5 rounded-[6px] border px-2 text-xs font-medium transition-colors',
                      selectedPolicy?.admin_access
                        ? 'border-line bg-subtle text-muted cursor-default'
                        : 'cursor-pointer hover:border-ink',
                      cellState(col.collection, act) === 'full' || cellState(col.collection, act) === 'admin'
                        ? 'border-positive-border bg-positive-bg text-positive-ink'
                        : cellState(col.collection, act) === 'custom'
                          ? 'border-accent-border bg-accent-soft text-accent-ink'
                          : 'border-line bg-surface text-faint',
                    ]"
                  >
                    <span
                      :class="[
                        'h-1.5 w-1.5 rounded-full',
                        cellState(col.collection, act) === 'full' || cellState(col.collection, act) === 'admin'
                          ? 'bg-positive'
                          : cellState(col.collection, act) === 'custom'
                            ? 'bg-accent'
                            : 'bg-control',
                      ]"
                    />
                    <span class="capitalize">
                      {{
                        cellState(col.collection, act) === "admin"
                          ? "Admin"
                          : cellState(col.collection, act)
                      }}
                    </span>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>

    <!-- Tab 2: Roles & Policies -->
    <div v-else-if="activeTab === 'roles'" class="grid items-start gap-6 lg:grid-cols-2">
      <Card class="overflow-hidden">
        <div class="flex items-center justify-between border-b border-rule px-5 py-3.5">
          <h2 class="text-[15px] font-semibold text-ink">Roles</h2>
          <Button variant="outline" size="sm" @click="openCreateRole">
            <Plus class="h-3.5 w-3.5" />
            <span>Add Role</span>
          </Button>
        </div>

        <div class="divide-y divide-rule">
          <div
            v-for="role in roles"
            :key="role.id"
            class="flex items-center justify-between gap-3 px-5 py-3.5"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="text-[13px] font-semibold text-ink">{{ role.name }}</span>
                <Badge v-if="role.admin_access" variant="accent">Admin</Badge>
                <Badge variant="outline" class="font-mono text-[10px]">{{ role.id }}</Badge>
              </div>
              <p class="mt-0.5 truncate text-xs text-muted">
                {{ role.description || "No description" }} · {{ role.policy_ids.length }} policies ·
                {{ role.user_count ?? 0 }} users
              </p>
            </div>

            <div class="flex items-center gap-1.5">
              <Button variant="outline" size="sm" @click="openEditRole(role)">Edit</Button>
              <Button
                v-if="role.id !== 'admin' && role.id !== 'public'"
                variant="ghost"
                size="icon"
                title="Delete role"
                @click="requestDeleteRole(role)"
              >
                <Trash2 class="h-3.5 w-3.5 text-negative" />
              </Button>
            </div>
          </div>
        </div>
      </Card>

      <Card class="overflow-hidden">
        <div class="flex items-center justify-between border-b border-rule px-5 py-3.5">
          <h2 class="text-[15px] font-semibold text-ink">Policies</h2>
          <Button variant="outline" size="sm" @click="openCreatePolicy">
            <Plus class="h-3.5 w-3.5" />
            <span>Add Policy</span>
          </Button>
        </div>

        <div class="divide-y divide-rule">
          <div
            v-for="policy in policies"
            :key="policy.id"
            class="flex items-center justify-between gap-3 px-5 py-3.5"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="text-[13px] font-semibold text-ink">{{ policy.name }}</span>
                <Badge v-if="policy.admin_access" variant="accent">Admin</Badge>
                <Badge variant="outline" class="font-mono text-[10px]">{{ policy.id }}</Badge>
              </div>
              <p class="mt-0.5 truncate text-xs text-muted">
                {{ policy.description || "Custom policy" }}
              </p>
            </div>

            <div class="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                @click="
                  () => {
                    selectedPolicyId = policy.id;
                    activeTab = 'matrix';
                  }
                "
              >
                Permissions
              </Button>
              <Button
                v-if="policy.id !== 'admin_policy' && policy.id !== 'public_policy'"
                variant="ghost"
                size="icon"
                title="Delete policy"
                @click="requestDeletePolicy(policy)"
              >
                <Trash2 class="h-3.5 w-3.5 text-negative" />
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </div>

    <!-- Tab 3: Users -->
    <div v-else-if="activeTab === 'users'" class="space-y-5">
      <div class="border-t border-rule bg-surface">
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                <th class="px-3 font-medium">User</th>
                <th class="px-3 font-medium">Email</th>
                <th class="px-3 font-medium">Role</th>
                <th class="px-3 font-medium">Status</th>
                <th class="w-24 pr-2" aria-label="Row actions" />
              </tr>
            </thead>
            <tbody class="divide-y divide-rule">
              <tr v-if="!loading && users.length === 0">
                <td colspan="5" class="px-5 py-10 text-center text-xs text-faint">
                  No CMS users configured yet.
                </td>
              </tr>
              <tr
                v-for="u in users"
                :key="u.id"
                class="group h-10 cursor-pointer transition-colors hover:bg-subtle"
                @click="openEditUser(u)"
              >
                <td class="px-3 font-medium text-ink">
                  {{ [u.first_name, u.last_name].filter(Boolean).join(" ") || "—" }}
                </td>
                <td class="px-3 font-mono text-xs text-muted">{{ u.email }}</td>
                <td class="px-3">
                  <Badge :variant="u.admin_access ? 'accent' : 'neutral'">{{ u.role_name }}</Badge>
                </td>
                <td class="px-3">
                  <Badge
                    dot
                    :variant="u.status === 'active' ? 'positive' : 'warning'"
                    class="capitalize"
                  >
                    {{ u.status }}
                  </Badge>
                </td>
                <td class="pr-2 text-right" @click.stop>
                  <div
                    class="inline-flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    <Button variant="ghost" size="sm" @click="openEditUser(u)">Edit</Button>
                    <button
                      v-if="u.id !== auth.state.user?.id"
                      type="button"
                      title="Delete user"
                      aria-label="Delete user"
                      class="flex h-6 w-6 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-negative-bg hover:text-negative cursor-pointer"
                      @click="requestDeleteUser(u)"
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

      <!-- Pending Invites -->
      <div v-if="pendingInvites.length > 0" class="space-y-2">
        <h2 class="text-xs font-medium text-faint">Pending Invitations ({{ pendingInvites.length }})</h2>
        <div class="border-t border-rule bg-surface">
          <table class="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
                <th class="px-3 font-medium">Email</th>
                <th class="px-3 font-medium">Role</th>
                <th class="px-3 font-medium">Expires</th>
                <th class="w-20 pr-2" aria-label="Invite actions" />
              </tr>
            </thead>
            <tbody class="divide-y divide-rule">
              <tr
                v-for="inv in pendingInvites"
                :key="inv.id"
                class="group h-10 transition-colors hover:bg-subtle"
              >
                <td class="px-3 font-mono text-xs text-ink">{{ inv.email }}</td>
                <td class="px-3">
                  <Badge variant="outline">{{ inv.role_name }}</Badge>
                </td>
                <td class="px-3 font-mono text-xs tabular-nums text-faint">
                  {{ inv.expires_at.slice(0, 10) }}
                </td>
                <td class="pr-2 text-right">
                  <button
                    type="button"
                    class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-xs text-faint opacity-0 transition-opacity hover:bg-negative-bg hover:text-negative group-hover:opacity-100"
                    @click="revokeInvite(inv.id)"
                  >
                    <Trash2 class="h-3 w-3" />
                    <span>Revoke</span>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Tab 4: Tenants -->
    <div v-else class="border-t border-rule bg-surface">
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-[13px]">
          <thead>
            <tr class="h-8 border-b border-rule bg-surface text-[11px] font-medium text-faint">
              <th class="px-3 font-medium">Tenant</th>
              <th class="px-3 font-medium">Slug</th>
              <th class="px-3 font-medium">Users</th>
              <th class="px-3 font-medium">Status</th>
              <th class="w-32 pr-2" aria-label="Tenant actions" />
            </tr>
          </thead>
          <tbody class="divide-y divide-rule">
            <tr v-if="!loading && tenants.length === 0">
              <td colspan="5" class="px-5 py-10 text-center text-xs text-faint">
                No tenants configured yet. Create a tenant to enable automatic row-level isolation.
              </td>
            </tr>
            <tr
              v-for="t in tenants"
              :key="t.id"
              class="group h-10 transition-colors hover:bg-subtle"
            >
              <td class="px-3 font-medium text-ink">{{ t.name }}</td>
              <td class="px-3 font-mono text-xs text-muted">{{ t.slug }}</td>
              <td class="px-3 font-mono text-xs tabular-nums text-muted">{{ t.user_count ?? 0 }}</td>
              <td class="px-3">
                <Badge
                  dot
                  :variant="t.status === 'active' ? 'positive' : 'negative'"
                  class="capitalize"
                >
                  {{ t.status }}
                </Badge>
              </td>
              <td class="pr-2 text-right">
                <div
                  class="inline-flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <Button variant="ghost" size="sm" @click="toggleTenantStatus(t)">
                    {{ t.status === "active" ? "Suspend" : "Activate" }}
                  </Button>
                  <button
                    type="button"
                    title="Delete tenant"
                    aria-label="Delete tenant"
                    class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-faint hover:bg-negative-bg hover:text-negative"
                    @click="deleteTenant(t)"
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

    <!-- Permission Rule Drawer -->
    <PermissionDrawer
      v-model:open="permDrawerOpen"
      :policy-id="selectedPolicy?.id ?? 'public_policy'"
      :policy-name="selectedPolicy?.name ?? 'Public Policy'"
      :collection="permCollection"
      :action="permAction"
      :existing="permExisting"
      @saved="loadAll"
    />

    <!-- Role Sheet -->
    <Sheet
      v-model:open="roleSheetOpen"
      :title="editingRole ? `Edit Role · ${editingRole.name}` : 'Create Role'"
      description="Attach policies to define what users in this role can access."
    >
      <div class="space-y-4">
        <div
          v-if="modalError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ modalError }}
        </div>

        <div class="space-y-1.5">
          <Label>Role name</Label>
          <Input v-model="roleForm.name" placeholder="Editor" />
        </div>

        <div class="space-y-1.5">
          <Label>Description</Label>
          <Input v-model="roleForm.description" placeholder="Can edit and publish articles" />
        </div>

        <div
          v-if="editingRole?.id !== 'admin'"
          class="flex items-center justify-between rounded-[6px] border border-line bg-subtle px-3 py-2.5"
        >
          <div>
            <p class="text-xs font-medium text-ink">Administrator access</p>
            <p class="text-[11px] text-faint">Bypass collection permissions</p>
          </div>
          <Switch v-model="roleForm.admin_access" />
        </div>

        <div class="space-y-1.5">
          <Label>Attached policies</Label>
          <div class="space-y-1 rounded-[6px] border border-line bg-subtle p-2.5">
            <label
              v-for="pol in policies"
              :key="pol.id"
              class="flex items-center gap-2 rounded px-1.5 py-1 text-xs text-ink hover:bg-surface cursor-pointer"
            >
              <Checkbox
                :model-value="roleForm.policy_ids.includes(pol.id)"
                :aria-label="`Attach policy ${pol.name}`"
                @update:model-value="toggleRolePolicy(pol.id)"
              />
              <span>{{ pol.name }}</span>
            </label>
          </div>
        </div>
      </div>

      <template #footer>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="roleSheetOpen = false">Cancel</Button>
          <Button :disabled="savingModal" @click="saveRole">
            {{ savingModal ? "Saving..." : "Save Role" }}
          </Button>
        </div>
      </template>
    </Sheet>

    <!-- Policy Sheet -->
    <Sheet
      v-model:open="policySheetOpen"
      title="Create Policy"
      description="Create a reusable permission policy to assign to roles."
    >
      <div class="space-y-4">
        <div
          v-if="modalError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ modalError }}
        </div>

        <div class="space-y-1.5">
          <Label>Policy name</Label>
          <Input v-model="policyForm.name" placeholder="Editorial Writer" />
        </div>

        <div class="space-y-1.5">
          <Label>Description</Label>
          <Input v-model="policyForm.description" placeholder="Read & draft posts only" />
        </div>
      </div>

      <template #footer>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="policySheetOpen = false">Cancel</Button>
          <Button :disabled="savingModal" @click="savePolicy">
            {{ savingModal ? "Creating..." : "Create Policy" }}
          </Button>
        </div>
      </template>
    </Sheet>

    <!-- User Sheet -->
    <Sheet
      v-model:open="userSheetOpen"
      :title="editingUser ? `Edit User · ${editingUser.email}` : 'Create User'"
      description="Manage user credentials, assigned role, and account status."
    >
      <div class="space-y-4">
        <div
          v-if="modalError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ modalError }}
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <Label>First name</Label>
            <Input v-model="userForm.first_name" placeholder="Amina" />
          </div>
          <div class="space-y-1.5">
            <Label>Last name</Label>
            <Input v-model="userForm.last_name" placeholder="Patel" />
          </div>
        </div>

        <div class="space-y-1.5">
          <Label>Email</Label>
          <Input v-model="userForm.email" type="email" placeholder="editor@example.dev" />
        </div>

        <div class="space-y-1.5">
          <Label>{{ editingUser ? "New password (optional)" : "Password" }}</Label>
          <Input
            v-model="userForm.password"
            type="password"
            placeholder="Minimum 8 characters"
          />
        </div>

        <div class="space-y-1.5">
          <Label>Role</Label>
          <Select v-model="userForm.role_id" :options="roleOptions" />
        </div>

        <div class="space-y-1.5">
          <Label>Status</Label>
          <Select
            v-model="userForm.status"
            :options="[
              { label: 'Active', value: 'active' },
              { label: 'Suspended', value: 'suspended' },
              { label: 'Invited', value: 'invited' },
            ]"
          />
        </div>
      </div>

      <template #footer>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="userSheetOpen = false">Cancel</Button>
          <Button :disabled="savingModal" @click="saveUser">
            {{ savingModal ? "Saving..." : editingUser ? "Save User" : "Create User" }}
          </Button>
        </div>
      </template>
    </Sheet>

    <Dialog
      :open="tenantDialogOpen"
      title="New Tenant"
      description="Create an isolated tenant workspace for automatic $CURRENT_TENANT row-level isolation."
      @update:open="(val) => (tenantDialogOpen = val)"
    >
      <form class="space-y-4" @submit.prevent="handleCreateTenant">
        <div
          v-if="tenantError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ tenantError }}
        </div>
        <div class="space-y-1.5">
          <Label>Tenant Name</Label>
          <Input v-model="tenantForm.name" required placeholder="e.g. Kestrel Studio" />
        </div>
        <div class="space-y-1.5">
          <Label>Slug</Label>
          <Input v-model="tenantForm.slug" required placeholder="kestrel-studio" class="font-mono text-xs" />
        </div>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="tenantDialogOpen = false">Cancel</Button>
          <Button type="submit" :disabled="savingTenant || !tenantForm.name.trim() || !tenantForm.slug.trim()">
            {{ savingTenant ? "Creating..." : "Create Tenant" }}
          </Button>
        </div>
      </form>
    </Dialog>

    <Dialog
      :open="inviteDialogOpen"
      title="Invite User"
      description="Generate a single-use invite link with a pre-assigned role."
      @update:open="(val) => (inviteDialogOpen = val)"
    >
      <form class="space-y-4" @submit.prevent="handleCreateInvite">
        <div
          v-if="inviteError"
          class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
        >
          {{ inviteError }}
        </div>

        <div class="space-y-1.5">
          <Label>Email address</Label>
          <Input v-model="inviteForm.email" type="email" required placeholder="editor@company.com" />
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <Label>Role</Label>
            <Select
              :model-value="inviteForm.role_id"
              :options="invitableRoleOptions"
              @update:model-value="(val) => val && (inviteForm.role_id = val)"
            />
          </div>
          <div class="space-y-1.5">
            <Label>Expires in</Label>
            <Select
              :model-value="inviteForm.expires_in_days"
              :options="[
                { label: '1 day', value: '1' },
                { label: '7 days', value: '7' },
                { label: '30 days', value: '30' },
              ]"
              @update:model-value="(val) => val && (inviteForm.expires_in_days = val)"
            />
          </div>
        </div>

        <div
          v-if="generatedInviteUrl"
          class="space-y-1.5 rounded-[8px] border border-accent-border bg-accent-soft p-3"
        >
          <p class="text-xs font-medium text-accent-ink">
            Share this single-use invite link — it cannot be retrieved again.
          </p>
          <div class="flex overflow-hidden rounded-[6px] border border-control bg-surface">
            <input
              type="text"
              readonly
              :value="generatedInviteUrl"
              class="h-8 min-w-0 flex-1 px-2.5 font-mono text-xs text-ink focus:outline-none"
            />
            <button
              type="button"
              class="flex h-8 cursor-pointer items-center gap-1.5 border-l border-control bg-subtle px-3 text-xs font-medium text-ink hover:bg-raised"
              @click="copyInviteUrl"
            >
              <Check v-if="copiedInviteUrl" class="h-3.5 w-3.5 text-positive" />
              <Copy v-else class="h-3.5 w-3.5" />
              <span>{{ copiedInviteUrl ? "Copied" : "Copy" }}</span>
            </button>
          </div>
        </div>

        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="inviteDialogOpen = false">Close</Button>
          <Button type="submit" :disabled="inviting || !inviteForm.email.trim()">
            {{ inviting ? "Generating..." : "Create Invite Link" }}
          </Button>
        </div>
      </form>
    </Dialog>

    <Dialog
      :open="Boolean(deleteConfirm)"
      :title="`Delete ${deleteConfirm?.label ?? ''}?`"
      description="This permanently removes the record from _cms_ access control."
      @update:open="(open) => !open && (deleteConfirm = null)"
    >
      <div class="flex justify-end gap-2">
        <Button variant="outline" @click="deleteConfirm = null">Cancel</Button>
        <Button variant="destructive" :disabled="deletingTarget" @click="confirmDeleteTarget">
          {{ deletingTarget ? "Deleting..." : "Delete" }}
        </Button>
      </div>
    </Dialog>
  </div>
</template>
