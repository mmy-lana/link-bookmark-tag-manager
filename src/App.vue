<script setup lang="ts">
/**
 * Application shell.
 *
 * The routed view fills the viewport; `UiToast` is mounted once here so every
 * view and store can raise notifications through the shared toast queue.
 */
import { RouterView } from 'vue-router';
import UiToast from '@/components/ui/UiToast.vue';
</script>

<template>
  <RouterView />
  <UiToast />
</template>
