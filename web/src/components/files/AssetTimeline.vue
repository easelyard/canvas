<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFileDialog } from '@vueuse/core'
import type { AssetAssociation, AssetFileView, AssetView } from '../../../../shared/assets'
import { assetSize, assetTitle } from '../../../../shared/assets'
import { blobUrl } from '../../../../shared/blob-url'
import SegmentedControl from '../SegmentedControl.vue'
import UploadProgress from '../UploadProgress.vue'
import AssetFileTree from './AssetFileTree.vue'
import AssetPlace from './AssetPlace.vue'
import { formatBytes } from '../../utils/files/bytes'
import { addAssetCard, deleteAsset, downloadAsset, useAssets } from '../../composables/files/assets'
import { presentDownload, reportDownloadError } from '../../composables/files/downloads'
import { notify } from '../../composables/notify'
import { confirmAssetReplace, editAssetOwner } from '../../composables/workspace/dialogs'
import { copyAssetPull } from '../../utils/files/asset-transfer'
import { readAssetSources } from '../../utils/files/asset-sources'
import { uploadAsset } from '../../utils/files/asset-upload'
import { apiContext } from '../../api/api'
import { useWorkspaceStore } from '../../stores/workspace'

// Every Asset as one timeline, newest first. A terminal's list shows the same rows for one window.
const props = defineProps<{
  /** Only this terminal's Assets; uploads here belong to it. */
  window?: { sourceId: string; windowId: string }
  /** Scrolled into view and outlined once shown. */
  focus?: string
  compact?: boolean
}>()
const { t, n, d } = useI18n()
const assets = useAssets()
const workspace = useWorkspaceStore()
const list = computed(() =>
  props.window
    ? assets.ofWindow(props.window.sourceId, props.window.windowId)
    : assets.ordered.value,
)
const orders = computed(() => [
  { value: 'created' as const, label: t('assets.byCreated') },
  { value: 'updated' as const, label: t('assets.byUpdated') },
])
const highlighted = ref(props.focus)
const root = ref<HTMLElement>()
watch(
  () => props.focus,
  async (id) => {
    highlighted.value = id
    await nextTick()
    root.value?.querySelector(`[data-asset="${id}"]`)?.scrollIntoView({ block: 'center' })
  },
  { immediate: true, flush: 'post' },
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
  const filename = file.path.split('/').at(-1)!
  void presentDownload({
    id: `${asset.id}:${file.path}:${file.current.version}`,
    filename,
    size: file.current.size,
    mime: file.mime,
    url: blobUrl({ hash: file.current.hash, filename }),
  }).catch(reportDownloadError)
}
const when = (asset: AssetView) =>
  d(assets.order.value === 'updated' ? asset.updatedAt : asset.createdAt, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
</script>

<template>
  <section ref="root" class="assets" :class="{ compact }" @dragover.prevent @drop="drop">
    <header class="assets-bar">
      <SegmentedControl v-model="assets.order.value" :items="orders" :label="t('assets.order')" />
      <span class="grow" />
      <UButton
        icon="i-lucide-upload"
        color="neutral"
        variant="outline"
        size="sm"
        :label="compact ? undefined : t('assets.upload')"
        :title="t('assets.upload')"
        :disabled="!!progress"
        @click="choose('files')"
      />
      <UButton
        icon="i-lucide-folder-up"
        color="neutral"
        variant="outline"
        size="sm"
        :label="compact ? undefined : t('assets.uploadFolder')"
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
    <ol class="assets-timeline">
      <li
        v-for="asset in list"
        :key="asset.id"
        :data-asset="asset.id"
        class="asset-row"
        :class="{ highlighted: highlighted === asset.id }"
      >
        <div class="asset-line">
          <time class="asset-time">{{ when(asset) }}</time>
          <template v-if="asset.files.length > 1"
            ><span aria-hidden="true">·</span
            ><span class="asset-meta"
              >{{ t('assets.files', asset.files.length) }} ·
              {{ formatBytes(assetSize(asset), n) }}</span
            ></template
          >
          <template v-if="!window"
            ><span aria-hidden="true">·</span><AssetPlace :asset="asset"
          /></template>
          <UDropdownMenu :items="actions(asset)" :content="{ align: 'end' }"
            ><UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              size="xs"
              :aria-label="t('common.more')"
          /></UDropdownMenu>
        </div>
        <AssetFileTree
          :id="asset.id"
          :files="asset.files"
          :description="asset.description"
          :aria-label="assetTitle(asset)"
          @open="(file) => preview(asset, file)"
        />
      </li>
    </ol>
  </section>
</template>

<style scoped>
.assets {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.assets-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--ui-border);
}
.compact .assets-bar {
  padding: 8px 10px;
}
/* The page reads as one column, its bar lined up with it; a terminal's list keeps its width. */
.assets:not(.compact) .assets-bar {
  padding-inline: max(16px, calc((100% - 60rem) / 2 + 16px));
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
  padding: 8px 0;
  list-style: none;
}
.asset-row {
  display: grid;
  gap: 2px;
  padding: 10px 16px;
  border-inline-start: 2px solid transparent;
}
.compact .asset-row {
  padding: 8px 10px;
}
.asset-row.highlighted {
  border-inline-start-color: var(--ui-primary);
  background: var(--ui-bg-elevated);
}
/* The time and what the Asset holds, lined up with the tree's icons; its menu at the end. */
.asset-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-inline-start: 10px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.asset-time,
.asset-meta {
  flex: none;
}
.asset-line > :last-child {
  margin-inline-start: auto;
}
</style>
