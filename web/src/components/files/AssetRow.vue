<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { assetCardSize, type AssetFileView, type AssetView } from '../../../../shared/assets'
import AssetFileTree from './AssetFileTree.vue'
import AssetPlace from './AssetPlace.vue'
import AssetProvenance from './AssetProvenance.vue'
import { assetMenuItems } from '../../composables/files/asset-menu'
import { addAssetCard, readAsset, useAssets } from '../../composables/files/assets'
import {
  assetFilePreview,
  presentDownload,
  reportDownloadError,
} from '../../composables/files/downloads'
import { sitePreviewAvailable } from '../../composables/files/site-preview'
import { useMobileLayout } from '../../composables/mobile-layout'
import { notify } from '../../composables/notify'
import { useTimeFormat } from '../../composables/time-format'
import { useWorkspaceStore } from '../../stores/workspace'
import { placeBelow } from '../../utils/workspace/canvas-membership'

// One Asset of the timeline: when it came, from where and how, its menu, and its files, which fold.
const props = defineProps<{
  asset: AssetView
  /** The time the timeline is ordered by. */
  time: number
  /** The list is of the Asset's own terminal, so the row does not name it. */
  local: boolean
  icons: boolean
  highlighted: boolean
}>()
const emit = defineEmits<{ addFiles: [] }>()
const { t } = useI18n()
const format = useTimeFormat()
const touch = useMobileLayout()
const assets = useAssets()
const workspace = useWorkspaceStore()
const place = computed(() => assets.place(props.asset))
const menuOpen = ref(false)
const menu = computed<DropdownMenuItem[][]>(() => {
  const { asset } = props
  const items = assetMenuItems(asset)
  const canvases = workspace.canvases.map((canvas) => ({
    label: canvas.name,
    // It lands where any card joining a canvas does: below what it holds.
    onSelect: () =>
      void addAssetCard(canvas.id, asset, placeBelow(canvas, [assetCardSize])[0]!).catch(
        notify.error,
      ),
  }))
  return [
    [
      ...(sitePreviewAvailable ? [items.site] : []),
      ...(canvases.length
        ? [{ label: t('assets.addToCanvas'), icon: 'i-lucide-layers', children: canvases }]
        : []),
      {
        label: t('assets.addFiles'),
        icon: 'i-lucide-file-plus',
        onSelect: () => emit('addFiles'),
      },
      items.download,
      items.copyPull,
      items.details,
      items.owner,
    ],
    [items.delete],
  ]
})
function preview(file: AssetFileView) {
  void presentDownload(assetFilePreview(props.asset, file)).catch(reportDownloadError)
}
</script>

<template>
  <li
    :data-asset="asset.id"
    class="feature-row"
    :class="{ 'asset-highlight': highlighted, unread: asset.unread }"
    @click.capture="readAsset(asset)"
  >
    <div class="feature-row-line">
      <time class="feature-row-time">{{ format.when(time) }}</time>
      <template v-if="!local && place">
        <span aria-hidden="true">·</span>
        <AssetPlace :place="place" />
      </template>
      <span aria-hidden="true">·</span>
      <AssetProvenance :provenance="asset.provenance" :place="place" />
      <UDropdownMenu v-model:open="menuOpen" :items="menu" :content="{ align: 'end' }">
        <UButton
          class="feature-row-menu"
          :active="menuOpen"
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          :size="touch ? 'md' : 'xs'"
          :aria-label="t('common.more')"
          :title="t('common.more')"
          @keydown.enter.space.down="readAsset(asset)"
        />
      </UDropdownMenu>
    </div>
    <AssetFileTree
      :id="asset.id"
      :files="asset.files"
      :name="asset.name"
      :description="asset.description"
      :icons="icons"
      :aria-label="asset.name"
      @read="readAsset(asset)"
      @open="preview"
    />
  </li>
</template>

<style scoped>
.asset-highlight {
  background: var(--asset-highlight);
}
/* The unread bar stays beside the time, independent of the navigation highlight. */
.feature-row-line {
  position: relative;
}
.feature-row-line::before {
  content: '';
  position: absolute;
  inset-block: 0.25rem;
  inset-inline-start: calc(0.25rem - (var(--feature-page-gutter) - var(--asset-row-pad)));
  width: 2px;
  border-radius: 999px;
  background: var(--ui-primary);
  opacity: 0;
  transition: opacity var(--duration) ease;
}
.unread .feature-row-line::before {
  opacity: 1;
}
@media (prefers-reduced-motion: reduce) {
  .feature-row-line::before {
    transition: none;
  }
}
</style>
