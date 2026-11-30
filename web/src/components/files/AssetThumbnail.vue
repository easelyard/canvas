<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useElementVisibility } from '@vueuse/core'
import { assetFileName, type AssetFileView } from '../../../../shared/assets'
import FileIcon from './FileIcon.vue'
import { thumbnailUrl } from '../../composables/files/thumbnails'

// An image's tile shows the image: its type icon until the image, asked for once the tile has
// come into view, has loaded; an image that does not load leaves the icon. It fills the tile's
// icon box.
const props = defineProps<{ file: AssetFileView }>()
const root = ref<HTMLElement>()
const seen = useElementVisibility(root, { once: true })
const filename = computed(() => assetFileName(props.file.path))
const url = ref('')
const loaded = ref(false)
let asked = ''
watch(
  [seen, () => props.file.current.hash],
  async ([visible, hash]) => {
    if (!visible || asked === hash) return
    asked = hash
    url.value = ''
    loaded.value = false
    try {
      const value = await thumbnailUrl({ hash, filename: filename.value })
      if (asked === hash) url.value = value
    } catch {
      // The icon stays.
    }
  },
  { immediate: true },
)
</script>

<template>
  <span ref="root" class="asset-thumbnail">
    <FileIcon v-if="!loaded" :name="filename" :size="48" />
    <img
      v-if="url"
      v-show="loaded"
      :src="url"
      alt=""
      decoding="async"
      draggable="false"
      @load="loaded = true"
      @error="url = ''"
    />
  </span>
</template>

<style scoped>
/* The tile's icon box, which an image of any shape fits inside: a percentage height does not bound
   an image in a grid area, so it is bounded by the box's own size. */
.asset-thumbnail {
  --thumbnail-box: 4rem;
  display: grid;
  place-items: center;
  width: var(--thumbnail-box);
  height: var(--thumbnail-box);
  overflow: hidden;
}
.asset-thumbnail img {
  max-width: var(--thumbnail-box);
  max-height: var(--thumbnail-box);
  object-fit: contain;
  border-radius: calc(var(--ui-radius) / 2);
  box-shadow: 0 0 0 1px var(--ui-border);
}
</style>
