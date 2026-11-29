<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTree, { type TreeItem } from '@nuxt/ui/components/Tree.vue'
import { assetSize, type AssetFileView } from '../../../../shared/assets'
import FileIcon from './FileIcon.vue'
import { formatBytes } from '../../utils/files/bytes'
import {
  ASSET_ROOT,
  cardRows,
  listRows,
  treeFolders,
  type AssetTreeNode,
} from '../../utils/files/asset-tree'
import { useAssetFolders } from '../../composables/files/asset-folders'
import { useMobileLayout } from '../../composables/mobile-layout'

// An Asset's files as VSCode's explorer shows a folder: chevron and folder open together, a guide
// runs down each open folder, every file has its icon. A file opens on a click or Enter. In a list
// the Asset is one row that folds, its count and size on the right; on a card the header is that row.
const props = defineProps<{
  /** The Asset, whose lists share which folders are closed. */
  id: string
  files: AssetFileView[]
  /** A description the files hang under, as their root. */
  description?: string
  /** The Asset's name in a header above the tree: no root row, and a top folder of that name is not repeated. */
  name?: string
}>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const folders = useAssetFolders()
const items = computed<Array<AssetTreeNode & { class?: string }>>(() =>
  props.name !== undefined
    ? cardRows(props.files, props.name)
    : listRows(props.files, props.description, (count) => t('assets.files', count)).map((row) =>
        row.key === ASSET_ROOT ? { ...row, class: 'text-sm font-medium' } : row,
      ),
)
const keys = computed(() => treeFolders(items.value))
const expanded = computed({
  get: () => keys.value.filter((key) => folders.isOpen(props.id, key)),
  set: (open: string[]) =>
    folders.setOpen(
      props.id,
      keys.value.map((key) => [key, open.includes(key)]),
    ),
})
// The root row of a list carries what several files hold; a count or a size is not said twice.
const summary = (row: AssetTreeNode) =>
  props.name === undefined && row.children && items.value[0] === row && props.files.length > 1
    ? row.key === ASSET_ROOT && !props.description?.trim()
      ? formatBytes(assetSize(props), n)
      : `${t('assets.files', props.files.length)} · ${formatBytes(assetSize(props), n)}`
    : ''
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
  <UTree
    v-model:expanded="expanded"
    :items="items"
    :get-key="(item) => node(item).key"
    color="neutral"
    :size="touch ? 'lg' : 'sm'"
    :ui="{
      link: touch ? 'min-h-[44px]' : undefined,
      linkTrailing: 'text-xs font-normal text-dimmed tabular-nums',
    }"
    @select="select"
  >
    <template #item-leading="{ item, expanded: open }"
      ><template v-if="keys.length"
        ><UIcon
          v-if="item.children"
          name="i-lucide-chevron-right"
          class="asset-twistie"
          :class="{ open }" /><span v-else class="asset-twistie" /></template
      ><UIcon
        v-if="node(item).key === ASSET_ROOT"
        name="i-lucide-package"
        class="size-4 shrink-0 text-dimmed" /><FileIcon
        v-else
        :name="item.children ? node(item).key : node(item).label"
        :open="open"
        :size="16"
    /></template>
    <template #item-label="{ item }"
      ><span
        :title="
          node(item).file?.path ??
          (node(item).key === ASSET_ROOT ? description?.trim() || item.label : node(item).key)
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
        ><span class="tabular-nums">{{
          formatBytes(node(item).file!.current.size, n)
        }}</span></template
      ><span v-else class="tabular-nums">{{ summary(node(item)) }}</span></template
    >
  </UTree>
</template>
