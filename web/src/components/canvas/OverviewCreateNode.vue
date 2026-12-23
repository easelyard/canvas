<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import { computed } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

const { t } = useI18n()

const props = defineProps<{
  id: string
  data: {
    runtimeId: string
    nativeSpaceId?: string
    context: string
    available: boolean
  }
}>()
const { windows } = useCanvasScene()
const pending = computed(() => windows.creating.has(props.id))
function create() {
  const { runtimeId, nativeSpaceId } = props.data
  if (nativeSpaceId) windows.createWindow(runtimeId, nativeSpaceId)
  else windows.createSpace(runtimeId)
}
</script>

<template>
  <UButton
    v-card-control
    color="neutral"
    variant="ghost"
    class="overview-create size-full"
    :class="
      data.nativeSpaceId
        ? 'overview-create-window flex-col justify-center gap-2.5 border border-dashed border-scene text-muted enabled:hover:border-scene-strong enabled:hover:bg-scene-tint enabled:hover:text-highlighted enabled:active:border-scene-strong enabled:active:bg-scene-tint enabled:active:text-highlighted'
        : 'overview-create-space group text-muted hover:bg-transparent active:bg-transparent enabled:hover:text-highlighted enabled:active:text-highlighted'
    "
    :size="data.nativeSpaceId ? 'md' : 'xs'"
    :icon="data.nativeSpaceId ? 'i-lucide-square-plus' : 'i-lucide-layers'"
    :label="t(data.nativeSpaceId ? 'panels.overview.newWindow' : 'panels.overview.newSpace')"
    :ui="{ label: 'flex-none', leadingIcon: data.nativeSpaceId ? 'size-6' : undefined }"
    :data-runtime-id="data.runtimeId"
    :data-native-space-id="data.nativeSpaceId"
    :aria-label="
      t('panels.overview.createIn', {
        action: t(data.nativeSpaceId ? 'panels.overview.newWindow' : 'panels.overview.newSpace'),
        context: data.context,
      })
    "
    :loading="pending"
    :disabled="!data.available || pending"
    :title="data.available ? undefined : t('panels.overview.unavailable')"
    @click.stop="create()"
  >
    <template v-if="!data.nativeSpaceId" #trailing>
      <span
        class="ms-1 flex-1 border-t border-dashed border-scene transition-colors group-enabled:group-hover:border-scene-strong group-enabled:group-active:border-scene-strong"
      />
    </template>
  </UButton>
</template>

<style scoped>
/* The library lets the pointer through a node that is neither selectable nor draggable. */
:global(.vue-flow__node-create) {
  pointer-events: auto !important;
}
</style>
