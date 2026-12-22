<script setup lang="ts">
import { vCardControl } from '../composables/canvas/card-control'
import UIcon from '@nuxt/ui/components/Icon.vue'

// Where something belongs or who did it, said inline: a small icon and a muted name that ends in an
// ellipsis. With somewhere to go (an open window, a session), it is a link there.
defineProps<{ icon: string; label: string; title?: string; go?: () => void }>()
</script>

<template>
  <button
    v-if="go"
    v-card-control
    type="button"
    class="place-link place-link-action"
    :title="title ?? label"
    @click="go"
  >
    <UIcon :name="icon" class="size-3.5 shrink-0" />
    <span>{{ label }}</span>
  </button>
  <span v-else class="place-link" :title="title ?? label">
    <UIcon :name="icon" class="size-3.5 shrink-0" />
    <span>{{ label }}</span>
  </span>
</template>

<style scoped>
.place-link {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.place-link > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.place-link-action:hover {
  color: var(--ui-text);
  text-decoration: underline;
}
</style>
