<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { AssetFileView, AssetView } from '../../../../shared/assets'
import AssetProvenance from './AssetProvenance.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import { restoreAssetVersion } from '../../composables/files/assets'
import { notify } from '../../composables/notify'
import { useTimeFormat } from '../../composables/time-format'
import type { WindowPlace } from '../../composables/workspace/window-place'

// The versions of the file a card shows: each says when it was written and how, and an older one
// can be made current again.
const props = defineProps<{
  asset: AssetView
  file: AssetFileView
  /** The version shown, and whether it is an older one. */
  version: number
  older: boolean
  place?: WindowPlace
  mobile?: boolean
}>()
const emit = defineEmits<{ show: [version?: number] }>()
const { t } = useI18n()
const format = useTimeFormat()
async function restore() {
  try {
    await restoreAssetVersion(props.asset, props.file.path, props.version)
    emit('show')
  } catch (reason) {
    notify.error(reason)
  }
}
const items = computed(() => [
  props.file.versions.map((item, index) => ({
    slot: 'version' as const,
    label: t('assets.version', { version: item.version }),
    description: format.when(item.createdAt),
    provenance: item.provenance,
    type: 'checkbox' as const,
    checked: item.version === props.version,
    onSelect: () => emit('show', index ? item.version : undefined),
  })),
  ...(props.older
    ? [[{ label: t('assets.makeCurrent'), icon: 'i-lucide-rotate-ccw', onSelect: restore }]]
    : []),
])
const { open, surface } = useCardSurface({
  trigger: useTemplateRef('trigger'),
  mobile: () => !!props.mobile,
  items: () => items.value,
})
</script>

<template>
  <UDropdownMenu v-bind="surface" :items="items">
    <UButton
      ref="trigger"
      :active="open"
      color="neutral"
      variant="ghost"
      size="xs"
      :label="t('assets.version', { version })"
      :title="t('assets.versions')"
    />
    <template #version-description="{ item }">
      <span class="inline-flex items-center gap-1.5">
        <span>{{ item.description }}</span>
        <span aria-hidden="true">·</span>
        <AssetProvenance :provenance="item.provenance" :place="place" />
      </span>
    </template>
  </UDropdownMenu>
</template>
