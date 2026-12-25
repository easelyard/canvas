<script setup lang="ts">
import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import type { AssetFileView, AssetView } from '../../../../shared/assets'
import AssetFileGrid from './AssetFileGrid.vue'
import AssetFileTree from './AssetFileTree.vue'
import AssetPathBar from './AssetPathBar.vue'
import { useFolderView } from '../../composables/files/asset-folders'
import { readAsset, type AssetDisplay } from '../../composables/files/assets'
import { cardRows, namedByFolder } from '../../utils/files/asset-tree'

// The files of an Asset on its card: what the Asset says of itself, then its files as a tree, or as
// tiles of one folder, which this browser keeps under `storage`.
const { storage, asset } = defineProps<{
  asset: AssetView
  display: AssetDisplay
  storage: string
}>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const folder = useLocalStorage<string>(() => storage, '', {
  writeDefaults: false,
  listenToStorageChanges: false,
})
const rows = computed(() => cardRows(asset, false))
const { trail, shown, go, up } = useFolderView(() => rows.value, folder)
</script>

<template>
  <div class="asset-files">
    <p v-if="asset.description.trim()" class="asset-description" :title="asset.description">
      {{ asset.description }}
    </p>
    <template v-if="display === 'icons'">
      <AssetPathBar
        v-if="rows.some((row) => row.children)"
        class="asset-card-path"
        :name="asset.name"
        :folder="namedByFolder(asset)"
        :trail="trail"
        @go="go"
      />
      <AssetFileGrid
        :nodes="shown"
        @open="emit('open', $event)"
        @enter="go"
        @up="up() && readAsset(asset)"
      />
    </template>
    <AssetFileTree
      v-else
      :id="asset.id"
      :files="asset.files"
      :name="asset.name"
      card
      :aria-label="asset.name"
      @read="readAsset(asset)"
      @open="emit('open', $event)"
    />
  </div>
</template>

<style scoped>
.asset-files {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 0.25rem;
}
/* GNOME Files' path bar, kept in view while the tiles scroll. */
.asset-card-path {
  position: sticky;
  top: 0;
  z-index: 1;
  margin-bottom: 0.25rem;
  padding: 0.25rem;
  border-radius: var(--ui-radius);
  background: var(--ui-bg-elevated);
  font-size: var(--text-xs);
}
/* The Asset's own words about itself, under the header that names it. */
.asset-description {
  overflow: hidden;
  margin: 0;
  padding: 0.25rem 0.75rem 0;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
