<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AssetPlace } from '../../composables/files/assets'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import PlaceLink from '../PlaceLink.vue'

// Where an Asset belongs; an open terminal is a link that goes to it.
const props = defineProps<{ place: AssetPlace }>()
const { t } = useI18n()
const scene = useCanvasScene()
const icon = computed(() => {
  const { place } = props
  if (place.kind === 'terminal') return 'i-lucide-square-terminal'
  return place.kind === 'connection' ? 'i-lucide-server' : 'i-lucide-unplug'
})
const label = computed(() => {
  const { place } = props
  if (place.kind === 'terminal') return `${place.name} › ${place.window}`
  if (place.kind === 'connection') return place.name
  return t(place.kind === 'removed' ? 'assets.removed' : 'assets.unlinked')
})
const go = computed(() => {
  const { place } = props
  return place.kind === 'terminal'
    ? () => scene.reveal.goToWindow({ sourceId: place.sourceId, windowId: place.windowId })
    : undefined
})
</script>

<template>
  <PlaceLink :icon="icon" :label="label" :go="go" />
</template>
