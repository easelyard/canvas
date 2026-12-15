<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import { useCardSurface } from '../../composables/canvas/card-surface'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { useI18n } from 'vue-i18n'
import { computed, nextTick, ref, watch } from 'vue'
import type { NodeProps } from '@vue-flow/core'
import { NodeResizer } from '@vue-flow/node-resizer'
import { useEventListener, useLocalStorage } from '@vueuse/core'
import type { AssetData } from '../../api/types'
import { assetFileName, assetFolder, type AssetFileView } from '../../../../shared/assets'
import { blobUrl } from '../../../../shared/blob-url'
import FileIcon from './FileIcon.vue'
import AssetFileTree from './AssetFileTree.vue'
import AssetFileGrid from './AssetFileGrid.vue'
import AssetPathBar from './AssetPathBar.vue'
import FileView from './FileView.vue'
import AssetPlace from './AssetPlace.vue'
import AssetProvenance from './AssetProvenance.vue'
import CardLayoutControls from '../canvas/CardLayoutControls.vue'
import CardPreview from '../canvas/CardPreview.vue'
import CardHeader from '../canvas/CardHeader.vue'
import CardHeaderActions from '../canvas/CardHeaderActions.vue'
import TextPreviewActions from './TextPreviewActions.vue'
import FileStepper from './FileStepper.vue'
import ContentZoom from '../canvas/ContentZoom.vue'
import { useLayoutCard } from '../../composables/canvas/layout-editing'
import CardContent from '../canvas/CardContent.vue'
import { useCardActivation, useCardActive } from '../../composables/canvas/card-activation'
import { cardMenuOpen } from '../../composables/canvas/card-menu'
import { useTextPreviewActions } from '../../composables/files/text-preview-actions'
import { useOriginPreview } from '../../composables/files/origin-preview'
import { assetSite } from '../../composables/files/site-preview'
import { sitePage } from '../../utils/files/site-preview'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import { useContentZoom } from '../../composables/canvas/content-zoom'
import { useTimeFormat } from '../../composables/time-format'
import { isMarkdownFile } from '../../utils/notes/markdown'
import { activeInstance } from '../../composables/instances/instances'
import { copyCanvasFile, fileReference } from '../../utils/files/file-transfer'
import { writeFileReference } from '../../utils/files/file-reference'
import { assetFileKey, useFileView } from '../../composables/files/file-view'
import { formatBytes } from '../../utils/files/bytes'
import { cardRows, levelFiles } from '../../utils/files/asset-tree'
import {
  assetHolding,
  assetLabel,
  deleteAsset,
  displayItem,
  downloadAsset,
  removeAssetFiles,
  restoreAssetVersion,
  useAssetRead,
  useAssets,
  type AssetDisplay,
} from '../../composables/files/assets'
import { useFolderView } from '../../composables/files/asset-folders'
import { presentSite, reportDownloadError } from '../../composables/files/downloads'
import { downloadMedia } from '../../composables/files/media'
import { notify } from '../../composables/notify'
import { editAssetDetails, editAssetOwner } from '../../composables/workspace/dialogs'
import { copyAssetPull } from '../../utils/files/asset-transfer'
import type { FilePreview } from '../../utils/files/file-preview'
import { canStepAssetCard, stepOffset } from '../../utils/files/preview-step'
import { useShellStore } from '../../stores/shell'

const { t, n } = useI18n()
const format = useTimeFormat()
const props = withDefaults(
  defineProps<Pick<NodeProps<AssetData>, 'id' | 'data'> & { selected?: boolean }>(),
  { selected: false },
)
const asset = computed(() => props.data.asset)
// A click anywhere on the card reads its Asset, as a keyboard activation of one of its files does.
const read = useAssetRead()
const layoutRoot = ref<HTMLElement>()
const { editing } = useLayoutCard(layoutRoot)
const mobilePreview = computed(() => !!props.data.mobile && !props.data.focus)
const zoom = useContentZoom(() => props.data.zoomKey)

// Which file this browser shows of this card, and which of its versions; one file shows at once.
/** A file of the Asset, shown in the card: the person opened it, so the Asset is read. */
function open(path: string) {
  read(asset.value)
  shown.value = path
  if (!mobilePreview.value) void nextTick(() => view.value?.focus())
}
const shown = useLocalStorage<string | null>(
  () => assetFileKey(props.data.instanceKey, props.id),
  null,
  { writeDefaults: false, listenToStorageChanges: false },
)
const versionShown = ref<number>()
// How this card lists its files, icons by default, and the folder its icons stand in.
const display = useLocalStorage<AssetDisplay>(
  () => `${assetFileKey(props.data.instanceKey, props.id)}:display`,
  'icons',
  { writeDefaults: false, listenToStorageChanges: false },
)
const folder = useLocalStorage<string>(
  () => `${assetFileKey(props.data.instanceKey, props.id)}:folder`,
  '',
  { writeDefaults: false, listenToStorageChanges: false },
)
const folderNamed = computed(() => assetFolder(asset.value.files) === asset.value.name)
const assets = useAssets()
const place = computed(() => assets.place(asset.value))
const rows = computed(() => cardRows(asset.value, false))
const folderView = useFolderView(() => rows.value, folder)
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
const filename = computed(() => (file.value ? assetFileName(file.value.path) : ''))
const path = computed(() =>
  file.value && version.value
    ? blobUrl({ hash: version.value.hash, filename: filename.value })
    : '',
)
// Previous and next go through the files beside the one shown, in its folder, as the tree lists
// them, as a preview's do.
const order = computed(() => (file.value ? levelFiles(asset.value.files, file.value.path) : []))
const position = computed(() => order.value.findIndex((item) => item.path === file.value?.path))
const step = (offset: -1 | 1, keepFocus = false) => {
  const next = order.value[position.value + offset]
  if (!next) return
  shown.value = next.path
  // Keep focus on the persistent CardContent host when stepping replaces the inner preview child.
  if (keepFocus && !mobilePreview.value) void nextTick(() => view.value?.focus())
}
const shell = useShellStore()
function onStepKeydown(event: KeyboardEvent) {
  const activeInside =
    !!layoutRoot.value &&
    document.activeElement instanceof Node &&
    layoutRoot.value.contains(document.activeElement)
  if (
    !canStepAssetCard({
      showingFile: showingFile.value,
      siblings: order.value.length,
      mobilePreview: mobilePreview.value,
      editing: editing.value,
      blocked:
        shell.modalOpen ||
        shell.sidebarOpen ||
        shell.connectionsOpen ||
        !!shell.featurePage ||
        cardMenuOpen.value,
      maximized: !!props.data.focus,
      activeInside,
    })
  )
    return
  const offset = stepOffset(event)
  if (!offset) return
  // Handle stepping before VueFlow's node wrapper consumes arrow keys to nudge selected cards.
  event.stopPropagation()
  if (!order.value[position.value + offset]) return
  event.preventDefault()
  step(offset, activeInside || !!props.data.focus)
}
useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (props.data.focus) onStepKeydown(event)
})

const kind = ref<FilePreview>('file')
const markup = computed(
  () =>
    kind.value === 'text' && (isMarkdownFile(filename.value) || /\.html?$/iu.test(filename.value)),
)
const viewKey = computed(() => `${props.id}:${file.value?.path ?? ''}`)
const { rendered, wrap, formatted, highlighted, reading, remember } = useFileView(
  () => props.data.instanceKey,
  () => props.data.canvasId,
  viewKey,
  markup,
  () => props.data.canPersistView(),
)
const sitePreview = useOriginPreview()
const previewBusy = sitePreview.busy
function previewSite() {
  if (version.value?.originPreview && file.value)
    sitePreview.open(`/api/assets/${encodeURIComponent(asset.value.id)}`, filename.value, {
      path: file.value.path,
      version: version.value?.version,
    })
}
// The card always shows its files; its site opens in the preview, at the page shown if the file
// shown is one (a page shown at an older version, or read from a connection, has its own previews).
const plan = computed(() => assetSite(asset.value))
const page = computed(() =>
  file.value && versionShown.value === undefined && !version.value?.originPreview
    ? sitePage(plan.value, file.value.path)
    : undefined,
)
const textActions = useTextPreviewActions(
  () => filename.value,
  { rendered, wrap, formatted, highlighted },
  {
    originPreview: () => !!version.value?.originPreview,
    busy: previewBusy,
    // An Asset's own page previews as its site from the menu; only a file read from a connection
    // previews from its original directory.
    hideSite: () => !version.value?.originPreview,
    preview: previewSite,
  },
)
const siteItem = computed<DropdownMenuItem | undefined>(() =>
  plan.value
    ? {
        label: t('assets.previewSite'),
        icon: 'i-lucide-globe',
        onSelect: () => presentSite(asset.value, page.value),
      }
    : undefined,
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
const filesContent = ref<InstanceType<typeof CardContent>>()
// Whether the file or the list holds focus: the card is active while either does.
const cardActive = useCardActive(layoutRoot)
// A press anywhere on the card makes it active: the file shown, or the list of files.
useCardActivation(layoutRoot, () => {
  if (mobilePreview.value || editing.value) return
  if (file.value) view.value?.focus()
  else filesContent.value?.focus()
})
const menu = computed<DropdownMenuItem[]>(() => [
  ...(showingFile.value && kind.value === 'text'
    ? [...contentZoomMenu(zoom), ...textActions.value]
    : []),
  ...(siteItem.value ? [siteItem.value] : []),
  { slot: 'copy', label: t('fileTransfer.copy'), icon: 'i-lucide-copy', onSelect: copy },
  ...(file.value && (single.value || showingFile.value)
    ? [{ label: t('panels.file.download'), icon: 'i-lucide-download', onSelect: downloadFile }]
    : []),
  ...(!single.value && !file.value ? [displayItem(display)] : []),
  ...(!single.value
    ? [{ label: t('assets.downloadAll'), icon: 'i-lucide-folder-down', onSelect: downloadAll }]
    : []),
  ...(showingFile.value && !single.value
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
    label: t('assets.editDetails'),
    icon: 'i-lucide-pencil',
    onSelect: () => void editAssetDetails(asset.value),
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
// Each version says when it was written and how; the one shown is checked.
const versionItems = computed(() => [
  (file.value?.versions ?? []).map((item, index) => ({
    slot: 'version' as const,
    label: t('assets.version', { version: item.version }),
    description: format.when(item.createdAt),
    provenance: item.provenance,
    type: 'checkbox' as const,
    checked: item.version === version.value?.version,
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
const versionTrigger = ref<{ $el: HTMLElement }>()
const { open: versionOpen, surface: versionSurface } = useCardSurface({
  trigger: computed(() => versionTrigger.value?.$el),
  mobile: () => !!props.data.mobile,
  items: () => versionItems.value,
})
function downloadAll() {
  void downloadAsset(asset.value).catch(reportDownloadError)
}
function downloadFile() {
  void downloadMedia(path.value, filename.value).catch(reportDownloadError)
}
/** A shown file copies as that file; the whole Asset copies as its `canvas assets pull`. */
const copiesFile = computed(() => (showingFile.value || single.value) && !!version.value)
function copy() {
  if (copiesFile.value)
    copyCanvasFile({ hash: version.value!.hash, filename: filename.value }, sourceInstance)
  else copyAssetPull(asset.value)
}
function drag(event: DragEvent) {
  const ok =
    copiesFile.value && version.value
      ? writeFileReference(
          event.dataTransfer,
          fileReference({ hash: version.value.hash, filename: filename.value }, sourceInstance),
        )
      : copyAssetPull(asset.value, event.dataTransfer)
  if (!ok) event.preventDefault()
  event.stopPropagation()
}
// The card is named as the Asset is everywhere; one named by its folder is that folder, with a
// folder's icon, and the others have the Asset's own icon, as lists show it.
const title = computed(() =>
  showingFile.value && !single.value ? filename.value : assetLabel(asset.value),
)
const summary = computed(() =>
  single.value || showingFile.value
    ? formatBytes(version.value?.size ?? 0, n)
    : assetHolding(asset.value),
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
    :class="{
      'mobile-card-preview': mobilePreview,
      'card-focused': data.focus,
      'card-active': cardActive,
    }"
    :data-asset-id="asset.id"
    :data-preview-kind="file ? kind : undefined"
    @click.capture="read(asset)"
    @keydown="onStepKeydown"
  >
    <CardHeader
      class="file-header drag-handle"
      :split="!!data.focus && !!data.mobile"
      :edge="!!data.focus && !!data.mobile"
      :inert="mobilePreview || undefined"
      :aria-hidden="mobilePreview || undefined"
    >
      <UButton
        v-if="showingFile && !single"
        v-card-control
        icon="i-lucide-list"
        color="neutral"
        variant="ghost"
        size="xs"
        :title="t('assets.back')"
        :aria-label="t('assets.back')"
        @click="shown = null"
      />
      <span v-else class="file-icon">
        <FileIcon v-if="single || folderNamed" :name="single ? filename : 'folder/'" :size="13" />
        <UIcon v-else name="i-lucide-package" class="size-[13px] text-dimmed" />
      </span>
      <span class="file-title" :title="`${title} · ${summary}`">
        <span>{{ title }}</span>
        <span class="file-meta">{{ summary }}</span>
      </span>
      <template #actions>
        <CardHeaderActions
          class="file-actions"
          :items="menu"
          :expanded="!!data.focus"
          removable
          :mobile="!!data.mobile && !!data.focus"
          :shortcuts="shortcuts"
          :priority="['copy', 'versions', 'zoom']"
          canvases
          :remove-label="t('panels.file.remove')"
          @canvases="data.onAction?.('canvases', id)"
          @toggle="data.onAction?.(data.focus ? 'unfocus' : 'focus', id)"
          @remove="data.onRemove(id)"
        >
          <template v-for="key in textShortcuts" :key="key" #[key]>
            <TextPreviewActions
              v-model:rendered="rendered"
              v-model:wrap="wrap"
              v-model:formatted="formatted"
              v-model:highlighted="highlighted"
              :only="key"
              :filename="filename"
              :origin-preview="!!version?.originPreview"
              :preview-busy="previewBusy"
              :hide-site="!version?.originPreview"
              @preview="previewSite"
            />
          </template>
          <template #zoom>
            <ContentZoom v-model="zoom" :mobile="data.mobile" :label="t('common.contentZoom')" />
          </template>
          <template #versions>
            <UDropdownMenu v-bind="versionSurface" :items="versionItems">
              <UButton
                ref="versionTrigger"
                :active="versionOpen"
                color="neutral"
                variant="ghost"
                size="xs"
                :label="t('assets.version', { version: version?.version ?? 0 })"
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
          <template #copy>
            <UButton
              class="file-copy"
              icon="i-lucide-copy"
              draggable="true"
              :title="t('fileTransfer.copy')"
              :aria-label="t('fileTransfer.copy')"
              @click="copy"
              @dragstart="drag"
            />
          </template>
        </CardHeaderActions>
      </template>
    </CardHeader>
    <FileView
      v-if="file && version"
      ref="view"
      v-model:formatted="formatted"
      v-model:highlighted="highlighted"
      :path="path"
      :filename="filename"
      :size="version.size"
      :frame-key="`${data.instanceKey}:${version.hash}`"
      :read-only="mobilePreview"
      :mobile="data.mobile"
      :zoom="data.focus ? zoom : 100"
      :rendered="rendered"
      :wrap="wrap"
      :reading="reading"
      @reading="remember"
      @step="step($event, true)"
      @kind="(value) => (kind = value)"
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
      <div class="asset-files">
        <p
          v-if="!showingFile && asset.description.trim()"
          class="asset-description"
          :title="asset.description"
        >
          {{ asset.description }}
        </p>
        <template v-if="display === 'icons'">
          <AssetPathBar
            v-if="rows.some((row) => row.children)"
            class="asset-card-path"
            :name="title"
            :folder="folderNamed"
            :trail="folderView.trail.value"
            @go="folderView.go"
          />
          <AssetFileGrid
            :nodes="folderView.shown.value"
            @open="(item) => open(item.path)"
            @enter="folderView.go"
            @up="folderView.up"
          />
        </template>
        <AssetFileTree
          v-else
          :id="asset.id"
          :files="asset.files"
          :name="asset.name"
          :unread="asset.unread"
          card
          :aria-label="title"
          @open="(item) => open(item.path)"
        />
      </div>
    </CardContent>
    <nav v-if="showingFile && order.length > 1" v-card-control class="asset-step">
      <FileStepper :position="position" :count="order.length" small @step="step" />
    </nav>
    <footer v-if="!showingFile || single" class="asset-place">
      <template v-if="place">
        <AssetPlace :place="place" />
        <span aria-hidden="true">·</span>
      </template>
      <AssetProvenance :provenance="asset.provenance" :place="place" />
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
.asset-files-frame {
  display: flex;
  flex: 1;
  min-height: 0;
}
.asset-files {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 4px;
}
/* GNOME Files' path bar, kept in view while the tiles scroll. */
.asset-card-path {
  position: sticky;
  top: 0;
  z-index: 1;
  margin-bottom: 4px;
  padding: 2px;
  border-radius: var(--ui-radius);
  background: var(--ui-bg-elevated);
  font-size: var(--text-xs);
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
/* The Asset's own words about itself, under the header that names it. */
.asset-description {
  overflow: hidden;
  margin: 0;
  padding: 3px 10px 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.card-focused .file-header {
  cursor: default;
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
</style>
