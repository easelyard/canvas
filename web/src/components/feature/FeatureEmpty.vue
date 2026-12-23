<script setup lang="ts">
import UEmpty from '@nuxt/ui/components/Empty.vue'

// A page with nothing to show says so in the middle of the room it has, on the page's own ground:
// no card of its own around it, as no other page content wears one.
defineProps<{ icon?: string; title: string; description?: string }>()
</script>

<template>
  <div class="feature-empty">
    <UEmpty
      :icon="icon"
      :title="title"
      :description="description"
      :ui="{ root: 'bg-transparent ring-0' }"
    />
  </div>
</template>

<style scoped>
.feature-empty {
  display: grid;
  place-items: center;
  min-height: 100%;
  padding: 1.5rem var(--feature-page-gutter);
}
</style>
