<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import FileIcon from './FileIcon.vue'

// Where an icon view stands, as GNOME Files' path bar: the top, then each folder down to the one
// shown. Any segment goes there; the last is the current place.
// A boolean left out would read as false; `open` stays unset unless given.
withDefaults(
  defineProps<{
    /** The top: its name, or none when a header above already names it. */
    root?: string
    /** What the top is called for those who cannot see its icon. */
    label: string
    /** The top is a folder of the Asset rather than the Asset. */
    folder?: string
    /** That folder shows open; by default, while a folder inside it is shown. */
    open?: boolean
    trail: Array<{ key: string; label: string }>
  }>(),
  { open: undefined },
)
const emit = defineEmits<{ go: [key: string] }>()
</script>

<template>
  <nav class="asset-path" :aria-label="label">
    <button
      type="button"
      class="asset-path-segment"
      :aria-current="trail.length ? undefined : 'location'"
      :aria-label="root ? undefined : label"
      :title="label"
      @click="emit('go', '')"
    >
      <FileIcon v-if="folder" :name="folder" :open="open ?? trail.length > 0" :size="16" /><UIcon
        v-else
        name="i-lucide-package"
        class="size-[16px] shrink-0 text-dimmed"
      /><span v-if="root" class="truncate">{{ root }}</span>
    </button>
    <template v-for="(segment, index) in trail" :key="segment.key">
      <UIcon name="i-lucide-chevron-right" class="asset-path-separator" />
      <button
        type="button"
        class="asset-path-segment"
        :aria-current="index === trail.length - 1 ? 'location' : undefined"
        :title="segment.key"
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
