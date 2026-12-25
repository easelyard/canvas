<script setup lang="ts">
import { useTemplateRef } from 'vue'
import type { AssetFileView } from '../../../../shared/assets'
import { folderPath, nodeIcon, type AssetTreeNode } from '../../utils/files/asset-tree'
import FileIcon from './FileIcon.vue'
import AssetThumbnail from './AssetThumbnail.vue'

// A folder as GNOME Files shows it by default: one tile per item, folders first, the icon or the
// image itself over the name. A click opens a file or goes into a folder; the arrow keys move
// between tiles, Backspace goes up a folder.
const { nodes, captions = true } = defineProps<{
  nodes: readonly AssetTreeNode[]
  /** Names under the tiles; off when a row above already names the one file. */
  captions?: boolean
}>()
const emit = defineEmits<{ open: [file: AssetFileView]; enter: [key: string]; up: [] }>()
const grid = useTemplateRef<HTMLElement>('grid')

function activate(node: AssetTreeNode) {
  if (node.file) emit('open', node.file)
  else emit('enter', node.key)
}
function move(event: KeyboardEvent) {
  if (event.key === 'Backspace' || (event.key === 'ArrowUp' && event.altKey)) {
    event.preventDefault()
    emit('up')
    return
  }
  const tiles = [...grid.value!.querySelectorAll<HTMLElement>('.asset-tile')]
  const index = tiles.indexOf(grid.value!.ownerDocument.activeElement as HTMLElement)
  if (index < 0) return
  let next: number
  if (event.key === 'ArrowRight') next = index + 1
  else if (event.key === 'ArrowLeft') next = index - 1
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = tiles.length - 1
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    // The tile in the next row up or down that sits nearest above or below this one.
    const here = tiles[index]!.getBoundingClientRect(),
      down = event.key === 'ArrowDown'
    const rows = tiles
      .map((tile, at) => ({ at, box: tile.getBoundingClientRect() }))
      .filter(({ box }) => (down ? box.top > here.top + 1 : box.top < here.top - 1))
    const top = down
      ? Math.min(...rows.map(({ box }) => box.top))
      : Math.max(...rows.map(({ box }) => box.top))
    next =
      rows
        .filter(({ box }) => Math.abs(box.top - top) < 1)
        .sort((a, b) => Math.abs(a.box.left - here.left) - Math.abs(b.box.left - here.left))[0]
        ?.at ?? -1
  } else return
  event.preventDefault()
  tiles[next]?.focus()
}
</script>

<template>
  <ul ref="grid" class="asset-grid" @keydown="move">
    <li v-for="node in nodes" :key="node.key">
      <button
        type="button"
        class="asset-tile"
        :title="node.file?.path ?? folderPath(node.key)"
        :aria-label="node.label"
        @click="activate(node)"
      >
        <span class="asset-tile-icon">
          <AssetThumbnail
            v-if="node.file?.mime.startsWith('image/')"
            :key="node.file.current.hash"
            :file="node.file"
          />
          <FileIcon v-else :name="nodeIcon(node)" :size="48" />
        </span>
        <span v-if="captions" class="asset-tile-name">{{ node.label }}</span>
      </button>
    </li>
  </ul>
</template>

<style scoped>
.asset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, 6.5rem);
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.asset-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.25rem;
  width: 100%;
  padding: 0.5rem 0.25rem;
  border-radius: calc(var(--ui-radius) * 1.5);
  color: var(--ui-text);
  text-align: center;
}
.asset-tile:hover {
  background: var(--ui-bg-elevated);
}
.asset-tile:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
.asset-tile-icon {
  display: grid;
  place-items: center;
  width: 4rem;
  height: 4rem;
  overflow: hidden;
}
/* Two lines of the name, broken anywhere, as GNOME Files does; the whole name is the tooltip. */
.asset-tile-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: var(--text-xs);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
</style>
