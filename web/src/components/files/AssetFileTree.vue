<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTree, { type TreeItem } from '@nuxt/ui/components/Tree.vue'
import type { AssetFileView } from '../../../../shared/assets'
import FileIcon from './FileIcon.vue'
import AssetFileGrid from './AssetFileGrid.vue'
import { formatBytes } from '../../utils/files/bytes'
import {
  ASSET_ROOT,
  cardRows,
  folderPath,
  iconRoot,
  listRows,
  nodeIcon,
  treeFolders,
  type AssetTreeNode,
} from '../../utils/files/asset-tree'
import { useAssetFolders, useFolderView } from '../../composables/files/asset-folders'
import { assetHolding } from '../../composables/files/assets'
import { useMobileLayout } from '../../composables/mobile-layout'

// An Asset's files as VSCode's explorer shows a folder: chevron and folder open together, a guide
// runs down each open folder, every file has its icon. A file opens on a click or Enter. In a list
// the Asset is one row that folds, its count and size on the right; on a card the header is that row.
// The icon view keeps that very row, the folder it stands in after the name, and shows tiles below.
defineOptions({ inheritAttrs: false })
const props = defineProps<{
  /** The Asset, whose lists share which folders are closed. */
  id: string
  files: AssetFileView[]
  /** A description the files hang under, as their root. */
  description?: string
  /** Under a card's header, which names the Asset: no root row of its own. */
  card?: boolean
  /** Icons instead of the tree: the Asset's row over the tiles of the folder it stands in. */
  icons?: boolean
}>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const folders = useAssetFolders()
const count = (files: number) => t('assets.files', files)
const asset = computed(() => ({ description: props.description ?? '', files: props.files }))
const root = computed(() => iconRoot(props.files, props.description, count))
const items = computed<Array<AssetTreeNode & { class?: string }>>(() => {
  if (props.card) return cardRows(asset.value)
  // In icons the tiles show the files: the row folds an empty list rather than a hidden copy.
  const rows = props.icons
    ? [{ ...root.value, children: [] }]
    : listRows(props.files, props.description, count)
  return rows.map((row) =>
    row.key === ASSET_ROOT ? { ...row, class: 'text-sm font-medium' } : row,
  )
})
const keys = computed(() => treeFolders(items.value))
const expanded = computed({
  get: () => keys.value.filter((key) => folders.isOpen(props.id, key)),
  set: (open: string[]) =>
    folders.setOpen(
      props.id,
      keys.value.map((key) => [key, open.includes(key)]),
    ),
})
const open = computed(() => folders.isOpen(props.id, root.value.key))
const view = useFolderView(
  () => root.value.children ?? [],
  computed({
    get: () => folders.standing(props.id),
    set: (key) => folders.stand(props.id, key),
  }),
)
// A folder named in the row goes there, opening the row if it was folded.
function go(key: string) {
  view.go(key)
  if (!open.value) folders.setOpen(props.id, [[root.value.key, true]])
}
// The root row of a list carries what the Asset holds. In the tree one file is its own row with
// its size; in icons its tile has no size, so the row has it.
function summary(row: AssetTreeNode) {
  if (props.card || !row.children || items.value[0]?.key !== row.key) return ''
  return !props.icons && props.files.length === 1 ? '' : assetHolding(asset.value)
}
// Slot items arrive as the stock TreeItem type.
const node = (item: unknown) => item as AssetTreeNode
// No selection mark: a file opens; Enter opens or closes a folder, as a click already does.
function select(event: CustomEvent<{ originalEvent: Event }>, item: TreeItem) {
  event.preventDefault()
  const row = node(item)
  if (row.file) emit('open', row.file)
  else if (event.detail.originalEvent.type !== 'click')
    folders.setOpen(props.id, [[row.key, !folders.isOpen(props.id, row.key)]])
}
</script>

<template>
  <div class="asset-file-tree" :class="{ touch, flat: !keys.length }">
    <UTree
      v-bind="$attrs"
      v-model:expanded="expanded"
      :items="items"
      :as="{ link: 'div' }"
      :get-key="(item) => node(item).key"
      color="neutral"
      :size="touch ? 'lg' : 'sm'"
      :ui="{
        link: [
          'asset-row-link items-start px-(--asset-row-pad) gap-(--asset-row-gap)',
          touch && 'min-h-[44px]',
        ],
        linkLabel: 'asset-row-label flex min-w-0 flex-1 items-center whitespace-normal',
        linkTrailing: 'asset-row-detail text-xs font-normal text-dimmed tabular-nums',
      }"
      @select="select"
    >
      <template #item-leading="{ item, expanded: isOpen }"
        ><template v-if="keys.length"
          ><UIcon
            v-if="item.children"
            name="i-lucide-chevron-right"
            class="asset-twistie"
            :class="{ open: isOpen }" /><span v-else class="asset-twistie" /></template
        ><!-- Every leading icon is FileIcon's 16px, the Asset's own too, so labels line up. --><UIcon
          v-if="node(item).key === ASSET_ROOT && !node(item).icon"
          name="i-lucide-package"
          class="asset-row-icon size-[16px] shrink-0 text-dimmed" /><FileIcon
          v-else
          class="asset-row-icon"
          :name="nodeIcon(node(item))"
          :open="isOpen"
          :size="16"
      /></template>
      <template #item-label="{ item }"
        ><template v-if="icons && view.trail.value.length && node(item).key === root.key"
          ><button
            type="button"
            tabindex="-1"
            class="asset-crumb truncate"
            :title="description?.trim() || item.label"
            @click.stop="go('')"
          >
            {{ item.label }}</button
          ><template v-for="(folder, index) in view.trail.value" :key="folder.key"
            ><UIcon name="i-lucide-chevron-right" class="asset-crumb-separator" /><button
              v-if="index < view.trail.value.length - 1"
              type="button"
              tabindex="-1"
              class="asset-crumb truncate"
              :title="folderPath(folder.key)"
              @click.stop="go(folder.key)"
            >
              {{ folder.label }}</button
            ><span v-else class="asset-crumb-current truncate" :title="folderPath(folder.key)">{{
              folder.label
            }}</span></template
          ></template
        ><span
          v-else
          class="asset-row-name"
          :title="
            node(item).file?.path ??
            (node(item).key === ASSET_ROOT
              ? description?.trim() || item.label
              : folderPath(node(item).key))
          "
          >{{ item.label }}</span
        ></template
      >
      <!-- A folder's slot keeps an element: an empty slot would bring back Nuxt UI's chevron. -->
      <template #item-trailing="{ item }"
        ><template v-if="node(item).file"
          ><span v-if="node(item).file!.versions.length > 1">{{
            t('assets.version', { version: node(item).file!.current.version })
          }}</span
          ><span>{{ formatBytes(node(item).file!.current.size, n) }}</span></template
        ><span v-else>{{ summary(node(item)) }}</span></template
      >
    </UTree>
    <AssetFileGrid
      v-if="icons && open"
      class="asset-icons-grid"
      :nodes="view.shown.value"
      :captions="!root.icon"
      @open="emit('open', $event)"
      @enter="go"
      @up="view.up"
    />
  </div>
</template>

<style scoped>
/* The row geometry is shared (style.css): rows pad their content by --asset-row-pad, so the tiles
   below and a list's own lines start where a row's content does. The tree measures its own width:
   a list is as wide as the page, the terminal's drop-down or a card. */
.asset-file-tree {
  /* What stands before a name: the twistie, when the tree has folders, and the icon. */
  --asset-row-lead: calc(var(--asset-twistie) + 16px + 2 * var(--asset-row-gap));
  container: asset-tree / inline-size;
  min-width: 0;
}
.asset-file-tree.flat {
  --asset-row-lead: calc(16px + var(--asset-row-gap));
}
/* A name is shown whole: a long one wraps under itself, never past the row or out of sight. Its
   count and size keep one line at the end of the row. */
.asset-file-tree :deep(.asset-row-link) {
  min-width: 0;
  flex-wrap: wrap;
  /* A row taller than its lines (a touch target) keeps them in its middle. */
  align-content: center;
}
.asset-file-tree :deep(.asset-row-label) {
  flex: 1 1 0;
}
.asset-row-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.asset-file-tree :deep(.asset-row-detail) {
  flex: none;
  margin-inline-start: auto;
  padding-inline-start: 0.75rem;
  white-space: nowrap;
}
/* The twistie and the icon stand by a wrapped name's first line. */
.asset-file-tree :deep(.asset-row-icon) {
  margin-block: calc((1lh - 16px) / 2);
}
/* Narrow, the details move under the name, where the name starts, so the name has the width. */
@container asset-tree (width < 30rem) {
  .asset-file-tree :deep(.asset-row-link) {
    row-gap: 0;
  }
  .asset-file-tree :deep(.asset-row-label) {
    flex-basis: calc(100% - var(--asset-row-lead));
  }
  .asset-file-tree :deep(.asset-row-detail) {
    flex-basis: calc(100% - var(--asset-row-lead));
    margin-inline-start: var(--asset-row-lead);
    padding-inline-start: 0;
  }
  .asset-file-tree :deep(.asset-row-detail:not(:has(:not(:empty)))) {
    display: none;
  }
}
/* VSCode's twistie: a chevron that turns down as its folder opens; files keep its column. */
.asset-twistie {
  flex: none;
  width: var(--asset-twistie);
  height: var(--asset-twistie);
  margin-block: calc((1lh - var(--asset-twistie)) / 2);
  color: var(--ui-text-dimmed);
  transition: transform var(--duration) ease-out;
}
.asset-twistie.open {
  transform: rotate(90deg);
}
@media (prefers-reduced-motion: reduce) {
  .asset-twistie {
    transition: none;
  }
}
/* The breadcrumb in an icon view's row: earlier folders go back there, the last is where it stands. */
.asset-crumb,
.asset-crumb-current {
  min-width: 0;
}
.asset-crumb {
  color: var(--ui-text-muted);
}
.asset-crumb:hover {
  color: var(--ui-text-highlighted);
  text-decoration: underline;
}
.asset-crumb-separator {
  flex: none;
  width: 0.875rem;
  height: 0.875rem;
  margin-inline: 2px;
  color: var(--ui-text-dimmed);
}
.asset-icons-grid {
  padding: 4px 0 6px calc(var(--asset-row-pad) + var(--asset-twistie) + var(--asset-row-gap));
}
</style>
