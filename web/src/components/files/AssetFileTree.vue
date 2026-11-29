<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTree, { type TreeItem } from '@nuxt/ui/components/Tree.vue'
import { assetSize, type AssetFileView } from '../../../../shared/assets'
import FileIcon from './FileIcon.vue'
import AssetFileGrid from './AssetFileGrid.vue'
import { formatBytes } from '../../utils/files/bytes'
import {
  ASSET_ROOT,
  cardRows,
  folderTrail,
  iconRoot,
  listRows,
  treeFolders,
  type AssetTreeNode,
} from '../../utils/files/asset-tree'
import { useAssetFolders } from '../../composables/files/asset-folders'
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
  /** The Asset's name in a header above the tree: no root row, and a top folder of that name is not repeated. */
  name?: string
  /** Icons instead of the tree: the Asset's row over the tiles of the folder it stands in. */
  icons?: boolean
}>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const folders = useAssetFolders()
const count = (files: number) => t('assets.files', files)
const root = computed(() => iconRoot(props.files, props.description, count))
const items = computed<Array<AssetTreeNode & { class?: string }>>(() => {
  if (props.name !== undefined) return cardRows(props.files, props.name)
  // In icons the tiles show the files: the row holds one empty child, enough for the tree to fold
  // it, instead of a hidden copy of every file.
  const rows = props.icons
    ? [{ ...root.value, children: [{ key: `${root.value.key}\u0000tiles`, label: '' }] }]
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
const trail = computed(() =>
  props.icons ? folderTrail(root.value.children ?? [], folders.standing(props.id)) : [],
)
const shown = computed(() => trail.value.at(-1)?.children ?? root.value.children ?? [])
function go(key: string) {
  folders.stand(props.id, key)
  if (!open.value) folders.setOpen(props.id, [[root.value.key, true]])
}
const up = () => go(trail.value.at(-2)?.key ?? '')
// The root row of a list carries what the Asset holds; a count or a size is not said twice. In the
// tree one file is its own row with its size; in icons its tile has no size, so the row has it.
function summary(row: AssetTreeNode) {
  if (props.name !== undefined || !row.children || items.value[0]?.key !== row.key) return ''
  if (!props.icons && props.files.length === 1) return ''
  const size = formatBytes(assetSize(props), n)
  return row.key === ASSET_ROOT && !props.description?.trim()
    ? size
    : `${count(props.files.length)} · ${size}`
}
// A folder is named as a file manager names it: no separator after it.
const folderPath = (key: string) => key.replace(/\/$/u, '')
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
  <div class="asset-file-tree" :class="{ touch }">
    <UTree
      v-bind="$attrs"
      v-model:expanded="expanded"
      :items="items"
      :as="{ link: 'div' }"
      :get-key="(item) => node(item).key"
      color="neutral"
      :size="touch ? 'lg' : 'sm'"
      :ui="{
        link: touch ? 'min-h-[44px]' : undefined,
        linkLabel: 'flex min-w-0 items-center',
        linkTrailing: 'text-xs font-normal text-dimmed tabular-nums',
        listWithChildren: icons ? 'hidden' : undefined,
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
          class="size-[16px] shrink-0 text-dimmed" /><FileIcon
          v-else
          :name="node(item).icon ?? (item.children ? node(item).key : node(item).label)"
          :open="isOpen"
          :size="16"
      /></template>
      <template #item-label="{ item }"
        ><template v-if="icons && trail.length && node(item).key === root.key"
          ><button
            type="button"
            tabindex="-1"
            class="asset-crumb truncate"
            :title="description?.trim() || item.label"
            @click.stop="go('')"
          >
            {{ item.label }}</button
          ><template v-for="(folder, index) in trail" :key="folder.key"
            ><UIcon name="i-lucide-chevron-right" class="asset-crumb-separator" /><button
              v-if="index < trail.length - 1"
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
          class="truncate"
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
      :nodes="shown"
      :captions="!root.icon"
      @open="emit('open', $event)"
      @enter="go"
      @up="up"
    />
  </div>
</template>

<style scoped>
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
/* Tiles start where the row's icon does: past its padding, chevron and gap. */
.asset-icons-grid {
  padding: 4px 0 6px calc(0.625rem + 1rem + 0.375rem);
}
.touch .asset-icons-grid {
  padding-inline-start: calc(0.75rem + 1rem + 0.5rem);
}
</style>
