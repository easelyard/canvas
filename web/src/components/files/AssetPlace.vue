<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AssetView } from '../../../../shared/assets'
import { useAssets } from '../../composables/files/assets'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import PlaceLink from '../PlaceLink.vue'

// Where an Asset belongs; an open terminal is a link that goes to it.
const props = defineProps<{ asset: AssetView }>()
const { t } = useI18n()
const assets = useAssets()
const scene = useCanvasScene()
const place = computed(() => assets.place(props.asset))
const icon = computed(() => {
  const value = place.value
  if (value.kind === 'terminal') return 'i-lucide-square-terminal'
  if (value.kind === 'connection') return 'i-lucide-server'
  return value.kind === 'none' && value.upload ? 'i-lucide-upload' : 'i-lucide-unplug'
})
const label = computed(() => {
  const value = place.value
  if (value.kind === 'terminal') return `${value.name} › ${value.window}`
  if (value.kind === 'connection') return value.name
  if (value.kind === 'removed') return t('assets.removed')
  return t(value.upload ? 'assets.uploaded' : 'assets.unlinked')
})
const go = computed(() => {
  const value = place.value
  return value.kind === 'terminal'
    ? () => scene.reveal.goToWindow({ sourceId: value.sourceId, windowId: value.windowId })
    : undefined
})
</script>

<template>
  <PlaceLink :icon="icon" :label="label" :go="go" />
</template>
