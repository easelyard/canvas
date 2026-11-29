<script lang="ts">
import { ref } from 'vue'

// Folders closed in this tab, as `assetId:key`: every list of the same Asset follows them.
const closed = ref(new Set<string>())
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTree, { type TreeItem } from '@nuxt/ui/components/Tree.vue'
import type { AssetFileView } from '../../../../shared/assets'
import FileIcon from './FileIcon.vue'
import { formatBytes } from '../../utils/files/bytes'
import { assetTree, treeFolders, type AssetTreeNode } from '../../utils/files/asset-tree'
import { useMobileLayout } from '../../composables/mobile-layout'

// An Asset's files as VSCode's explorer shows a folder: chevron and folder open together, a guide
// runs down each open folder, every file has its icon. A file opens on a click or Enter. A
// description is the root, marked as the Asset it names.
const props = defineProps<{
  /** The Asset, whose lists share which folders are closed. */
  id: string
  files: AssetFileView[]
  /** A description the files hang under, as their root folder. */
  description?: string
  /** The Asset's name shown above the tree: a lone top folder of that name is not repeated. */
  name?: string
}>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const ROOT = '/'
const items = computed<Array<AssetTreeNode & { class?: string }>>(() => {
  let tree = assetTree(props.files)
  if (tree.length === 1 && tree[0]!.children && tree[0]!.key === props.name)
    tree = tree[0]!.children
  const description = props.description?.trim()
  return description
    ? [
        {
          key: ROOT,
          label: description.split('\n')[0]!,
          children: tree,
          class: 'text-sm font-medium',
        },
      ]
    : tree
})
const folders = computed(() => treeFolders(items.value))
const closedKey = (key: string) => `${props.id}:${key}`
const expanded = computed({
  get: () => folders.value.filter((key) => !closed.value.has(closedKey(key))),
  set: (keys: string[]) => {
    const next = new Set(closed.value)
    for (const key of folders.value)
      if (keys.includes(key)) next.delete(closedKey(key))
      else next.add(closedKey(key))
    closed.value = next
  },
})
// Slot items arrive as the stock TreeItem type.
const node = (item: unknown) => item as AssetTreeNode
// No selection mark: a file opens; Enter opens or closes a folder, as a click already does.
function select(event: CustomEvent<{ originalEvent: Event }>, item: TreeItem) {
  event.preventDefault()
  const row = node(item)
  if (row.file) emit('open', row.file)
  else if (event.detail.originalEvent.type !== 'click')
    expanded.value = expanded.value.includes(row.key)
      ? expanded.value.filter((key) => key !== row.key)
      : [...expanded.value, row.key]
}
</script>

<template>
  <UTree
    v-model:expanded="expanded"
    :items="items"
    :get-key="(item) => node(item).key"
    color="neutral"
    :size="touch ? 'lg' : 'sm'"
    :ui="{ link: touch ? 'min-h-[44px]' : undefined }"
    @select="select"
  >
    <template #item-leading="{ item, expanded: open }"
      ><template v-if="folders.length"
        ><UIcon
          v-if="item.children"
          name="i-lucide-chevron-right"
          class="asset-twistie"
          :class="{ open }" /><span v-else class="asset-twistie" /></template
      ><UIcon
        v-if="node(item).key === ROOT"
        name="i-lucide-package"
        class="size-4 shrink-0 text-dimmed" /><FileIcon
        v-else
        :name="item.children ? node(item).key : node(item).label"
        :open="open"
        :size="16"
    /></template>
    <template #item-label="{ item }"
      ><span
        :title="node(item).file?.path ?? (item.children ? description || node(item).key : '')"
        >{{ item.label }}</span
      ></template
    >
    <!-- A folder's slot keeps an empty element: an empty slot would bring back Nuxt UI's chevron. -->
    <template #item-trailing="{ item }"
      ><template v-if="node(item).file"
        ><span v-if="node(item).file!.versions.length > 1">{{
          t('assets.version', { version: node(item).file!.current.version })
        }}</span
        ><span class="tabular-nums">{{
          formatBytes(node(item).file!.current.size, n)
        }}</span></template
      ><span v-else
    /></template>
  </UTree>
</template>

<style scoped>
/* VSCode's twistie: a chevron that turns down as its folder opens; files keep its column. */
.asset-twistie {
  flex: none;
  width: 1rem;
  height: 1rem;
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
:deep([data-slot='linkTrailing']) {
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
}
</style>
