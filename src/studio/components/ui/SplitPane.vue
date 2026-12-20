<script setup lang="ts">
import { onUnmounted, ref } from "vue";

interface Props {
  direction?: "horizontal" | "vertical";
  initialRatio?: number;
  minRatio?: number;
  maxRatio?: number;
  storageKey?: string;
}

const props = withDefaults(defineProps<Props>(), {
  direction: "horizontal",
  initialRatio: 50,
  minRatio: 25,
  maxRatio: 75,
});

function loadInitial(): number {
  if (props.storageKey && typeof window !== "undefined") {
    try {
      const saved = Number(localStorage.getItem(props.storageKey));
      if (Number.isFinite(saved) && saved >= props.minRatio && saved <= props.maxRatio) {
        return saved;
      }
    } catch {
      // ignore
    }
  }
  return props.initialRatio;
}

const ratio = ref<number>(loadInitial());
const dragging = ref(false);
const containerRef = ref<HTMLElement | null>(null);

function saveRatio(val: number) {
  if (!props.storageKey) return;
  try {
    localStorage.setItem(props.storageKey, String(Math.round(val)));
  } catch {
    // ignore
  }
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value || !containerRef.value) return;
  const rect = containerRef.value.getBoundingClientRect();
  const raw =
    props.direction === "horizontal"
      ? ((e.clientX - rect.left) / rect.width) * 100
      : ((e.clientY - rect.top) / rect.height) * 100;
  ratio.value = Math.min(props.maxRatio, Math.max(props.minRatio, raw));
}

function onPointerUp() {
  if (!dragging.value) return;
  dragging.value = false;
  saveRatio(ratio.value);
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", onPointerUp);
}

function startDrag(e: PointerEvent) {
  e.preventDefault();
  dragging.value = true;
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
}

function resetRatio() {
  ratio.value = props.initialRatio;
  saveRatio(ratio.value);
}

onUnmounted(() => {
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", onPointerUp);
});
</script>

<template>
  <div
    ref="containerRef"
    :class="[
      'flex w-full',
      direction === 'horizontal' ? 'flex-col gap-4 lg:flex-row lg:gap-0' : 'flex-col gap-0',
      dragging && 'select-none',
    ]"
  >
    <div
      class="min-h-0 min-w-0"
      :style="
        direction === 'horizontal'
          ? { flexBasis: `${ratio}%` }
          : { flexBasis: `${ratio}%` }
      "
      :class="direction === 'horizontal' ? 'lg:shrink-0 lg:grow-0' : 'shrink-0 grow-0'"
    >
      <slot name="first" />
    </div>

    <!-- Drag Handle -->
    <div
      role="separator"
      :aria-orientation="direction === 'horizontal' ? 'vertical' : 'horizontal'"
      title="Drag to resize · Double-click to reset"
      :class="[
        'group relative z-10 flex items-center justify-center transition-colors',
        direction === 'horizontal'
          ? 'hidden w-3 shrink-0 cursor-col-resize lg:flex'
          : 'h-3 w-full shrink-0 cursor-row-resize',
      ]"
      @pointerdown="startDrag"
      @dblclick="resetRatio"
    >
      <span
        :class="[
          'rounded-full transition-colors',
          dragging ? 'bg-accent' : 'bg-rule group-hover:bg-line-strong',
          direction === 'horizontal' ? 'h-10 w-[3px]' : 'h-[3px] w-10',
        ]"
      />
    </div>

    <div class="min-h-0 min-w-0 flex-1">
      <slot name="second" />
    </div>
  </div>
</template>
