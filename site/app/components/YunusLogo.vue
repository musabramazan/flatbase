<script setup lang="ts">
import { useId } from "vue";

const clipId = `flatbase-site-logo-${useId()}`;
</script>

<template>
  <span class="inline-flex items-center gap-2.5 font-semibold tracking-tight text-highlighted">
    <svg width="24" height="24" viewBox="0 0 100 100" fill="none" aria-hidden="true" class="shrink-0">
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
    <span class="text-base">Flatbase</span>
  </span>
</template>
