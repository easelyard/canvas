<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AssetView } from '../../../../shared/assets'
import { downloadSite, useSitePreview } from '../../composables/files/site-preview'
import { assetLabel } from '../../composables/files/assets'
import PreviewStatus from './PreviewStatus.vue'

// An Asset's site, running on its own origin. While the browser refuses the preview, it says why
// and offers the files instead; it never opens the site in a tab of its own, where the site would
// hold a reference to Canvas.
const props = defineProps<{
  asset: AssetView
  /** The page to open, else the one the site opens at. */
  entry?: string
  /** Keys the retained frame, so the site keeps its page through remounts. */
  frameKey: string
  /** Whether the frame takes focus by Tab, as a picked card's content does. */
  focusable?: boolean
}>()
const { t } = useI18n()
const host = ref<HTMLElement>()
const { state, retry } = useSitePreview(host, () => ({
  key: props.frameKey,
  asset: props.asset,
  entry: props.entry,
  title: assetLabel(props.asset),
  focusable: props.focusable,
}))
const single = computed(() => props.asset.files.length === 1)
</script>

<template>
  <div class="site-preview" :data-site-state="state.status">
    <div ref="host" class="site-host" />
    <PreviewStatus v-if="state.status === 'loading'" overlay cover loading />
    <PreviewStatus
      v-else-if="state.status === 'failed'"
      overlay
      cover
      :description="t(`panels.site.${state.reason}`)"
      :description-title="state.detail"
      :retry="state.reason !== 'large' && state.reason !== 'empty' ? retry : undefined"
      :download="t(single ? 'panels.file.download' : 'assets.downloadAll')"
      @download="downloadSite(asset)"
    />
  </div>
</template>

<style scoped>
.site-preview {
  position: relative;
  display: flex;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
}
.site-host,
.site-host :deep(.site-frame) {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--paper);
}
</style>
