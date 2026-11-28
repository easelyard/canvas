<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { useI18n } from 'vue-i18n'
import { computed, ref, watch } from 'vue'
import type { NodeProps } from '@vue-flow/core'
import { NodeResizer } from '@vue-flow/node-resizer'
import { useLocalStorage } from '@vueuse/core'
import type { AssetData } from '../../api/types'
import { assetSize, assetTitle, type AssetFileView } from '../../../../shared/assets'
import { blobUrl } from '../../../../shared/blob-url'
import FileIcon from './FileIcon.vue'
import FileView from './FileView.vue'
import AssetPlace from './AssetPlace.vue'
import CardLayoutControls from '../canvas/CardLayoutControls.vue'
import CardPreview from '../canvas/CardPreview.vue'
import CardHeaderActions from '../canvas/CardHeaderActions.vue'
import TextPreviewActions from './TextPreviewActions.vue'
import ContentZoom from '../canvas/ContentZoom.vue'
import { useLayoutCard } from '../../composables/canvas/layout-editing'
import { useTextPreviewActions } from '../../composables/files/text-preview-actions'
import { useSourcePreview } from '../../composables/files/source-preview'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import { useContentZoom } from '../../composables/canvas/content-zoom'
import { isMarkdownFile } from '../../utils/notes/markdown'
import { activeInstance } from '../../composables/instances/instances'
import { copyCanvasFile, fileReference } from '../../utils/files/file-transfer'
import { writeFileReference } from '../../utils/files/file-reference'
import { cutoutPosition, cutoutWidth } from '../../composables/display-cutout'
import { assetFileKey, useFileView } from '../../composables/files/file-view'
import { formatBytes } from '../../utils/files/bytes'
import {
  deleteAsset,
  downloadAsset,
  removeAssetFiles,
  restoreAssetVersion,
} from '../../composables/files/assets'
import { reportDownloadError } from '../../composables/files/downloads'
import { notify } from '../../composables/notify'
import { editAssetOwner } from '../../composables/workspace/dialogs'
import { copyAssetPull } from '../../utils/files/asset-transfer'
import type { FilePreview } from '../../utils/files/file-preview'

const { t, n } = useI18n()
const props = withDefaults(
  defineProps<Pick<NodeProps<AssetData>, 'id' | 'data'> & { selected?: boolean }>(),
  { selected: false },
)
const asset = computed(() => props.data.asset)
const layoutRoot = ref<HTMLElement>()
const { editing } = useLayoutCard(layoutRoot)
const mobilePreview = computed(() => !!props.data.mobile && !props.data.focus)
const zoom = useContentZoom(() => props.data.zoomKey)

// Which file this browser shows of this card, and which of its versions; one file shows at once.
const shown = useLocalStorage<string | null>(
  () => assetFileKey(props.data.instanceId, props.id),
  null,
  { writeDefaults: false, listenToStorageChanges: false },
)
const versionShown = ref<number>()
const single = computed(() => asset.value.files.length === 1)
const file = computed<AssetFileView | undefined>(() =>
  single.value ? asset.value.files[0] : asset.value.files.find((item) => item.path === shown.value),
)
watch(
  () => file.value?.path,
  () => (versionShown.value = undefined),
)
const version = computed(
  () =>
    (versionShown.value !== undefined &&
      file.value?.versions.find((item) => item.version === versionShown.value)) ||
    file.value?.current,
)
const filename = computed(() => file.value?.path.split('/').at(-1) ?? '')
const path = computed(() =>
  file.value && version.value
    ? blobUrl({ hash: version.value.hash, filename: filename.value })
    : '',
)
const step = (offset: number) => {
  const index = asset.value.files.findIndex((item) => item.path === file.value?.path)
  const count = asset.value.files.length
  shown.value = asset.value.files[(index + offset + count) % count]!.path
}

/** The tree as indented rows: each folder once, then its files. */
const rows = computed(() => {
  const result: Array<{
    kind: 'folder' | 'file'
    name: string
    depth: number
    file?: AssetFileView
  }> = []
  const opened: string[] = []
  for (const item of asset.value.files) {
    const parts = item.path.split('/')
    let depth = 0
    while (depth < opened.length && opened[depth] === parts[depth]) depth++
    opened.length = depth
    for (; depth < parts.length - 1; depth++) {
      opened.push(parts[depth]!)
      result.push({ kind: 'folder', name: parts[depth]!, depth })
    }
    result.push({ kind: 'file', name: parts.at(-1)!, depth: parts.length - 1, file: item })
  }
  return result
})

const kind = ref<FilePreview>('file')
const markup = computed(
  () =>
    kind.value === 'text' && (isMarkdownFile(filename.value) || /\.html?$/iu.test(filename.value)),
)
const viewKey = computed(() => `${props.id}:${file.value?.path ?? ''}`)
const { rendered, wrap, formatted, highlighted, reading, remember } = useFileView(
  () => props.data.instanceId,
  () => props.data.canvasId,
  viewKey,
  markup,
  () => props.data.canPersistView(),
)
const sitePreview = useSourcePreview()
const previewBusy = sitePreview.busy
function previewSite() {
  if (version.value?.sourcePreview && file.value)
    sitePreview.open(`/api/assets/${encodeURIComponent(asset.value.id)}`, filename.value, {
      path: file.value.path,
      version: version.value?.version,
    })
}
const textActions = useTextPreviewActions(
  () => filename.value,
  { rendered, wrap, formatted, highlighted },
  { sourcePreview: () => !!version.value?.sourcePreview, busy: previewBusy, preview: previewSite },
)
const showingFile = computed(() => !!file.value)
const textShortcuts = computed(() =>
  showingFile.value && kind.value === 'text' && props.data.focus
    ? textActions.value.map((item) => item.slot!)
    : [],
)
const shortcuts = computed(() => [
  ...textShortcuts.value,
  ...(showingFile.value && kind.value === 'text' && props.data.focus ? ['zoom'] : []),
  ...(showingFile.value && file.value!.versions.length > 1 ? ['versions'] : []),
  'copy',
])
const sourceInstance = { id: activeInstance.value.id, base: activeInstance.value.base }
const view = ref<InstanceType<typeof FileView>>()
const menu = computed<DropdownMenuItem[]>(() => [
  ...(showingFile.value && kind.value === 'text'
    ? [...contentZoomMenu(zoom), ...textActions.value]
    : []),
  { slot: 'copy', label: t('fileTransfer.copy'), icon: 'i-lucide-copy', onSelect: copy },
  ...(showingFile.value
    ? [
        {
          label: t('panels.file.download'),
          icon: 'i-lucide-download',
          onSelect: () => view.value?.download(),
        },
      ]
    : []),
  ...(!single.value
    ? [{ label: t('assets.downloadAll'), icon: 'i-lucide-folder-down', onSelect: downloadAll }]
    : []),
  ...(file.value && !single.value
    ? [
        {
          label: t('assets.removeFile'),
          icon: 'i-lucide-file-minus',
          onSelect: () => {
            const path = file.value!.path
            shown.value = null
            void removeAssetFiles(asset.value, [path]).catch(notify.error)
          },
        },
      ]
    : []),
  {
    label: t('assets.copyPull'),
    icon: 'i-lucide-terminal',
    onSelect: () => copyAssetPull(asset.value),
  },
  {
    label: t('assets.changeOwner'),
    icon: 'i-lucide-square-terminal',
    onSelect: () => void editAssetOwner(asset.value),
  },
  {
    label: t('common.settings'),
    icon: 'i-lucide-settings',
    onSelect: () => props.data.onAction?.('settings', props.id),
  },
  {
    label: t('assets.delete'),
    icon: 'i-lucide-trash',
    color: 'error',
    onSelect: () => void deleteAsset(asset.value).catch(notify.error),
  },
])
const versionItems = computed<DropdownMenuItem[][]>(() => [
  (file.value?.versions ?? []).map((item, index) => ({
    label: t('assets.version', { version: item.version }),
    suffix: new Date(item.createdAt).toLocaleString(),
    icon: item.version === version.value?.version ? 'i-lucide-check' : undefined,
    onSelect: () => (versionShown.value = index ? item.version : undefined),
  })),
  ...(versionShown.value !== undefined
    ? [
        [
          {
            label: t('assets.makeCurrent'),
            icon: 'i-lucide-rotate-ccw',
            onSelect: () =>
              void restoreAssetVersion(asset.value, file.value!.path, versionShown.value!)
                .then(() => (versionShown.value = undefined))
                .catch(notify.error),
          },
        ],
      ]
    : []),
])
function downloadAll() {
  void downloadAsset(asset.value).catch(reportDownloadError)
}
/** A shown file copies as that file; the whole Asset copies as its `canvas assets pull`. */
function copy() {
  if (file.value && version.value)
    copyCanvasFile({ hash: version.value.hash, filename: filename.value }, sourceInstance)
  else copyAssetPull(asset.value)
}
function drag(event: DragEvent) {
  const ok =
    file.value && version.value
      ? writeFileReference(
          event.dataTransfer,
          fileReference({ hash: version.value.hash, filename: filename.value }, sourceInstance),
        )
      : copyAssetPull(asset.value, event.dataTransfer)
  if (!ok) event.preventDefault()
  event.stopPropagation()
}
const title = computed(() =>
  file.value && !single.value ? filename.value : assetTitle(asset.value),
)
const summary = computed(() =>
  single.value || file.value
    ? formatBytes(version.value?.size ?? 0, n)
    : `${t('assets.files', asset.value.files.length)} · ${formatBytes(assetSize(asset.value), n)}`,
)
</script>

<template>
  <NodeResizer
    v-if="!data.mobile && !data.focus"
    :node-id="id"
    :min-width="240"
    :min-height="160"
    :max-width="4000"
    :max-height="3000"
    @resize-start="(event) => data.onResizeStart(id, event.params)"
    @resize-end="
      (event) =>
        data.onResize(id, event.params.width, event.params.height, event.params.x, event.params.y)
    "
  />
  <article
    ref="layoutRoot"
    class="file-card"
    :class="{ 'mobile-card-preview': mobilePreview, 'card-focused': data.focus }"
    :data-asset-id="asset.id"
    :data-preview-kind="file ? kind : undefined"
  >
    <header
      class="file-header drag-handle"
      :class="{ 'cutout-header': data.focus && data.mobile }"
      :data-cutout-position="
        data.focus && data.mobile && cutoutWidth > 0 ? cutoutPosition : undefined
      "
      :style="
        data.focus && data.mobile
          ? { '--cutout-width': `calc(${cutoutWidth}px / var(--ui-zoom))` }
          : undefined
      "
      :inert="mobilePreview || undefined"
      :aria-hidden="mobilePreview || undefined"
    >
      <UButton
        v-if="file && !single"
        class="nodrag"
        icon="i-lucide-list"
        color="neutral"
        variant="ghost"
        size="xs"
        :title="t('assets.back')"
        :aria-label="t('assets.back')"
        @pointerdown.stop
        @click="shown = null"
      />
      <span v-else class="file-icon" :class="{ 'cutout-status': data.focus }"
        ><FileIcon :name="single ? filename : 'folder/'" :size="13"
      /></span>
      <span
        class="file-title"
        :class="{ 'cutout-title': data.focus }"
        :title="`${title} · ${summary}`"
        >{{ title }}<span class="file-meta">{{ summary }}</span></span
      >
      <CardHeaderActions
        class="file-actions"
        :class="{ 'cutout-actions': data.mobile && data.focus }"
        :items="menu"
        :expanded="!!data.focus"
        removable
        :mobile="!!data.mobile && !!data.focus"
        :shortcuts="shortcuts"
        :priority="['copy', 'versions', 'zoom']"
        :add-label="t('app.addToOtherCanvas')"
        :remove-label="t('panels.file.remove')"
        @add="data.onAction?.('add', id)"
        @toggle="data.onAction?.(data.focus ? 'unfocus' : 'focus', id)"
        @remove="data.onRemove(id)"
      >
        <template v-for="key in textShortcuts" :key="key" #[key]
          ><TextPreviewActions
            v-model:rendered="rendered"
            v-model:wrap="wrap"
            v-model:formatted="formatted"
            v-model:highlighted="highlighted"
            :only="key"
            :filename="filename"
            :source-preview="!!version?.sourcePreview"
            :preview-busy="previewBusy"
            @preview="previewSite"
        /></template>
        <template #zoom
          ><ContentZoom v-model="zoom" :mobile="data.mobile" :label="t('common.contentZoom')"
        /></template>
        <template #versions
          ><UDropdownMenu :items="versionItems" :content="{ align: 'end' }"
            ><UButton
              class="nodrag"
              color="neutral"
              variant="ghost"
              size="xs"
              :label="t('assets.version', { version: version?.version ?? 0 })"
              :title="t('assets.versions')"
              @pointerdown.stop /></UDropdownMenu
        ></template>
        <template #copy
          ><UButton
            class="file-copy"
            icon="i-lucide-copy"
            draggable="true"
            :title="t('fileTransfer.copy')"
            :aria-label="t('fileTransfer.copy')"
            @pointerdown.stop
            @click="copy"
            @dragstart="drag"
        /></template>
      </CardHeaderActions>
    </header>
    <FileView
      v-if="file && version"
      ref="view"
      v-model:formatted="formatted"
      v-model:highlighted="highlighted"
      :path="path"
      :filename="filename"
      :size="version.size"
      :frame-key="`${data.instanceId}:${version.hash}`"
      :read-only="mobilePreview"
      :mobile="data.mobile"
      :zoom="data.focus ? zoom : 100"
      :rendered="rendered"
      :wrap="wrap"
      :reading="reading"
      @reading="remember"
      @kind="(value) => (kind = value)"
    />
    <ul v-else class="asset-files card-content nodrag nopan nowheel" @wheel.stop @pointerdown.stop>
      <li
        v-for="(row, index) in rows"
        :key="index"
        :style="{ '--depth': row.depth }"
        :class="row.kind === 'folder' ? 'asset-folder' : 'asset-file'"
      >
        <button v-if="row.file" type="button" @click="shown = row.file.path">
          <FileIcon :name="row.name" :size="13" /><span>{{ row.name }}</span
          ><span class="file-meta">{{ formatBytes(row.file.current.size, n) }}</span>
        </button>
        <span v-else><FileIcon name="folder/" :size="13" />{{ row.name }}</span>
      </li>
    </ul>
    <nav v-if="file && !single" class="asset-step nodrag">
      <UButton
        icon="i-lucide-chevron-left"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('assets.previous')"
        @pointerdown.stop
        @click="step(-1)"
      />
      <span>{{ asset.files.indexOf(file) + 1 }} / {{ asset.files.length }}</span>
      <UButton
        icon="i-lucide-chevron-right"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('assets.next')"
        @pointerdown.stop
        @click="step(1)"
      />
    </nav>
    <footer v-if="!file || single" class="asset-place">
      <AssetPlace :asset="asset" />
    </footer>
    <CardPreview
      v-if="mobilePreview && !editing"
      :label="t('common.openCard', { name: title })"
      @open="data.onAction?.('focus', id)"
    />
  </article>
  <CardLayoutControls
    :id="id"
    :label="title"
    kind="asset"
    :width="data.width"
    :height="data.height"
  />
</template>

<style scoped>
.file-card {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--ui-border-accented);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--surface);
  box-shadow: var(--card-shadow);
}
.file-header {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  flex: 0 0 30px;
  padding: 0 7px 0 10px;
  color: var(--ui-text-toned);
  cursor: grab;
  border-bottom: 1px solid var(--ui-border-accented);
}
.file-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  color: var(--ui-text);
}
.file-meta {
  margin-inline-start: 8px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.file-icon {
  display: flex;
  align-items: center;
  flex: none;
}
.file-copy {
  cursor: grab;
}
.file-copy:active {
  cursor: grabbing;
}
.asset-files {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 4px 0;
  list-style: none;
  font-size: var(--text-sm);
}
.asset-files li > * {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 7px;
  width: 100%;
  min-height: 28px;
  padding: 0 10px 0 calc(10px + var(--depth) * 16px);
  text-align: start;
  color: var(--ui-text);
}
.asset-files li > * > span:first-of-type {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-folder > span {
  color: var(--ui-text-muted);
}
.asset-file button:hover {
  background: var(--ui-bg-elevated);
}
.asset-step,
.asset-place {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 0 0 auto;
  min-height: 28px;
  padding: 0 8px;
  border-top: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.asset-place {
  justify-content: flex-start;
}
.card-focused .file-header {
  cursor: default;
}
.mobile-layout .card-focused .file-header {
  height: calc(44px + var(--mobile-safe-top, 0px));
  flex-basis: calc(44px + var(--mobile-safe-top, 0px));
  padding: var(--mobile-safe-top, 0px) 0 0;
  gap: 0;
}
.mobile-layout .card-focused .file-title {
  font-size: var(--text-base);
  margin-inline: 6px;
}
.mobile-layout .card-focused .file-icon {
  width: 44px;
  height: 44px;
  justify-content: center;
}
.mobile-layout.canvas-fullscreen .card-focused .file-header {
  height: 44px;
  flex-basis: 44px;
  padding-top: 0;
}
</style>
