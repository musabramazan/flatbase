<script setup lang="ts">
import { RouterView } from "vue-router";
import ErrorHost from "@/components/ErrorHost.vue";
</script>

<template>
  <ErrorHost>
    <RouterView />
  </ErrorHost>
</template>
