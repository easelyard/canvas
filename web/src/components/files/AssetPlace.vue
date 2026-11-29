<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AssetView } from '../../../../shared/assets'
import { useAssets } from '../../composables/files/assets'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

// Where an Asset belongs; an open terminal is a link that goes to it.
const props = defineProps<{ asset: AssetView }>()
const { t } = useI18n()
const assets = useAssets()
const scene = useCanvasScene()
const place = computed(() => assets.place(props.asset))
function go() {
  const value = place.value
  if (value.kind === 'terminal')
    scene.reveal.goToWindow({ sourceId: value.sourceId, windowId: value.windowId })
}
</script>

<template>
  <button
    v-if="place.kind === 'terminal'"
    v-card-control
    type="button"
    class="asset-place-link"
    :title="`${place.name} › ${place.window}`"
    @click="go"
  >
    <UIcon name="i-lucide-square-terminal" class="size-3.5 shrink-0" /><span
      >{{ place.name }} › {{ place.window }}</span
    >
  </button>
  <span v-else class="asset-place-text">
    <UIcon
      :name="
        place.kind === 'none' && place.upload
          ? 'i-lucide-upload'
          : place.kind === 'connection'
            ? 'i-lucide-server'
            : 'i-lucide-unplug'
      "
      class="size-3.5 shrink-0"
    /><span>{{
      place.kind === 'none'
        ? t(place.upload ? 'assets.uploaded' : 'assets.unlinked')
        : place.kind === 'removed'
          ? t('assets.removed')
          : place.name
    }}</span>
  </span>
</template>

<style scoped>
.asset-place-link,
.asset-place-text {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.asset-place-link > span,
.asset-place-text > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-place-link:hover {
  color: var(--ui-text);
  text-decoration: underline;
}
</style>
