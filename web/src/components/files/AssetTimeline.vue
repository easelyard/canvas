<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { provenanceKinds, type AssetAssociation } from '../../../../shared/assets'
import FeatureEmpty from '../feature/FeatureEmpty.vue'
import FeatureFailure from '../feature/FeatureFailure.vue'
import FeaturePage from '../feature/FeaturePage.vue'
import FeaturePager from '../feature/FeaturePager.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import UploadProgress from '../UploadProgress.vue'
import AssetRow from './AssetRow.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import { useFeatureHeader } from '../../composables/feature/feature-header'
import { useAssetFolders } from '../../composables/files/asset-folders'
import { useAssetTimeline } from '../../composables/files/asset-timeline'
import { useAssetUploads } from '../../composables/files/asset-uploads'
import { displayItem } from '../../composables/files/assets'
import { useWorkspaceStore } from '../../stores/workspace'
import { provenanceIcons } from '../../utils/files/provenance'

// Every Asset as one timeline, newest first, a page at a time. A terminal's list shows the same
// rows for one window. Each Asset is one row that folds, as a tree or as icons.
const { since, window, focus, compact } = defineProps<{
  /** Only this terminal's Assets; uploads here belong to it. */
  window?: Required<AssetAssociation>
  /** Each request reveals the row, including another visit to the same Asset. */
  focus?: { assetId: string }
  compact?: boolean
  /** When the surface showing this list appeared, so its skeleton shares that moment's budget. */
  since?: number
  /** Shown on a raised surface (the terminal's drop-down), so its skeleton needs the lighter tone. */
  raised?: boolean
}>()
const { t } = useI18n()
const workspace = useWorkspaceStore()
const folders = useAssetFolders()
const frame = useTemplateRef<InstanceType<typeof FeaturePage>>('frame')
// The skeleton shows once the surface has waited long enough, counting from when it opened: a
// chunk that took part of the wait leaves only the rest, and a quick answer never flashes one.
const skeletonDelay = Math.max(0, 150 - (since ? Date.now() - since : 0))

const timeline = useAssetTimeline({
  window: () => window,
  focus: () => focus,
  scroller: () => frame.value?.scroller,
})
const { order, size, display, result, list, roots, pending, failure, page, filter } = timeline
const uploads = useAssetUploads(() => window)
const { progress, failure: uploadFailure } = uploads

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
const filterItems = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: t('assets.filter.all'),
      type: 'checkbox' as const,
      checked: !filter.value,
      onUpdateChecked: () => timeline.choose(),
    },
    {
      label: t('assets.filter.unread'),
      type: 'checkbox' as const,
      checked: filter.value?.unreadSince !== undefined,
      onUpdateChecked: () => timeline.choose({ unreadSince: workspace.state!.assets.lastReadAt }),
    },
  ],
  provenanceKinds.map((kind) => ({
    label: t(`assets.provenance.${kind}`),
    icon: provenanceIcons[kind],
    type: 'checkbox' as const,
    checked: filter.value?.provenance === kind,
    onUpdateChecked: () => timeline.choose({ provenance: kind }),
  })),
])
const orderOpen = ref(false)
const { open: viewOpen, surface: viewSurface } = useCardSurface({
  trigger: useTemplateRef('viewTrigger'),
  items: () => viewItems.value,
})
const { open: filterOpen, surface: filterSurface } = useCardSurface({
  trigger: useTemplateRef('filterTrigger'),
  items: () => filterItems.value,
})

useFeatureHeader(() =>
  compact
    ? undefined
    : {
        title: t('assets.title'),
        count: t('app.assetCount', workspace.state?.assets.count ?? 0),
        menus: [
          {
            key: 'filter',
            icon: 'i-lucide-list-filter',
            label: t('assets.filter.title'),
            active: !!filter.value,
            items: filterItems.value,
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
          disabled: !!progress.value,
          items: [
            {
              label: t('assets.upload'),
              icon: 'i-lucide-upload',
              onSelect: () => uploads.choose('files'),
            },
            {
              label: t('assets.uploadFolder'),
              icon: 'i-lucide-folder-up',
              onSelect: () => uploads.choose('folder'),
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
    @drop="uploads.drop"
  >
    <template v-if="compact" #tools>
      <UDropdownMenu v-bind="viewSurface" :items="viewItems">
        <UButton
          ref="viewTrigger"
          :active="viewOpen"
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="t('common.more')"
          :title="t('common.more')"
        />
      </UDropdownMenu>
      <UDropdownMenu v-bind="filterSurface" :items="filterItems">
        <UButton
          ref="filterTrigger"
          icon="i-lucide-list-filter"
          color="neutral"
          variant="ghost"
          active-color="primary"
          active-variant="soft"
          :active="filterOpen || !!filter"
          size="sm"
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
          size="sm"
          :aria-label="t('assets.order')"
          :title="t('assets.order')"
        />
      </UDropdownMenu>
      <UButton
        icon="i-lucide-upload"
        color="neutral"
        variant="ghost"
        size="sm"
        :label="t('assets.upload')"
        :aria-label="t('assets.upload')"
        :title="t('assets.upload')"
        :disabled="!!progress"
        @click="uploads.choose('files')"
      />
      <UButton
        icon="i-lucide-folder-up"
        color="neutral"
        variant="ghost"
        size="sm"
        :label="t('assets.uploadFolder')"
        :aria-label="t('assets.uploadFolder')"
        :title="t('assets.uploadFolder')"
        :disabled="!!progress"
        @click="uploads.choose('folder')"
      />
    </template>
    <template #status>
      <UploadProgress
        v-if="progress || uploadFailure"
        :name="progress?.name || ''"
        :status="uploadFailure || t('assets.uploading')"
        :transferred="progress?.transferred"
        :total="progress?.total"
        :active="!!progress"
        :failed="!!uploadFailure"
        @cancel="uploads.cancel"
      />
      <FeatureFailure v-if="failure && result" compact :error="failure" @retry="timeline.refresh" />
    </template>
    <FeatureSkeleton
      v-if="!result && !failure"
      variant="row"
      :rows="compact ? 3 : 5"
      :delay="skeletonDelay"
      :raised="raised"
    />
    <FeatureFailure v-else-if="!result" :error="failure" @retry="timeline.refresh" />
    <!-- Nothing at all, or nothing that matches the filter: the same one control says which. -->
    <FeatureEmpty
      v-else-if="!list.length"
      icon="i-lucide-package"
      :title="filter ? t('assets.emptyFiltered') : t('assets.emptyTitle')"
      :description="filter ? undefined : t('assets.emptyDescription')"
    />
    <ol v-else class="feature-list" @click.capture="timeline.leave" @focusin="timeline.leave">
      <AssetRow
        v-for="asset in list"
        :key="asset.id"
        :asset="asset"
        :time="order === 'updated' ? asset.updatedAt : asset.createdAt"
        :local="!!window"
        :icons="display === 'icons'"
        :highlighted="timeline.highlighted.value === asset.id"
        @add-files="uploads.choose('files', asset)"
      />
    </ol>
    <template #footer>
      <FeaturePager
        v-model:size="size"
        :page="page"
        :total="result?.total ?? 0"
        :compact="compact"
        :busy="pending"
        :size-label="t('assets.pageSize')"
        @update:page="timeline.turn"
      />
    </template>
  </FeaturePage>
</template>
