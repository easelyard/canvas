<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UPagination from '@nuxt/ui/components/Pagination.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFileDialog } from '@vueuse/core'
import type {
  AssetAssociation,
  AssetFileView,
  AssetView,
  ProvenanceKind,
} from '../../../../shared/assets'
import { assetFileName, assetPageSizes, provenanceKinds } from '../../../../shared/assets'
import { blobUrl } from '../../../../shared/blob-url'
import UploadProgress from '../UploadProgress.vue'
import AssetFileTree from './AssetFileTree.vue'
import AssetPlace from './AssetPlace.vue'
import AssetProvenance from './AssetProvenance.vue'
import { iconRoot, listRows } from '../../utils/files/asset-tree'
import {
  addAssetCard,
  assetLabel,
  deleteAsset,
  displayItem,
  downloadAsset,
  useAssetDisplay,
  useAssetOrder,
  useAssetPage,
  useAssetPageSize,
  useAssets,
} from '../../composables/files/assets'
import { useAssetFolders } from '../../composables/files/asset-folders'
import {
  presentDownload,
  presentSite,
  reportDownloadError,
} from '../../composables/files/downloads'
import { assetSite } from '../../composables/files/site-preview'
import { notify } from '../../composables/notify'
import { confirmAssetReplace, editAssetOwner } from '../../composables/workspace/dialogs'
import { copyAssetPull } from '../../utils/files/asset-transfer'
import { readAssetSources } from '../../utils/files/asset-sources'
import { uploadAsset } from '../../utils/files/asset-upload'
import { provenanceIcons } from '../../utils/files/provenance'
import { apiContext } from '../../api/api'
import { useMobileLayout } from '../../composables/mobile-layout'
import { useWorkspaceStore } from '../../stores/workspace'

// Every Asset as one timeline, newest first, a page at a time. A terminal's list shows the same
// rows for one window. Each Asset is one row that folds, as a tree or as icons.
const props = defineProps<{
  /** Only this terminal's Assets; uploads here belong to it. */
  window?: { sourceId: string; windowId: string }
  /** Scrolled into view and outlined once shown. */
  focus?: string
  compact?: boolean
}>()
const { t, d } = useI18n()
const touch = useMobileLayout()
const buttonSize = computed(() => (touch.value ? 'lg' : 'sm'))
const assets = useAssets()
const workspace = useWorkspaceStore()
const order = useAssetOrder()
const display = useAssetDisplay()
const size = useAssetPageSize()
const folders = useAssetFolders()
const root = ref<HTMLElement>()
const timeline = ref<HTMLElement>()

const page = ref(1)
// Which kind of write's Assets the list shows; every kind unless one is picked. A filter is the
// question of one look at the list, so it is not kept for the next.
const provenance = ref<ProvenanceKind>()
// A focus asks once for the page that holds it, then the timeline pages freely. An Asset asked
// for is shown whatever the filter, which it clears.
const seeking = ref(props.focus)
const highlighted = ref(props.focus)
watch(
  () => props.focus,
  (id) => {
    seeking.value = highlighted.value = id
    if (id) provenance.value = undefined
  },
)
watch([order, size, provenance], () => (page.value = 1))
const { result } = useAssetPage(() => ({
  order: order.value,
  size: size.value,
  page: page.value,
  ...(seeking.value ? { focus: seeking.value } : {}),
  ...(props.window ? { window: props.window } : {}),
  ...(provenance.value ? { provenance: provenance.value } : {}),
}))
const list = computed(() => result.value?.items ?? [])
const places = computed(() => new Map(list.value.map((asset) => [asset.id, assets.place(asset)])))
const total = computed(() => result.value?.total ?? 0)
watch(
  result,
  async (value) => {
    if (!value) return
    page.value = value.page
    const id = seeking.value
    if (!id) return
    seeking.value = undefined
    await nextTick()
    root.value?.querySelector(`[data-asset="${id}"]`)?.scrollIntoView({ block: 'center' })
  },
  { flush: 'post' },
)
watch(page, () => timeline.value?.scrollTo({ top: 0 }))
// What the list shows is read: a terminal's Assets, or on the page all of them.
assets.keepSeen(() => props.window)

const count = (files: number) => t('assets.files', files)
// The rows that fold, as the view in use draws them; the trees are the ones the rows are drawn from.
const roots = computed(() =>
  list.value.flatMap((asset) => {
    const row =
      display.value === 'icons'
        ? iconRoot(asset.files, asset.description, count)
        : listRows(asset.files, asset.description, count)[0]!
    return row.children ? [{ asset: asset.id, root: row.key }] : []
  }),
)
const anyOpen = computed(() => roots.value.some(({ asset, root }) => folders.isOpen(asset, root)))
const viewItems = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: anyOpen.value ? t('assets.collapseAll') : t('assets.expandAll'),
      icon: anyOpen.value ? 'i-lucide-fold-vertical' : 'i-lucide-unfold-vertical',
      disabled: !roots.value.length,
      onSelect: () => folders.setAll(roots.value, !anyOpen.value),
    },
    displayItem(display),
  ],
])
const orderItems = computed<DropdownMenuItem[]>(() =>
  (['created', 'updated'] as const).map((value) => ({
    label: value === 'created' ? t('assets.byCreated') : t('assets.byUpdated'),
    type: 'checkbox' as const,
    checked: order.value === value,
    onUpdateChecked: () => (order.value = value),
  })),
)
const provenanceItems = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: t('assets.provenance.all'),
      type: 'checkbox' as const,
      checked: !provenance.value,
      onUpdateChecked: () => (provenance.value = undefined),
    },
  ],
  provenanceKinds.map((kind) => ({
    label: t(`assets.provenance.${kind}`),
    icon: provenanceIcons[kind],
    type: 'checkbox' as const,
    checked: provenance.value === kind,
    onUpdateChecked: () => (provenance.value = kind),
  })),
])
const sizes = computed(() =>
  assetPageSizes.map((value) => ({
    value: value as number,
    label: t('assets.perPage', { count: value }),
  })),
)

const progress = ref<{ name: string; transferred: number; total: number }>()
const failure = ref('')
let current: AbortController | undefined
async function upload(files: File[] | DataTransfer, to?: AssetView) {
  if (current) return
  const request = (current = new AbortController())
  failure.value = ''
  try {
    const sources = await readAssetSources(files)
    const association: AssetAssociation | undefined = props.window
    progress.value = { name: '', transferred: 0, total: 1 }
    await uploadAsset(
      sources,
      to
        ? { to: to.id, confirmReplace: confirmAssetReplace }
        : { ...(association ? { association } : {}) },
      (value) => (progress.value = { ...value }),
      request.signal,
      apiContext(),
    )
  } catch (reason) {
    if (!request.signal.aborted)
      failure.value =
        reason instanceof Error
          ? reason.message.startsWith('assets.')
            ? t(reason.message)
            : reason.message
          : String(reason)
  } finally {
    if (current === request) {
      current = undefined
      progress.value = undefined
    }
  }
}
// An upload belongs to the list that shows its progress; closing the list cancels it.
onBeforeUnmount(() => current?.abort())
const files = useFileDialog({ multiple: true, reset: true })
const folder = useFileDialog({ directory: true, reset: true })
let adding: AssetView | undefined
files.onChange((chosen) => chosen?.length && void upload([...chosen], adding))
folder.onChange((chosen) => chosen?.length && void upload([...chosen], adding))
function choose(kind: 'files' | 'folder', to?: AssetView) {
  adding = to
  ;(kind === 'files' ? files : folder).open()
}
function drop(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  void upload(event.dataTransfer)
}

/** A custom canvas to place a card on: this browser's current one, if any. */
const canvases = computed(() => workspace.canvases)
function actions(asset: AssetView): DropdownMenuItem[][] {
  return [
    [
      ...(assetSite(asset)
        ? [
            {
              label: t('panels.site.preview'),
              icon: 'i-lucide-globe',
              onSelect: () => presentSite(asset),
            },
          ]
        : []),
      ...(canvases.value.length
        ? [
            {
              label: t('assets.addToCanvas'),
              icon: 'i-lucide-layers',
              children: canvases.value.map((canvas) => ({
                label: canvas.name,
                onSelect: () =>
                  void addAssetCard(canvas.id, asset, { x: 80, y: 80 }).catch(notify.error),
              })),
            },
          ]
        : []),
      {
        label: t('assets.addFiles'),
        icon: 'i-lucide-file-plus',
        onSelect: () => choose('files', asset),
      },
      {
        label: t('assets.downloadAll'),
        icon: 'i-lucide-folder-down',
        onSelect: () => void downloadAsset(asset).catch(reportDownloadError),
      },
      {
        label: t('assets.copyPull'),
        icon: 'i-lucide-terminal',
        onSelect: () => copyAssetPull(asset),
      },
      {
        label: t('assets.changeOwner'),
        icon: 'i-lucide-square-terminal',
        onSelect: () => void editAssetOwner(asset),
      },
    ],
    [
      {
        label: t('assets.delete'),
        icon: 'i-lucide-trash',
        color: 'error',
        onSelect: () => void deleteAsset(asset).catch(notify.error),
      },
    ],
  ]
}
function preview(asset: AssetView, file: AssetFileView) {
  const filename = assetFileName(file.path)
  void presentDownload({
    id: `${asset.id}:${file.path}:${file.current.version}`,
    filename,
    size: file.current.size,
    mime: file.mime,
    url: blobUrl({ hash: file.current.hash, filename }),
    asset,
    path: file.path,
  }).catch(reportDownloadError)
}
const when = (asset: AssetView) =>
  d(order.value === 'updated' ? asset.updatedAt : asset.createdAt, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
</script>

<template>
  <section ref="root" class="assets" :class="{ compact }" @dragover.prevent @drop="drop">
    <header class="assets-bar">
      <h2 class="assets-title">{{ window ? t('assets.associated') : t('assets.global') }}</h2>
      <span class="grow" />
      <!-- Toolbar buttons as everywhere in the app (the composer, card headers): ghost, neutral. -->
      <UDropdownMenu :items="viewItems" :content="{ align: 'end' }"
        ><UButton
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          :size="buttonSize"
          :aria-label="t('common.more')"
          :title="t('common.more')"
      /></UDropdownMenu>
      <UDropdownMenu :items="provenanceItems" :content="{ align: 'end' }"
        ><UButton
          icon="i-lucide-list-filter"
          color="neutral"
          variant="ghost"
          active-color="primary"
          active-variant="soft"
          :active="!!provenance"
          :size="buttonSize"
          :aria-label="t('assets.provenance.title')"
          :title="t('assets.provenance.title')"
      /></UDropdownMenu>
      <UDropdownMenu :items="orderItems" :content="{ align: 'end' }"
        ><UButton
          icon="i-lucide-arrow-down-wide-narrow"
          color="neutral"
          variant="ghost"
          :size="buttonSize"
          :aria-label="t('assets.order')"
          :title="t('assets.order')"
      /></UDropdownMenu>
      <UButton
        icon="i-lucide-upload"
        color="neutral"
        variant="ghost"
        :size="buttonSize"
        :label="t('assets.upload')"
        :aria-label="t('assets.upload')"
        :title="t('assets.upload')"
        :disabled="!!progress"
        @click="choose('files')"
      />
      <UButton
        icon="i-lucide-folder-up"
        color="neutral"
        variant="ghost"
        :size="buttonSize"
        :label="t('assets.uploadFolder')"
        :aria-label="t('assets.uploadFolder')"
        :title="t('assets.uploadFolder')"
        :disabled="!!progress"
        @click="choose('folder')"
      />
    </header>
    <UploadProgress
      v-if="progress || failure"
      :name="progress?.name || ''"
      :status="failure || t('assets.uploading')"
      :transferred="progress?.transferred"
      :total="progress?.total"
      :active="!!progress"
      :failed="!!failure"
      @cancel="progress ? current?.abort() : (failure = '')"
    />
    <ol ref="timeline" class="assets-timeline">
      <li
        v-for="asset in list"
        :key="asset.id"
        :data-asset="asset.id"
        class="asset-row"
        :class="{ highlighted: highlighted === asset.id }"
      >
        <div class="asset-line">
          <time class="asset-time">{{ when(asset) }}</time>
          <template v-if="!window"
            ><span aria-hidden="true">·</span><AssetPlace :place="places.get(asset.id)!"
          /></template>
          <span aria-hidden="true">·</span
          ><AssetProvenance :provenance="asset.provenance" :place="places.get(asset.id)" />
          <UDropdownMenu :items="actions(asset)" :content="{ align: 'end' }"
            ><UButton
              class="asset-menu"
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              :size="touch ? 'md' : 'xs'"
              :aria-label="t('common.more')"
              :title="t('common.more')"
          /></UDropdownMenu>
        </div>
        <AssetFileTree
          :id="asset.id"
          :files="asset.files"
          :description="asset.description"
          :icons="display === 'icons'"
          :aria-label="assetLabel(asset)"
          @open="(file) => preview(asset, file)"
        />
      </li>
    </ol>
    <footer v-if="total > assetPageSizes[0]" class="assets-pager">
      <UPagination
        v-model:page="page"
        :total="total"
        :items-per-page="size"
        :sibling-count="compact ? 0 : 1"
        size="sm"
        color="neutral"
        variant="ghost"
        active-color="neutral"
        active-variant="soft"
        show-edges
      />
      <USelect
        v-model="size"
        :items="sizes"
        size="sm"
        :aria-label="t('assets.pageSize')"
        class="assets-page-size"
      />
    </footer>
  </section>
</template>

<style scoped>
/* One gutter for the whole list: the heading, each Asset's time line and the names in its rows
   start at it, and the row hover backgrounds reach out by their own padding around it. */
.assets {
  --assets-gutter: 16px;
  container: assets / inline-size;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.assets.compact {
  --assets-gutter: 12px;
}
.assets-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 10px var(--assets-gutter);
  border-bottom: 1px solid var(--ui-border);
}
.compact .assets-bar {
  padding-block: 6px;
}
/* A narrow bar keeps the heading whole: its buttons drop their words, keeping their names. */
@container assets (width < 36rem) {
  .assets-bar :deep([data-slot='label']) {
    display: none;
  }
}
.assets-title {
  min-width: 0;
  margin-inline-end: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  font-weight: 600;
}
.assets-pager {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 16px;
  padding: 8px var(--assets-gutter);
  border-top: 1px solid var(--ui-border);
}
.compact .assets-pager {
  padding-block: 6px;
}
.assets-page-size {
  width: 8rem;
}
/* The page reads as one column, its bar lined up with it; a terminal's list keeps its width. */
.assets:not(.compact) .assets-bar {
  padding-inline: max(var(--assets-gutter), calc((100% - 60rem) / 2 + var(--assets-gutter)));
}
.assets:not(.compact) .asset-row {
  width: min(100%, 60rem);
  margin-inline: auto;
}
.assets-timeline {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 4px 0;
  list-style: none;
}
/* A row is exactly as wide as the list: its tree wraps or narrows inside it, never past it. */
.asset-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  padding: 6px calc(var(--assets-gutter) - var(--asset-row-pad));
}
.compact .asset-row {
  padding-block: 4px;
}
/* The focused Asset is marked inside the row, taking none of its width. */
.asset-row.highlighted {
  background: var(--ui-bg-elevated);
  box-shadow: inset 2px 0 var(--ui-primary);
}
/* The time and where the Asset belongs, at the names' column; its menu at the details' end. */
.asset-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-inline: var(--asset-row-pad);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.asset-time {
  flex: none;
}
.asset-menu {
  margin-block: -4px;
  margin-inline: auto -4px;
}
</style>
