<script setup lang="ts">
import { onErrorCaptured, ref } from "vue";
import { useRouter } from "vue-router";
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Home,
  RotateCw,
  X,
} from "lucide-vue-next";
import { useErrorStore, type StudioErrorEntry } from "@/stores/errors";
import Button from "@/components/ui/Button.vue";
import YunusMark from "@/components/YunusMark.vue";

const router = useRouter();
const errorStore = useErrorStore();

const showFatalDetail = ref(false);
const expandedToastIds = ref<Record<string, boolean>>({});
const copiedId = ref<string | null>(null);

onErrorCaptured((err, _instance, info) => {
  errorStore.setFatalError(err, {
    title: "View failed to render",
    detail: [
      info ? `Lifecycle hook: ${info}` : null,
      err instanceof Error && err.stack ? err.stack : String(err),
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  return false;
});

function toggleToastDetail(id: string) {
  expandedToastIds.value[id] = !expandedToastIds.value[id];
}

async function copyError(entry: StudioErrorEntry) {
  const payload = [
    `${entry.title}${entry.code ? ` [${entry.code}]` : ""}${entry.status ? ` (HTTP ${entry.status})` : ""}`,
    entry.message,
    entry.detail ? `\n${entry.detail}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    await navigator.clipboard.writeText(payload);
    copiedId.value = entry.id;
    setTimeout(() => {
      if (copiedId.value === entry.id) copiedId.value = null;
    }, 1800);
  } catch {
    // Clipboard unavailable
  }
}

function reloadPage() {
  window.location.reload();
}

async function recoverHome() {
  errorStore.clearFatalError();
  await router.push("/");
}
</script>

<template>
  <!-- Fatal Render / Route Error Fallback -->
  <div
    v-if="errorStore.state.fatal"
    class="flex min-h-screen items-center justify-center bg-ground p-6"
    role="alert"
  >
    <div class="w-full max-w-[560px] overflow-hidden rounded-[10px] border border-line bg-surface">
      <div class="flex items-center justify-between border-b border-rule bg-subtle px-5 py-3.5">
        <div class="flex items-center gap-2.5">
          <YunusMark :size="22" />
          <span class="text-xs font-medium text-ink">Flatbase Studio</span>
        </div>
        <span
          v-if="errorStore.state.fatal.code"
          class="rounded-[4px] border border-negative-border bg-negative-bg px-1.5 py-0.5 font-mono text-[10px] font-medium text-negative-ink"
        >
          {{ errorStore.state.fatal.code }}
        </span>
      </div>

      <div class="space-y-4 p-6">
        <div class="flex items-start gap-3">
          <div
            class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-negative-border bg-negative-bg text-negative-ink"
          >
            <AlertCircle class="h-4 w-4" />
          </div>
          <div class="min-w-0 space-y-1">
            <h1 class="text-[15px] font-semibold tracking-tight text-ink">
              {{ errorStore.state.fatal.title }}
            </h1>
            <p class="text-[13px] leading-relaxed text-muted">
              {{ errorStore.state.fatal.message }}
            </p>
          </div>
        </div>

        <div v-if="errorStore.state.fatal.detail" class="space-y-2">
          <button
            type="button"
            class="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink"
            @click="showFatalDetail = !showFatalDetail"
          >
            <ChevronUp v-if="showFatalDetail" class="h-3.5 w-3.5" />
            <ChevronDown v-else class="h-3.5 w-3.5" />
            <span>{{ showFatalDetail ? "Hide technical details" : "Show technical details" }}</span>
          </button>
          <pre
            v-if="showFatalDetail"
            class="max-h-56 overflow-auto rounded-[6px] border border-rule bg-subtle p-3 font-mono text-[11px] leading-relaxed text-muted"
          >{{ errorStore.state.fatal.detail }}</pre>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-4">
          <div class="flex items-center gap-2">
            <Button size="sm" @click="reloadPage">
              <RotateCw class="h-3.5 w-3.5" />
              Reload Studio
            </Button>
            <Button size="sm" variant="outline" @click="recoverHome">
              <Home class="h-3.5 w-3.5" />
              Go to Overview
            </Button>
          </div>
          <Button size="sm" variant="ghost" @click="copyError(errorStore.state.fatal)">
            <Check v-if="copiedId === errorStore.state.fatal.id" class="h-3.5 w-3.5 text-positive" />
            <Copy v-else class="h-3.5 w-3.5" />
            {{ copiedId === errorStore.state.fatal.id ? "Copied" : "Copy details" }}
          </Button>
        </div>
      </div>
    </div>
  </div>

  <!-- Normal App Slot -->
  <slot v-else />

  <!-- Floating Non-Blocking Error Toasts -->
  <div
    v-if="errorStore.state.toasts.length > 0"
    class="pointer-events-none fixed right-4 bottom-4 z-[90] flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2"
    aria-live="assertive"
  >
    <div
      v-for="toast in errorStore.state.toasts"
      :key="toast.id"
      role="alert"
      class="pointer-events-auto overflow-hidden rounded-[8px] border bg-surface shadow-lg"
      :class="
        toast.severity === 'warning'
          ? 'border-warning-border'
          : 'border-negative-border'
      "
    >
      <div class="flex items-start gap-2.5 p-3">
        <div
          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px]"
          :class="
            toast.severity === 'warning'
              ? 'bg-warning-bg text-warning-ink'
              : 'bg-negative-bg text-negative-ink'
          "
        >
          <AlertTriangle v-if="toast.severity === 'warning'" class="h-3.5 w-3.5" />
          <AlertCircle v-else class="h-3.5 w-3.5" />
        </div>

        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex items-center gap-1.5">
            <span class="truncate text-xs font-semibold text-ink">{{ toast.title }}</span>
            <span
              v-if="toast.status || toast.code"
              class="shrink-0 rounded-[4px] border border-rule bg-subtle px-1 py-px font-mono text-[10px] text-muted"
            >
              {{ toast.status ?? toast.code }}
            </span>
          </div>
          <p class="break-words text-xs leading-relaxed text-muted">{{ toast.message }}</p>

          <div v-if="toast.detail" class="pt-1">
            <button
              type="button"
              class="inline-flex items-center gap-1 text-[11px] font-medium text-faint hover:text-ink"
              @click="toggleToastDetail(toast.id)"
            >
              <ChevronUp v-if="expandedToastIds[toast.id]" class="h-3 w-3" />
              <ChevronDown v-else class="h-3 w-3" />
              <span>{{ expandedToastIds[toast.id] ? "Hide details" : "Details" }}</span>
            </button>
            <pre
              v-if="expandedToastIds[toast.id]"
              class="mt-1.5 max-h-36 overflow-auto rounded-[4px] border border-rule bg-subtle p-2 font-mono text-[10px] leading-relaxed text-muted"
            >{{ toast.detail }}</pre>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-0.5">
          <button
            v-if="toast.detail"
            type="button"
            class="rounded-[4px] p-1 text-faint hover:bg-subtle hover:text-ink"
            title="Copy error details"
            @click="copyError(toast)"
          >
            <Check v-if="copiedId === toast.id" class="h-3.5 w-3.5 text-positive" />
            <Copy v-else class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            class="rounded-[4px] p-1 text-faint hover:bg-subtle hover:text-ink"
            title="Dismiss"
            @click="errorStore.dismissToast(toast.id)"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
