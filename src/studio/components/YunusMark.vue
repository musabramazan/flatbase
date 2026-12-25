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
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    class="shrink-0"
    aria-hidden="true"
  >
    <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#1E1F26" />
    <path
      d="M8.3 6.5H16.2A1.3 1.3 0 0 1 17.5 7.8V8.2A1.3 1.3 0 0 1 16.2 9.5H10.9A1.1 1.1 0 0 0 9.8 10.6V16.2A1.3 1.3 0 0 1 8.5 17.5H8.3A1.3 1.3 0 0 1 7 16.2V7.8A1.3 1.3 0 0 1 8.3 6.5Z"
      fill="#E3E1EC"
    />
    <circle cx="14.2" cy="13.8" r="1.85" fill="#D71921" />
  </svg>
</template>
