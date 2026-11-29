<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import FileIcon from './FileIcon.vue'
import { folderPath } from '../../utils/files/asset-tree'

// Where an icon view stands, as GNOME Files' path bar: the top, then each folder down to the one
// shown. Any segment goes there; the last is the current place.
defineProps<{
  /** The top's name: the Asset's, which is its one folder's when the files share one. */
  name: string
  /** The top is that one folder of the Asset, drawn as a folder rather than the Asset. */
  folder?: boolean
  trail: ReadonlyArray<{ key: string; label: string }>
}>()
const emit = defineEmits<{ go: [key: string] }>()
</script>

<template>
  <nav class="asset-path" :aria-label="name">
    <button
      type="button"
      class="asset-path-segment"
      :aria-current="trail.length ? undefined : 'location'"
      :title="name"
      @click="emit('go', '')"
    >
      <FileIcon v-if="folder" name="folder/" :open="trail.length > 0" :size="16" /><UIcon
        v-else
        name="i-lucide-package"
        class="size-[16px] shrink-0 text-dimmed"
      /><span class="truncate">{{ name }}</span>
    </button>
    <template v-for="(segment, index) in trail" :key="segment.key">
      <UIcon name="i-lucide-chevron-right" class="asset-path-separator" />
      <button
        type="button"
        class="asset-path-segment"
        :aria-current="index === trail.length - 1 ? 'location' : undefined"
        :title="folderPath(segment.key)"
        @click="emit('go', segment.key)"
      >
        <span class="truncate">{{ segment.label }}</span>
      </button>
    </template>
  </nav>
</template>

<style scoped>
.asset-path {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}
.asset-path-segment {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 2px 6px;
  border-radius: var(--ui-radius);
  color: var(--ui-text-muted);
}
.asset-path-segment:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.asset-path-segment[aria-current='location'] {
  color: var(--ui-text-highlighted);
}
.asset-path-segment:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
.asset-path-separator {
  flex: none;
  width: 0.875rem;
  height: 0.875rem;
  color: var(--ui-text-dimmed);
}
</style>
