<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'
import type { AssetPlace } from '../../composables/files/assets'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

// Where an Asset belongs; an open terminal is a link that goes to it.
const props = defineProps<{ place: AssetPlace }>()
const { t } = useI18n()
const scene = useCanvasScene()
function go() {
  const { place } = props
  if (place.kind === 'terminal')
    scene.reveal.goToWindow({ sourceId: place.sourceId, windowId: place.windowId })
}
</script>

<template>
  <button
    v-if="place.kind === 'terminal'"
    v-card-control
    type="button"
    class="asset-meta asset-place-link"
    :title="`${place.name} › ${place.window}`"
    @click="go"
  >
    <UIcon name="i-lucide-square-terminal" class="size-3.5 shrink-0" /><span
      >{{ place.name }} › {{ place.window }}</span
    >
  </button>
  <span v-else class="asset-meta">
    <UIcon
      :name="place.kind === 'connection' ? 'i-lucide-server' : 'i-lucide-unplug'"
      class="size-3.5 shrink-0"
    /><span>{{
      place.kind === 'none'
        ? t('assets.unlinked')
        : place.kind === 'removed'
          ? t('assets.removed')
          : place.name
    }}</span>
  </span>
</template>

<style scoped>
.asset-place-link:hover {
  color: var(--ui-text);
  text-decoration: underline;
}
</style>
