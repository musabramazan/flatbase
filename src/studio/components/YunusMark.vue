<script setup lang="ts">
interface Props {
  size?: number;
}

const props = withDefaults(defineProps<Props>(), {
  size: 26,
});
</script>

<template>
  <svg
    :width="props.size"
    :height="props.size"
    viewBox="0 0 28 28"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    class="shrink-0"
    aria-hidden="true"
  >
    <rect
      x="0.5"
      y="0.5"
      width="27"
      height="27"
      rx="6.5"
      fill="#18181b"
      stroke="var(--border)"
      stroke-opacity="0.6"
    />
    <path d="M7.5 9L14 12.75L20.5 9L14 5.25L7.5 9Z" fill="var(--accent)" />
    <path
      d="M7.5 14L14 17.75L20.5 14"
      stroke="#ffffff"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M7.5 19L14 22.75L20.5 19"
      stroke="#a1a1aa"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
