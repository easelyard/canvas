<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { assetSize, type AssetFileView } from '../../../../shared/assets'
import AssetPathBar from './AssetPathBar.vue'
import AssetFileGrid from './AssetFileGrid.vue'
import { formatBytes } from '../../utils/files/bytes'
import { ASSET_ROOT, folderTrail, listRows } from '../../utils/files/asset-tree'
import { useAssetFolders } from '../../composables/files/asset-folders'

// An Asset in a list's icon view: its one row, which folds as in the tree and names the folder
// shown, then that folder's tiles.
const props = defineProps<{ id: string; files: AssetFileView[]; description?: string }>()
const emit = defineEmits<{ open: [file: AssetFileView] }>()
const { t, n } = useI18n()
const folders = useAssetFolders()
const root = computed(
  () => listRows(props.files, props.description, (count) => t('assets.files', count))[0]!,
)
const open = computed(() => folders.isOpen(props.id, root.value.key))
const trail = computed(() => folderTrail(root.value.children ?? [], folders.standing(props.id)))
const shown = computed(() => trail.value.at(-1)?.children ?? root.value.children ?? [])
// As the tree's root row: a count or a size is not said twice.
const summary = computed(() =>
  props.files.length === 1
    ? ''
    : root.value.key === ASSET_ROOT && !props.description?.trim()
      ? formatBytes(assetSize(props), n)
      : `${t('assets.files', props.files.length)} · ${formatBytes(assetSize(props), n)}`,
)
function go(key: string) {
  folders.stand(props.id, key)
  if (!open.value) folders.setOpen(props.id, [[root.value.key, true]])
}
const up = () => go(trail.value.at(-2)?.key ?? '')
</script>

<template>
  <div class="asset-icons">
    <div class="asset-icons-root" :class="{ named: root.key === ASSET_ROOT }">
      <button
        type="button"
        class="asset-icons-toggle"
        :aria-expanded="open"
        :aria-label="root.label"
        @click="folders.setOpen(id, [[root.key, !open]])"
      >
        <UIcon name="i-lucide-chevron-right" class="asset-twistie" :class="{ open }" />
      </button>
      <AssetPathBar
        :root="root.label"
        :label="description?.trim() || root.label"
        :folder="root.key === ASSET_ROOT ? undefined : root.key"
        :open="open"
        :trail="trail"
        @go="go"
      />
      <span class="asset-icons-summary">{{ summary }}</span>
    </div>
    <AssetFileGrid
      v-if="open"
      class="asset-icons-grid"
      :nodes="shown"
      @open="emit('open', $event)"
      @enter="go"
      @up="up"
    />
  </div>
</template>

<style scoped>
.asset-icons-root {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  min-height: 28px;
  padding-inline: 6px 10px;
  font-size: var(--text-xs);
}
.asset-icons-root.named {
  font-size: var(--text-sm);
  font-weight: 500;
}
.asset-icons-toggle {
  display: grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: var(--ui-radius);
}
.asset-icons-toggle:hover {
  background: var(--ui-bg-elevated);
}
.asset-icons-toggle:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
.asset-icons-summary {
  flex: none;
  margin-inline-start: auto;
  padding-inline-start: 8px;
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
  font-weight: normal;
  font-variant-numeric: tabular-nums;
}
.asset-icons-grid {
  padding: 4px 0 4px 26px;
}
</style>
