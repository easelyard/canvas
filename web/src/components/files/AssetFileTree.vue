<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTree from '@nuxt/ui/components/Tree.vue'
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
import { assetHolding, useAssetRead } from '../../composables/files/assets'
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
  /** The Asset's name, which its files hang under as their root. */
  name?: string
  /** Said under that row in a list, as its own words about the Asset. */
  description?: string
  /** Whether the Asset is unread: acting on this tree opens it, and the server marks it read. */
  unread?: boolean
  /** Under a card's header, which names the Asset: no root row of its own. */
  card?: boolean
  /** Icons instead of the tree: the Asset's row over the tiles of the folder it stands in. */
  icons?: boolean
}>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const folders = useAssetFolders()
// The Asset is read when a person acts on this tree: a click, or a fold toggled from the keyboard.
const read = useAssetRead()
const asset = computed(() => ({ name: props.name ?? '', files: props.files }))
const root = computed(() => iconRoot(props.files, props.name ?? ''))
/** The Asset's own row: the first of a list, or the one row a single file or folder takes. */
const rootKey = computed(() => items.value[0]?.key)
const described = computed(() => (!props.card && props.description?.trim()) || '')
const items = computed<Array<AssetTreeNode & { class?: string }>>(() => {
  if (props.card) return cardRows(asset.value)
  // In icons the tiles show the files: the row folds an empty list rather than a hidden copy.
  const rows = props.icons
    ? [{ ...root.value, children: [] }]
    : listRows(props.files, props.name ?? '')
  return rows.map((row) =>
    row.key === ASSET_ROOT ? { ...row, class: 'text-sm font-medium' } : row,
  )
})
const keys = computed(() => treeFolders(items.value))
const expanded = computed({
  get: () => keys.value.filter((key) => folders.isOpen(props.id, key)),
  set: (open: string[]) => {
    folders.setOpen(
      props.id,
      keys.value.map((key) => [key, open.includes(key)]),
    )
    read({ id: props.id, unread: !!props.unread })
  },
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
// A file's version (when it has more than one) and size; a folder row has none.
function details(row: AssetTreeNode) {
  const file = row.file
  if (!file) return summary(row)
  const size = formatBytes(file.current.size, n)
  return file.versions.length > 1
    ? `${t('assets.version', { version: file.current.version })} · ${size}`
    : size
}
// The root row of a list carries what the Asset holds. In the tree one file is its own row with
// its size; in icons its tile has no size, so the row has it.
function summary(row: AssetTreeNode) {
  if (props.card || !row.children || items.value[0]?.key !== row.key) return ''
  return !props.icons && props.files.length === 1 ? '' : assetHolding(asset.value)
}
// No selection mark: a file opens; Enter opens or closes a folder, as a click already does.
function select(event: CustomEvent<{ originalEvent: Event }>, row: AssetTreeNode) {
  event.preventDefault()
  read({ id: props.id, unread: !!props.unread })
  if (row.file) emit('open', row.file)
  else if (event.detail.originalEvent.type !== 'click')
    folders.setOpen(props.id, [[row.key, !folders.isOpen(props.id, row.key)]])
}
</script>

<template>
  <div class="asset-file-tree" @click.capture="read({ id, unread: !!unread })">
    <UTree
      v-bind="$attrs"
      v-model:expanded="expanded"
      :items="items"
      :as="{ link: 'div' }"
      :get-key="(item) => item.key"
      color="neutral"
      :size="touch ? 'md' : 'sm'"
      :ui="{
        link: 'asset-row-link min-w-0 items-start',
        linkLabel:
          'asset-row-label relative block min-w-0 flex-1 overflow-visible whitespace-normal',
        // The details live in the label (below); Nuxt UI's own chevron stays out of sight.
        linkTrailing: 'hidden',
        // Children arrive with a short fade, as an explorer's do; closing is immediate.
        listWithChildren: 'asset-tree-group border-scene',
      }"
      @select="select"
    >
      <template #item-leading="{ item, expanded: isOpen, ui }">
        <span v-if="keys.length" class="asset-twistie flex h-[1lh] flex-none items-center">
          <UIcon
            v-if="item.children"
            name="i-lucide-chevron-right"
            :class="[ui.linkLeadingIcon(), { 'rotate-90': isOpen }]"
            class="text-dimmed motion-safe:transition-transform"
          />
          <span v-else :class="ui.linkLeadingIcon()" />
        </span>
        <!-- Every leading icon is FileIcon's 16px, the Asset's own too, so labels line up. -->
        <UIcon
          v-if="item.key === ASSET_ROOT && !item.icon"
          name="i-lucide-package"
          class="asset-row-icon size-[16px] shrink-0 text-dimmed"
        />
        <FileIcon v-else class="asset-row-icon" :name="nodeIcon(item)" :open="isOpen" />
      </template>
      <!-- The details end the name's last line, as a chat message's time does: an unseen copy holds
           their room after the name, and they stand at the end of the line the copy lands on. -->
      <template #item-label="{ item }">
        <span class="asset-row-head">
          <span
            v-if="icons && view.trail.value.length && item.key === root.key"
            class="asset-crumbs"
          >
            <button
              type="button"
              tabindex="-1"
              class="asset-crumb truncate"
              :title="name?.trim() || item.label"
              @click.stop="go('')"
            >
              {{ item.label }}
            </button>
            <template v-for="(folder, index) in view.trail.value" :key="folder.key">
              <UIcon name="i-lucide-chevron-right" class="asset-crumb-separator" />
              <button
                v-if="index < view.trail.value.length - 1"
                type="button"
                tabindex="-1"
                class="asset-crumb truncate"
                :title="folderPath(folder.key)"
                @click.stop="go(folder.key)"
              >
                {{ folder.label }}
              </button>
              <span v-else class="asset-crumb-current truncate" :title="folderPath(folder.key)">
                {{ folder.label }}
              </span>
            </template>
          </span>
          <span
            v-else
            class="asset-row-name"
            :title="
              item.file?.path ??
              (item.key === ASSET_ROOT ? name?.trim() || item.label : folderPath(item.key))
            "
          >
            {{ item.label }}
          </span>
          <span v-if="details(item)" class="asset-row-room" aria-hidden="true">
            {{ details(item) }}
          </span>
          <span v-if="details(item)" class="asset-row-detail">{{ details(item) }}</span>
        </span>
        <span
          v-if="!icons && described && item.key === rootKey"
          class="asset-row-description"
          :title="described"
        >
          {{ described }}
        </span>
      </template>
    </UTree>
    <!-- Start the tiles under the root icon, past the tree's arrow and gap. -->
    <div v-if="icons && open" class="pt-[4px] pb-[6px]" :class="touch ? 'ps-9' : 'ps-8'">
      <AssetFileGrid
        :nodes="view.shown.value"
        :captions="!root.icon"
        @open="emit('open', $event)"
        @enter="go"
        @up="view.up"
      />
    </div>
  </div>
</template>

<style scoped>
.asset-file-tree {
  min-width: 0;
}
/* The name's line: the name, the room its details take after it, and the details at that line's
   end. A head of its own keeps the room in the name's inline flow, so it wraps only when the name
   leaves no room for it — the description stands under the head, never between them. */
.asset-row-head {
  position: relative;
  display: block;
  min-width: 0;
}
.asset-row-name {
  display: inline;
  overflow-wrap: anywhere;
}
.asset-row-description {
  display: block;
  min-width: 0;
  overflow: hidden;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.asset-row-room,
.asset-row-detail {
  padding-inline-start: 0.75rem;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* The unseen copy after the name: it moves to a line of its own when the last line has no room. */
.asset-row-room {
  display: inline-block;
  vertical-align: top;
  line-height: 1lh;
  visibility: hidden;
}
/* The details themselves, at the end of that line, on the name's baseline (the name's line height). */
.asset-row-detail {
  position: absolute;
  right: 0;
  bottom: 0;
  line-height: 1lh;
}
.asset-crumbs {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: hidden;
}
.asset-crumbs .asset-row-room {
  flex: none;
}
/* The twistie and the icon stand by a wrapped name's first line. */
.asset-file-tree :deep(.asset-row-icon) {
  margin-block: calc((1lh - 16px) / 2);
}
/* An opened folder's children fade in from just above their place: the height is theirs at once,
   so nothing chases it, and the eye follows the twistie's turn. Closing is immediate, as folding
   away needs nothing. */
.asset-file-tree :deep(.asset-tree-group) {
  /* UTree places the start of its 1px border on the icon's centre. */
  position: relative;
  inset-inline-start: -0.5px;
  animation: asset-tree-in var(--duration) ease-out;
}
@keyframes asset-tree-in {
  from {
    opacity: 0;
    transform: translateY(-2px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .asset-file-tree :deep(.asset-tree-group) {
    animation: none;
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
</style>
