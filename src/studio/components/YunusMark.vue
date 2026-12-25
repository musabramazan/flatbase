<script setup lang="ts">
import { useId } from "vue";

interface Props {
  size?: number;
}

const props = withDefaults(defineProps<Props>(), {
  size: 26,
});

const clipId = `flatbase-mark-${useId()}`;
</script>

<template>
  <svg
    :width="props.size"
    :height="props.size"
    viewBox="0 0 100 100"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    class="shrink-0 text-ink"
    aria-hidden="true"
  >
    <defs>
      <clipPath :id="clipId">
        <rect x="4" y="4" width="92" height="92" rx="22" />
      </clipPath>
    </defs>
    <g :clip-path="`url(#${clipId})`">
      <path d="M0 0 H100 V13 C68 13 56 32 44 52 C33 70 21 75 0 75 Z" fill="currentColor" />
      <path d="M100 100 H0 V87 C28 87 43 75 55 55 C67 35 76 25 100 25 Z" fill="currentColor" />
    </g>
  </svg>
</template>
