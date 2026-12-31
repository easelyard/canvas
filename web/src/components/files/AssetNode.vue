<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { useEventListener, useLocalStorage } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { sitePage } from '@easelyard/whiteboard'
import UButton from '@nuxt/ui/components/Button.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { AssetData } from '../../api/types'
import CanvasCard from '../canvas/CanvasCard.vue'
import CardContent from '../canvas/CardContent.vue'
import ContentZoom from '../canvas/ContentZoom.vue'
import AssetCardFiles from './AssetCardFiles.vue'
import AssetPlace from './AssetPlace.vue'
import AssetProvenance from './AssetProvenance.vue'
import AssetVersionMenu from './AssetVersionMenu.vue'
import FileIcon from './FileIcon.vue'
import FileStepper from './FileStepper.vue'
import FileView from './FileView.vue'
import TextPreviewActions from './TextPreviewActions.vue'
import { vCardControl } from '../../composables/canvas/card-control'
import { cardMenuOpen } from '../../composables/canvas/card-menu'
import { useContentZoom } from '../../composables/canvas/content-zoom'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import { useCardWindow } from '../../composables/document-focus'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useAssetCard } from '../../composables/files/asset-card'
import { assetMenuItems } from '../../composables/files/asset-menu'
import { copyAssetPull } from '../../composables/files/asset-transfer'
import {
  assetHolding,
  displayItem,
  readAsset,
  removeAssetFiles,
  useAssets,
  type AssetDisplay,
} from '../../composables/files/assets'
import { useFileSteps } from '../../composables/files/file-steps'
import { copyCanvasFile } from '../../composables/files/file-transfer'
import { assetFileKey, useFileView } from '../../composables/files/file-view'
import { downloadMedia } from '../../composables/files/media'
import { useOriginPreview } from '../../composables/files/origin-preview'
import { assetSite } from '../../composables/files/site-preview'
import { activeInstance } from '../../composables/instances/instances'
import { notify } from '../../composables/notify'
import { namedByFolder } from '../../utils/files/asset-tree'
import { formatBytes } from '../../utils/files/bytes'
import { isMarkup } from '../../utils/files/markup'
import { stepOffset } from '../../utils/files/preview-step'
import { originPreviewItem, textTools } from '../../utils/files/text-tools'

const { t, n } = useI18n()
const { data, id } = defineProps<{ id: string; data: AssetData }>()
const { shell, graph, layout, openSettings } = useCanvasScene()
const asset = computed(() => data.asset)
const mobilePreview = computed(() => !!data.mobile && !data.focus)
const zoom = useContentZoom(() => data.zoomKey)

const storageKey = computed(() => assetFileKey(data.instanceKey, id))
const { single, file, version, older, filename, url, show, showVersion } = useAssetCard(
  asset,
  storageKey,
)
const focusContent = () => (fileView.value ?? filesContent.value)?.focus()
/** Shows a file, or the list of them, and moves focus into it. */
function open(path: string | null) {
  show(path)
  if (!mobilePreview.value) void nextTick(focusContent)
}
const display = useLocalStorage<AssetDisplay>(() => `${storageKey.value}:display`, 'icons', {
  writeDefaults: false,
  listenToStorageChanges: false,
})
const assets = useAssets()
const place = computed(() => assets.place(asset.value))
const { position, count, beside } = useFileSteps(
  () => asset.value.files,
  () => file.value?.path,
)
/** Steps to the file beside this one. Focus in the file shown goes on to the next. */
function step(offset: -1 | 1) {
  const next = beside(offset)
  if (!next) return
  readAsset(asset.value)
  if (fileView.value?.$el.contains(fileView.value.$el.ownerDocument.activeElement)) open(next.path)
  else show(next.path)
}
/** Whether ← and → are the card's: nothing lies over it, and its layout is not being edited. */
const hostWindow = useCardWindow()
const keysStep = computed(
  () =>
    count.value > 1 &&
    !mobilePreview.value &&
    !cardMenuOpen.value &&
    (hostWindow !== window ||
      (!layout.editing.value &&
        !shell.modalOpen &&
        !shell.sidebarOpen &&
        !shell.connectionsOpen &&
        !shell.featurePage)),
)
function onStepKeydown(event: KeyboardEvent) {
  const offset = keysStep.value ? stepOffset(event) : undefined
  if (!offset) return
  // Handle stepping before VueFlow's node wrapper consumes arrow keys to nudge selected cards.
  event.stopPropagation()
  if (!beside(offset)) return
  event.preventDefault()
  step(offset)
}
// Maximized, the card steps from wherever focus is.
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (data.focus) onStepKeydown(event)
})

const fileView = useTemplateRef<InstanceType<typeof FileView>>('fileView')
const kind = computed(() => fileView.value?.kind)
const textShown = computed(() => !!file.value && kind.value === 'text')
const markup = computed(() => textShown.value && isMarkup(filename.value))
const viewKey = computed(() => `${id}:${file.value?.path ?? ''}`)
const { view, reading, remember } = useFileView(
  () => data.instanceKey,
  () => data.canvasId,
  viewKey,
  markup,
  () => graph.persists(data),
)
const originPreview = useOriginPreview()
function openOrigin() {
  if (version.value?.originPreview && file.value)
    originPreview.open(`/api/assets/${encodeURIComponent(asset.value.id)}`, filename.value, {
      path: file.value.path,
      version: version.value.version,
    })
}
// The card always shows its files; its site opens in the preview, at the page shown if the file
// shown is one (a page shown at an older version, or read from a connection, has its own previews).
const plan = computed(() => assetSite(asset.value))
const page = computed(() =>
  file.value && !older.value && !version.value?.originPreview
    ? sitePage(plan.value, file.value.path)
    : undefined,
)
// An Asset's own page previews as its site from the menu; only a file read from a connection
// previews from its original directory.
const textActions = computed(() => [
  ...textTools(filename.value, view),
  ...(markup.value && version.value?.originPreview
    ? [originPreviewItem({ available: true, busy: originPreview.busy.value, open: openOrigin })]
    : []),
])
const textShortcuts = computed(() =>
  textShown.value && data.focus ? textActions.value.map((item) => item.slot!) : [],
)
const shortcuts = computed(() => [
  ...textShortcuts.value,
  ...(textShown.value && data.focus ? ['zoom'] : []),
  ...(file.value && file.value.versions.length > 1 ? ['versions'] : []),
  'copy',
])
const sourceInstance = { id: activeInstance.value.id, base: activeInstance.value.base }
const filesContent = useTemplateRef<InstanceType<typeof CardContent>>('filesContent')
const menu = computed<DropdownMenuItem[]>(() => {
  const items = assetMenuItems(asset.value, {
    page: page.value,
    document: hostWindow.document,
  })
  const shown = file.value
  return [
    ...(textShown.value ? [...contentZoomMenu(zoom), ...textActions.value] : []),
    ...(plan.value ? [items.site] : []),
    {
      slot: 'copy',
      label: t('fileTransfer.copy'),
      icon: 'i-lucide-copy',
      onSelect: () => {
        readAsset(asset.value)
        copy()
      },
    },
    ...(shown
      ? [{ label: t('panels.file.download'), icon: 'i-lucide-download', onSelect: downloadFile }]
      : [displayItem(display)]),
    ...(single.value ? [] : [items.download]),
    ...(shown && !single.value
      ? [
          {
            label: t('assets.removeFile'),
            icon: 'i-lucide-file-minus',
            onSelect: () => {
              show(null)
              void removeAssetFiles(asset.value, [shown.path]).catch(notify.error)
            },
          },
        ]
      : []),
    items.copyPull,
    items.details,
    items.owner,
    { label: t('common.settings'), icon: 'i-lucide-settings', onSelect: openSettings },
    items.copyId,
    items.delete,
  ]
})
function downloadFile() {
  readAsset(asset.value)
  void downloadMedia(url.value, filename.value).catch(notify.error)
}
/** A shown file copies as that file; the whole Asset copies as its `canvas assets pull`. */
function copy() {
  if (version.value)
    copyCanvasFile(
      { hash: version.value.hash, filename: filename.value },
      sourceInstance,
      hostWindow.document,
    )
  else copyAssetPull(asset.value, hostWindow.document)
}
// The card is named as the Asset is everywhere; one named by its folder is that folder, with a
// folder's icon, and the others have the Asset's own icon, as lists show it.
const title = computed(() => (file.value && !single.value ? filename.value : asset.value.name))
const summary = computed(() =>
  version.value ? formatBytes(version.value.size, n) : assetHolding(asset.value),
)
</script>

<template>
  <CanvasCard
    :id="id"
    kind="asset"
    :data="data"
    :label="title"
    class="file-card"
    header-class="file-header"
    :actions="{
      items: menu,
      shortcuts,
      priority: ['copy', 'versions', 'zoom'],
      canvases: true,
    }"
    :preview="mobilePreview"
    :ready="!!(fileView ?? filesContent)"
    :focus-content="focusContent"
    :data-asset-id="asset.id"
    :data-preview-kind="file ? kind : undefined"
    @click.capture="readAsset(asset)"
    @keydown="onStepKeydown"
  >
    <template #header>
      <UButton
        v-if="file && !single"
        v-card-control
        icon="i-lucide-list"
        color="neutral"
        variant="ghost"
        size="xs"
        :title="t('assets.back')"
        :aria-label="t('assets.back')"
        @click="open(null)"
      />
      <span v-else class="file-icon">
        <FileIcon
          v-if="single || namedByFolder(asset)"
          :name="single ? filename : 'folder/'"
          :size="14"
        />
        <UIcon v-else name="i-lucide-package" class="size-3.5 text-dimmed" />
      </span>
      <span class="file-title" :title="`${title} · ${summary}`">
        <span>{{ title }}</span>
        <span class="file-meta">{{ summary }}</span>
      </span>
    </template>
    <template v-for="key in textShortcuts" :key="key" #[key]>
      <TextPreviewActions :items="textActions" :only="key" />
    </template>
    <template #zoom>
      <ContentZoom v-model="zoom" :mobile="data.mobile" :label="t('common.contentZoom')" />
    </template>
    <template #versions>
      <AssetVersionMenu
        v-if="file && version"
        :asset="asset"
        :file="file"
        :version="version.version"
        :older="older"
        :place="place"
        :mobile="data.mobile"
        @show="showVersion"
      />
    </template>
    <template #copy>
      <UButton
        class="file-copy"
        icon="i-lucide-copy"
        :title="t('fileTransfer.copy')"
        :aria-label="t('fileTransfer.copy')"
        @click="copy"
      />
    </template>
    <FileView
      v-if="file && version"
      :key="url"
      ref="fileView"
      v-model:view="view"
      :path="url"
      :filename="filename"
      :size="version.size"
      :frame-key="`${data.instanceKey}:${id}:${version.hash}`"
      :read-only="mobilePreview"
      :mobile="data.mobile"
      :zoom="data.focus ? zoom : 100"
      :reading="reading"
      @reading="remember"
      @step="step"
    />
    <!-- Every click in a list does something: its first click only picks it (CardContent's layer). -->
    <CardContent
      v-else
      ref="filesContent"
      class="asset-files-frame"
      layer
      :label="title"
      :read-only="mobilePreview"
    >
      <AssetCardFiles
        :asset="asset"
        :display="display"
        :storage="`${storageKey}:folder`"
        @open="open($event.path)"
      />
    </CardContent>
    <nav v-if="count > 1" v-card-control class="asset-step">
      <FileStepper :position="position" :count="count" small @step="step" />
    </nav>
    <footer v-if="!file || single" class="asset-place">
      <template v-if="place">
        <AssetPlace :place="place" />
        <span aria-hidden="true">·</span>
      </template>
      <AssetProvenance :provenance="asset.provenance" :place="place" />
    </footer>
  </CanvasCard>
</template>

<!-- Unscoped: the card and its header are CanvasCard's elements. -->
<style>
.file-card.card-active {
  --card-frame: var(--ui-text-toned);
}
.file-card .file-header {
  padding-left: 0.75rem;
  color: var(--ui-text-toned);
}
.file-card.card-active .file-header {
  background: var(--ui-bg-accented);
}
</style>

<style scoped>
.file-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  color: var(--ui-text);
}
.card-active .file-title {
  color: var(--ui-text-highlighted);
}
.file-meta {
  margin-inline-start: 0.5rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.file-icon {
  display: flex;
  align-items: center;
  flex: none;
}
.asset-files-frame {
  display: flex;
  flex: 1;
  min-height: 0;
}
.asset-step,
.asset-place {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  flex: 0 0 auto;
  min-height: 1.75rem;
  padding: 0 0.5rem;
  border-top: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.asset-place {
  justify-content: flex-start;
}
.mobile-layout .card-focused .file-title {
  font-size: var(--text-base);
  margin-inline: 0.5rem;
}
.mobile-layout .card-focused .file-icon {
  width: 2.75rem;
  height: 2.75rem;
  justify-content: center;
}
</style>
