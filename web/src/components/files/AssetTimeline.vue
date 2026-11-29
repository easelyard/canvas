<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFileDialog } from '@vueuse/core'
import type { AssetAssociation, AssetView } from '../../../../shared/assets'
import { assetSize, assetTitle } from '../../../../shared/assets'
import { blobUrl } from '../../../../shared/blob-url'
import SegmentedControl from '../SegmentedControl.vue'
import UploadProgress from '../UploadProgress.vue'
import FileIcon from './FileIcon.vue'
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
// A single file already named by the title, at its only version, needs no list: the title opens it.
const listed = (asset: AssetView) =>
  asset.files.length !== 1 ||
  !!asset.description.trim() ||
  asset.files[0]!.path.includes('/') ||
  asset.files[0]!.versions.length > 1
function preview(asset: AssetView, index: number) {
  const file = asset.files[index]!,
    filename = file.path.split('/').at(-1)!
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
        <time class="asset-time">{{ when(asset) }}</time>
        <div class="asset-main">
          <div class="asset-head">
            <FileIcon
              :name="asset.files.length === 1 ? asset.files[0]!.path : 'folder/'"
              :size="14"
            />
            <button
              v-if="!listed(asset)"
              type="button"
              class="asset-title"
              :title="asset.description || assetTitle(asset)"
              @click="preview(asset, 0)"
            >
              {{ assetTitle(asset) }}</button
            ><strong v-else class="asset-title" :title="asset.description || assetTitle(asset)">{{
              assetTitle(asset)
            }}</strong>
            <span class="asset-meta"
              >{{ t('assets.files', asset.files.length) }} ·
              {{ formatBytes(assetSize(asset), n) }}</span
            >
            <UDropdownMenu :items="actions(asset)" :content="{ align: 'end' }"
              ><UButton
                icon="i-lucide-ellipsis"
                color="neutral"
                variant="ghost"
                size="xs"
                :aria-label="t('common.more')"
            /></UDropdownMenu>
          </div>
          <ul v-if="listed(asset)" class="asset-files">
            <li v-for="(file, index) in asset.files.slice(0, compact ? 3 : 8)" :key="file.path">
              <button type="button" @click="preview(asset, index)">
                <span>{{ file.path }}</span
                ><span v-if="file.versions.length > 1" class="asset-version">{{
                  t('assets.version', { version: file.current.version })
                }}</span>
              </button>
            </li>
            <li v-if="asset.files.length > (compact ? 3 : 8)" class="asset-more">…</li>
          </ul>
          <AssetPlace v-if="!window" :asset="asset" />
        </div>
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
  grid-template-columns: 9.5rem 1fr;
  gap: 12px;
  padding: 10px 16px;
  border-inline-start: 2px solid transparent;
}
.compact .asset-row {
  grid-template-columns: 1fr;
  gap: 2px;
  padding: 8px 10px;
}
.asset-row.highlighted {
  border-inline-start-color: var(--ui-primary);
  background: var(--ui-bg-elevated);
}
.asset-time {
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  padding-top: 3px;
}
.asset-main {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.asset-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.asset-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  font-weight: 500;
  text-align: start;
}
button.asset-title:hover {
  text-decoration: underline;
}
.asset-meta {
  flex: none;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
.asset-head > :last-child {
  margin-inline-start: auto;
}
.asset-files {
  margin: 0;
  padding: 0 0 0 21px;
  list-style: none;
  font-size: var(--text-xs);
}
.asset-files button {
  display: flex;
  gap: 6px;
  max-width: 100%;
  color: var(--ui-text-toned);
  text-align: start;
}
.asset-files button > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-files button:hover {
  color: var(--ui-text);
  text-decoration: underline;
}
.asset-version,
.asset-more {
  color: var(--ui-text-muted);
}
</style>
