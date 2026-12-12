<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFileDialog } from '@vueuse/core'
import type {
  AssetAssociation,
  AssetFileView,
  AssetView,
  ProvenanceKind,
} from '../../../../shared/assets'
import { assetCardSize, provenanceKinds } from '../../../../shared/assets'
import FeatureEmpty from '../FeatureEmpty.vue'
import FeatureFailure from '../FeatureFailure.vue'
import FeaturePage from '../FeaturePage.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import FeaturePager from '../FeaturePager.vue'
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
  useAssetRead,
  useAssets,
} from '../../composables/files/assets'
import { useAssetFolders } from '../../composables/files/asset-folders'
import {
  assetFilePreview,
  presentDownload,
  presentSite,
  reportDownloadError,
} from '../../composables/files/downloads'
import { sitePreviewAvailable } from '../../composables/files/site-preview'
import { notify } from '../../composables/notify'
import {
  confirmAssetReplace,
  editAssetDetails,
  editAssetOwner,
} from '../../composables/workspace/dialogs'
import { copyAssetPull } from '../../utils/files/asset-transfer'
import { readAssetSources } from '../../utils/files/asset-sources'
import { uploadAsset } from '../../utils/files/asset-upload'
import { provenanceIcons } from '../../utils/files/provenance'
import { apiContext } from '../../api/api'
import { useMobileLayout } from '../../composables/mobile-layout'
import { useTimeFormat } from '../../composables/time-format'
import { useFeatureHeader } from '../../composables/workspace/feature-header'
import { useWorkspaceStore } from '../../stores/workspace'
import { placeBelow } from '../../utils/workspace/canvas-membership'

// Every Asset as one timeline, newest first, a page at a time. A terminal's list shows the same
// rows for one window. Each Asset is one row that folds, as a tree or as icons.
const props = defineProps<{
  /** Only this terminal's Assets; uploads here belong to it. */
  window?: { runtimeId: string; windowId: string }
  /** Scrolled into view and outlined once shown. */
  focus?: string
  /** Moves on each explicit arrival so repeating the same Asset still scrolls and expands it. */
  focusSeq?: number
  compact?: boolean
  /** When the surface showing this list appeared, so its skeleton shares that moment's budget. */
  since?: number
  /** Shown on a raised surface (the terminal's drop-down), so its skeleton needs the lighter tone. */
  raised?: boolean
}>()
const { t } = useI18n()
const format = useTimeFormat()
const touch = useMobileLayout()
const buttonSize = computed(() => (touch.value ? 'lg' : 'sm'))
const assets = useAssets()
// A click anywhere on a row reads its Asset, and so does opening or closing it from the keyboard.
const read = useAssetRead()
const workspace = useWorkspaceStore()
const order = useAssetOrder()
const display = useAssetDisplay()
const size = useAssetPageSize()
const folders = useAssetFolders()
const frame = ref<InstanceType<typeof FeaturePage>>()
// The skeleton shows once the surface has waited long enough, counting from when it opened: a
// chunk that took part of the wait leaves only the rest, and a quick answer never flashes one.
const skeletonDelay = Math.max(0, 150 - (props.since ? Date.now() - props.since : 0))

const page = ref(1)
// Which kind of write's Assets the list shows; every kind unless one is picked. A filter is the
// question of one look at the list, so it is not kept for the next.
const provenance = ref<ProvenanceKind>()
// Only the Assets a person has not opened since their last change.
const unreadOnly = ref(false)
// A focus asks once for the page that holds it, then the timeline pages freely. An Asset asked
// for is shown whatever the filter, which it clears.
const seeking = ref(props.focus)
const highlighted = ref(props.focus)
/** How long an arrival says "here": long enough to find, short enough to stop being a mark. */
const ARRIVAL_MS = 2000
// The arrival mark says "here", then leaves: a list is not a set of bookmarks.
let arrival: ReturnType<typeof setTimeout> | undefined
let revealSeq = 0
function markArrival(id?: string) {
  highlighted.value = id
  clearTimeout(arrival)
  if (id) arrival = setTimeout(() => (highlighted.value = undefined), ARRIVAL_MS)
}
onBeforeUnmount(() => {
  revealSeq++
  clearTimeout(arrival)
})
/** Brings an arrived Asset into view first, then opens its fold and marks it read. */
async function revealFocused(id: string, items: readonly AssetView[]) {
  const current = ++revealSeq
  await nextTick()
  if (current !== revealSeq) return
  markArrival(id)
  frame.value?.scroller
    ?.querySelector(`[data-asset="${CSS.escape(id)}"]`)
    ?.scrollIntoView({ block: 'center' })
  const root = roots.value.find((row) => row.asset === id)
  if (root) folders.setOpen(id, [[root.root, true]])
  // Arriving at an Asset from elsewhere — a push notice's Open, a reveal — opens it: it is read,
  // as a click on its row reads it. Only the arrival reads it; later changes wait for a person.
  const focused = items.find((asset) => asset.id === id)
  if (focused) read(focused)
}
if (props.focus) markArrival(props.focus)
watch([order, size, provenance, unreadOnly], () => (page.value = 1))
const {
  result,
  pending: pagePending,
  failure: pageFailure,
  refresh: refreshPage,
} = useAssetPage(() => ({
  order: order.value,
  size: size.value,
  page: page.value,
  ...(seeking.value ? { focus: seeking.value } : {}),
  ...(props.window ? { window: props.window } : {}),
  ...(provenance.value ? { provenance: provenance.value } : {}),
  ...(unreadOnly.value ? { unread: true } : {}),
}))
const list = computed(() => result.value?.items ?? [])
const places = computed(() => new Map(list.value.map((asset) => [asset.id, assets.place(asset)])))
const total = computed(() => result.value?.total ?? 0)
watch([() => props.focus, () => props.focusSeq], ([id]) => {
  if (!id) {
    seeking.value = undefined
    markArrival(undefined)
    return
  }
  const filtered = !!provenance.value || unreadOnly.value
  provenance.value = undefined
  unreadOnly.value = false
  if (!filtered && !pagePending.value && result.value?.items.some((asset) => asset.id === id)) {
    seeking.value = undefined
    void revealFocused(id, result.value.items)
  } else {
    const retry = seeking.value === id && !!pageFailure.value
    seeking.value = id
    if (retry) refreshPage()
  }
})
watch(
  result,
  (value) => {
    if (!value) return
    page.value = value.page
    const id = seeking.value
    if (!id) return
    seeking.value = undefined
    void revealFocused(id, value.items)
  },
  { flush: 'post' },
)
watch(page, () => frame.value?.scroller?.scrollTo({ top: 0 }))

// The rows that fold, as the view in use draws them; the trees are the ones the rows are drawn from.
const roots = computed(() =>
  list.value.flatMap((asset) => {
    const row =
      display.value === 'icons'
        ? iconRoot(asset.files, asset.name)
        : listRows(asset.files, asset.name)[0]!
    return row.children ? [{ asset: asset.id, root: row.key }] : []
  }),
)
// An Asset's row arrives folded, so a person opens one to see its files, which also reads it; a
// list of one arrives open, as the same rule: one row is worth seeing at once.
watch(
  roots,
  (rows) => rows.forEach(({ asset, root }) => folders.arrive(asset, root, rows.length === 1)),
  { immediate: true },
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
      label: t('assets.filter.all'),
      type: 'checkbox' as const,
      checked: !provenance.value && !unreadOnly.value,
      onUpdateChecked: () => {
        provenance.value = undefined
        unreadOnly.value = false
      },
    },
    {
      label: t('assets.filter.unread'),
      type: 'checkbox' as const,
      checked: unreadOnly.value,
      onUpdateChecked: () => {
        provenance.value = undefined
        unreadOnly.value = true
      },
    },
  ],
  provenanceKinds.map((kind) => ({
    label: t(`assets.provenance.${kind}`),
    icon: provenanceIcons[kind],
    type: 'checkbox' as const,
    checked: provenance.value === kind,
    onUpdateChecked: () => {
      provenance.value = kind
      unreadOnly.value = false
    },
  })),
])
const viewTrigger = ref<{ $el: HTMLElement }>()
/** The order menu, and the one row's menu, open where they are: a list has no single one. */
const orderOpen = ref(false)
const rowOpenId = ref<string>()
const { open: viewOpen, surface: viewSurface } = useCardSurface({
  trigger: computed(() => viewTrigger.value?.$el),
  items: () => viewItems.value,
})
const provenanceTrigger = ref<{ $el: HTMLElement }>()
const { open: provenanceOpen, surface: provenanceSurface } = useCardSurface({
  trigger: computed(() => provenanceTrigger.value?.$el),
  items: () => provenanceItems.value,
})

const progress = ref<{ name: string; transferred: number; total: number }>()
const uploading = computed(() => !!progress.value)
const failure = ref('')
let current: AbortController | undefined
async function upload(files: File[] | DataTransfer, to?: AssetView) {
  if (current) return
  const request = (current = new AbortController())
  failure.value = ''
  try {
    const connections = await readAssetSources(files)
    const association: AssetAssociation | undefined = props.window
    progress.value = { name: '', transferred: 0, total: 1 }
    await uploadAsset(
      connections,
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
      ...(sitePreviewAvailable
        ? [
            {
              label: t('assets.previewSite'),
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
                  // It lands where any card joining a canvas does: below what it holds.
                  void addAssetCard(
                    canvas.id,
                    asset,
                    placeBelow(canvas, [assetCardSize])[0]!,
                  ).catch(notify.error),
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
        label: t('assets.editDetails'),
        icon: 'i-lucide-pencil',
        onSelect: () => void editAssetDetails(asset),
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
  read(asset)
  void presentDownload(assetFilePreview(asset, file)).catch(reportDownloadError)
}
const when = (asset: AssetView) =>
  format.when(order.value === 'updated' ? asset.updatedAt : asset.createdAt)
useFeatureHeader(() =>
  props.compact
    ? undefined
    : {
        menus: [
          {
            key: 'filter',
            icon: 'i-lucide-list-filter',
            label: t('assets.filter.title'),
            active: !!provenance.value || unreadOnly.value,
            items: provenanceItems.value,
          },
          {
            key: 'order',
            icon: 'i-lucide-arrow-down-wide-narrow',
            label: t('assets.order'),
            items: orderItems.value,
          },
        ],
        more: viewItems.value,
        primary: {
          kind: 'menu',
          icon: 'i-lucide-upload',
          label: t('common.upload'),
          disabled: uploading.value,
          items: [
            {
              label: t('assets.upload'),
              icon: 'i-lucide-upload',
              onSelect: () => choose('files'),
            },
            {
              label: t('assets.uploadFolder'),
              icon: 'i-lucide-folder-up',
              onSelect: () => choose('folder'),
            },
          ],
        },
      },
)
</script>

<template>
  <FeaturePage
    ref="frame"
    :title="compact ? (window ? t('assets.viewAssociated') : t('assets.viewAll')) : undefined"
    :compact="compact"
    @dragover.prevent
    @drop="drop"
  >
    <template v-if="compact" #tools>
      <UDropdownMenu v-bind="viewSurface" :items="viewItems">
        <UButton
          ref="viewTrigger"
          :active="viewOpen"
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          :size="buttonSize"
          :aria-label="t('common.more')"
          :title="t('common.more')"
        />
      </UDropdownMenu>
      <UDropdownMenu v-bind="provenanceSurface" :items="provenanceItems">
        <UButton
          ref="provenanceTrigger"
          icon="i-lucide-list-filter"
          color="neutral"
          variant="ghost"
          active-color="primary"
          active-variant="soft"
          :active="provenanceOpen || !!provenance || unreadOnly"
          :size="buttonSize"
          :aria-label="t('assets.filter.title')"
          :title="t('assets.filter.title')"
        />
      </UDropdownMenu>
      <UDropdownMenu v-model:open="orderOpen" :items="orderItems" :content="{ align: 'end' }">
        <UButton
          :active="orderOpen"
          icon="i-lucide-arrow-down-wide-narrow"
          color="neutral"
          variant="ghost"
          :size="buttonSize"
          :aria-label="t('assets.order')"
          :title="t('assets.order')"
        />
      </UDropdownMenu>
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
    </template>
    <template #status>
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
      <FeatureFailure
        v-if="pageFailure && result"
        compact
        :error="pageFailure"
        @retry="refreshPage"
      />
    </template>
    <FeatureSkeleton
      v-if="!result && !pageFailure"
      variant="row"
      :rows="compact ? 3 : 5"
      :delay="skeletonDelay"
      :raised="raised"
    />
    <FeatureFailure v-else-if="!result && pageFailure" :error="pageFailure" @retry="refreshPage" />
    <!-- Nothing at all, or nothing that matches the filter: the same one control says which. -->
    <FeatureEmpty
      v-if="result && !list.length"
      icon="i-lucide-package"
      :title="provenance || unreadOnly ? t('assets.emptyFiltered') : t('assets.emptyTitle')"
      :description="provenance || unreadOnly ? undefined : t('assets.emptyDescription')"
    />
    <ol v-if="result && list.length" class="feature-list">
      <li
        v-for="asset in list"
        :key="asset.id"
        :data-asset="asset.id"
        class="feature-row"
        :class="{ highlighted: highlighted === asset.id, unread: asset.unread }"
        @click.capture="read(asset)"
      >
        <div class="feature-row-line">
          <time class="feature-row-time">{{ when(asset) }}</time>
          <template v-if="!window && places.get(asset.id)">
            <span aria-hidden="true">·</span>
            <AssetPlace :place="places.get(asset.id)!" />
          </template>
          <span aria-hidden="true">·</span>
          <AssetProvenance :provenance="asset.provenance" :place="places.get(asset.id)" />
          <UDropdownMenu
            :open="rowOpenId === asset.id"
            :items="actions(asset)"
            :content="{ align: 'end' }"
            @update:open="(open: boolean) => (rowOpenId = open ? asset.id : undefined)"
          >
            <UButton
              class="feature-row-menu"
              :active="rowOpenId === asset.id"
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              :size="touch ? 'md' : 'xs'"
              :aria-label="t('common.more')"
              :title="t('common.more')"
            />
          </UDropdownMenu>
        </div>
        <AssetFileTree
          :id="asset.id"
          :files="asset.files"
          :name="asset.name"
          :description="asset.description"
          :unread="asset.unread"
          :icons="display === 'icons'"
          :aria-label="assetLabel(asset)"
          @open="(file) => preview(asset, file)"
        />
      </li>
    </ol>
    <template #footer>
      <FeaturePager
        v-model:page="page"
        v-model:size="size"
        :total="total"
        :compact="compact"
        :busy="pagePending"
        :size-label="t('assets.pageSize')"
      />
    </template>
  </FeaturePage>
</template>

<style scoped>
/* An Asset a person has not opened since its last change: a short bar beside its time, in every
   list of Assets. It is as tall as that line however much the row shows, so two unread rows read
   as two, and it stands a step in from the list's edge, apart from the card's own border. A row
   being revealed is marked by FeaturePage's outline, never by this bar. */
.feature-row :deep(.feature-row-line) {
  position: relative;
}
.feature-row :deep(.feature-row-line)::before {
  content: '';
  position: absolute;
  inset-block: 3px;
  inset-inline-start: calc(4px - (var(--feature-page-gutter) - var(--asset-row-pad)));
  width: 2px;
  border-radius: 999px;
  background: var(--ui-primary);
  opacity: 0;
  transition: opacity var(--duration) ease;
}
.feature-row.unread :deep(.feature-row-line)::before {
  opacity: 1;
}
@media (prefers-reduced-motion: reduce) {
  .feature-row :deep(.feature-row-line)::before {
    transition: none;
  }
}
</style>
