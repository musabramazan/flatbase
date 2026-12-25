<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { ApiError } from "@/lib/api";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import YunusMark from "@/components/YunusMark.vue";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const email = ref("");
const password = ref("");
const firstName = ref("");
const lastName = ref("");
const error = ref<string | null>(null);
const checking = ref(true);

onMounted(async () => {
  try {
    await auth.checkStatus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Failed to reach Flatbase API.";
  } finally {
    checking.value = false;
  }
});

async function handleSubmit() {
  error.value = null;
  try {
    if (auth.state.initialized === false) {
      await auth.setup({
        email: email.value,
        password: password.value,
        first_name: firstName.value || undefined,
        last_name: lastName.value || undefined,
      });
    } else {
      await auth.login({
        email: email.value,
        password: password.value,
      });
    }
    const rawRedirect = typeof route.query.redirect === "string" ? route.query.redirect : "/";
    const redirect =
      rawRedirect.startsWith("/") && !rawRedirect.startsWith("//") ? rawRedirect : "/";
    await router.push(redirect);
  } catch (err) {
    error.value =
      err instanceof ApiError || err instanceof Error ? err.message : "Authentication failed.";
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-ground p-4 sm:p-6">
    <div
      class="grid w-full max-w-[780px] overflow-hidden rounded-[10px] border border-line bg-surface md:grid-cols-[290px_1fr]"
    >
      <!-- Left Identity Panel -->
      <div
        class="flex flex-col justify-between border-b border-rule bg-subtle p-7 md:border-b-0 md:border-r"
      >
        <div>
          <div class="flex items-center gap-2.5">
            <YunusMark :size="30" />
            <div>
              <h1 class="text-base font-semibold tracking-tight text-ink">
                {{ auth.state.projectName }}
              </h1>
              <p class="font-mono text-[11px] text-faint">flatbase-db</p>
            </div>
          </div>

          <p class="mt-6 text-[13px] leading-relaxed text-muted">
            Headless CMS and relational data studio running directly on Cloudflare Workers and D1
            SQLite.
          </p>

          <dl class="mt-6 space-y-2.5 border-t border-rule pt-5 text-xs">
            <div class="flex items-center justify-between">
              <dt class="text-faint">Runtime</dt>
              <dd class="font-mono text-ink">workerd</dd>
            </div>
            <div class="flex items-center justify-between">
              <dt class="text-faint">Database</dt>
              <dd class="font-mono text-ink">Cloudflare D1</dd>
            </div>
            <div class="flex items-center justify-between">
              <dt class="text-faint">Storage</dt>
              <dd class="font-mono text-ink">R2 Object Store</dd>
            </div>
          </dl>
        </div>

        <div class="mt-8 flex items-center gap-2 text-xs text-muted">
          <span class="h-1.5 w-1.5 rounded-full bg-positive" />
          <span>Local Worker connected</span>
        </div>
      </div>

      <!-- Right Auth Form Panel -->
      <div class="p-7 sm:p-9">
        <div v-if="checking" class="py-12 text-center text-[13px] text-muted">
          Connecting to local Worker...
        </div>

        <form v-else class="space-y-4" @submit.prevent="handleSubmit">
          <div>
            <h2 class="text-[20px] font-semibold tracking-tight text-ink">
              {{ auth.state.initialized === false ? "Initialize workspace" : "Sign in to Flatbase" }}
            </h2>
            <p class="mt-1 text-[13px] text-muted">
              {{
                auth.state.initialized === false
                  ? "Create the initial administrator account to unlock your D1 studio."
                  : "Enter your administrator credentials to manage collections and schema."
              }}
            </p>
          </div>

          <div
            v-if="error"
            class="rounded-[6px] border border-negative-border bg-negative-bg px-3 py-2 text-xs text-negative-ink"
          >
            {{ error }}
          </div>

          <div v-if="auth.state.initialized === false" class="grid grid-cols-2 gap-3">
            <div class="space-y-1.5">
              <Label>First name</Label>
              <Input v-model="firstName" placeholder="Musab" />
            </div>
            <div class="space-y-1.5">
              <Label>Last name</Label>
              <Input v-model="lastName" placeholder="Admin" />
            </div>
          </div>

          <div class="space-y-1.5">
            <Label>Email address</Label>
            <Input v-model="email" type="email" placeholder="admin@example.dev" required />
          </div>

          <div class="space-y-1.5">
            <Label>Password</Label>
            <Input
              v-model="password"
              type="password"
              :placeholder="auth.state.initialized === false ? 'Minimum 8 characters' : '••••••••'"
              required
            />
          </div>

          <Button type="submit" size="lg" class="mt-2 w-full" :disabled="auth.state.loading">
            {{
              auth.state.loading
                ? "Authenticating..."
                : auth.state.initialized === false
                  ? "Create admin account"
                  : "Sign in"
            }}
          </Button>
        </form>
      </div>
    </div>
  </div>
</template>
