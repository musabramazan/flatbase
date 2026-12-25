<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { AuthUser } from "@shared/types";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import YunusMark from "@/components/YunusMark.vue";
import Alert from "@/components/ui/Alert.vue";
import Badge from "@/components/ui/Badge.vue";
import Button from "@/components/ui/Button.vue";
import Card from "@/components/ui/Card.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const token = ref(typeof route.query.token === "string" ? route.query.token : "");
const verifying = ref(true);
const verifyError = ref<string | null>(null);
const inviteInfo = ref<{ email: string; role_name: string; expires_at: string } | null>(null);

const form = reactive({
  first_name: "",
  last_name: "",
  password: "",
  confirmPassword: "",
});
const submitting = ref(false);
const submitError = ref<string | null>(null);

onMounted(async () => {
  if (!token.value) {
    verifyError.value = "Missing invite token in URL.";
    verifying.value = false;
    return;
  }
  try {
    const res = await apiFetch<{ data: { email: string; role_name: string; expires_at: string } }>(
      `/api/invites/verify?token=${encodeURIComponent(token.value)}`
    );
    inviteInfo.value = res.data;
  } catch (err) {
    verifyError.value =
      err instanceof ApiError || err instanceof Error
        ? err.message
        : "This invite link is invalid or has expired.";
  } finally {
    verifying.value = false;
  }
});

async function handleAccept() {
  submitError.value = null;
  if (form.password.length < 8) {
    submitError.value = "Password must be at least 8 characters.";
    return;
  }
  if (form.password !== form.confirmPassword) {
    submitError.value = "Passwords do not match.";
    return;
  }

  submitting.value = true;
  try {
    const res = await apiFetch<{ data: { access_token: string; user: AuthUser } }>(
      "/api/invites/accept",
      {
        method: "POST",
        body: JSON.stringify({
          token: token.value,
          password: form.password,
          first_name: form.first_name.trim() || undefined,
          last_name: form.last_name.trim() || undefined,
        }),
      }
    );
    auth.state.accessToken = res.data.access_token;
    auth.state.user = res.data.user;
    auth.state.initialized = true;
    auth.state.checkedSession = true;
    await router.replace("/");
  } catch (err) {
    submitError.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Failed to accept invite.";
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-ground px-4 py-12">
    <div class="w-full max-w-sm space-y-6">
      <div class="flex flex-col items-center text-center">
        <YunusMark class="h-8 w-8 text-accent" />
        <h1 class="mt-3 text-lg font-semibold tracking-tight text-ink">Join Flatbase Studio</h1>
        <p class="mt-1 text-xs text-muted">Accept your workspace invitation to get started.</p>
      </div>

      <Card class="p-6">
        <div v-if="verifying" class="py-8 text-center text-xs text-faint">
          Verifying invitation link...
        </div>

        <div v-else-if="verifyError" class="space-y-4">
          <Alert variant="negative">{{ verifyError }}</Alert>
          <Button variant="outline" class="w-full" @click="router.push('/login')">
            Go to Sign In
          </Button>
        </div>

        <form v-else-if="inviteInfo" class="space-y-4" @submit.prevent="handleAccept">
          <div class="rounded-[6px] border border-rule bg-subtle px-3 py-2.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <span class="font-mono text-ink">{{ inviteInfo.email }}</span>
              <Badge variant="accent">{{ inviteInfo.role_name }}</Badge>
            </div>
          </div>

          <Alert v-if="submitError" variant="negative">{{ submitError }}</Alert>

          <div class="grid grid-cols-2 gap-2.5">
            <div class="space-y-1.5">
              <Label>First name</Label>
              <Input v-model="form.first_name" placeholder="Ada" />
            </div>
            <div class="space-y-1.5">
              <Label>Last name</Label>
              <Input v-model="form.last_name" placeholder="Lovelace" />
            </div>
          </div>

          <div class="space-y-1.5">
            <Label>Password</Label>
            <Input
              v-model="form.password"
              type="password"
              required
              placeholder="At least 8 characters"
            />
          </div>

          <div class="space-y-1.5">
            <Label>Confirm password</Label>
            <Input
              v-model="form.confirmPassword"
              type="password"
              required
              placeholder="Repeat password"
            />
          </div>

          <Button type="submit" class="w-full" :disabled="submitting">
            {{ submitting ? "Creating Account..." : "Accept & Join Workspace" }}
          </Button>
        </form>
      </Card>
    </div>
  </div>
</template>
