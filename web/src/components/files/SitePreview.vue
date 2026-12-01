<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AssetView } from '../../../../shared/assets'
import { downloadSite, useSitePreview } from '../../composables/files/site-preview'
import { assetLabel } from '../../composables/files/assets'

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
const title = computed(() => assetLabel(props.asset))
const state = useSitePreview(host, () => ({
  key: props.frameKey,
  asset: props.asset,
  entry: props.entry,
  attributes: {
    class: 'site-frame',
    title: title.value,
    tabindex: props.focusable ? '0' : '-1',
  },
}))
const single = computed(() => props.asset.files.length === 1)
</script>

<template>
  <div class="site-preview" :data-site-state="state.status">
    <div ref="host" class="site-host" />
    <div v-if="state.status === 'loading'" class="site-status" role="status">
      <UIcon
        name="i-lucide-loader-circle"
        class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
      />{{ t('common.loading') }}
    </div>
    <div v-else-if="state.status === 'failed'" class="site-status" role="alert">
      <span :title="state.detail">{{ t(`panels.site.${state.reason}`) }}</span
      ><UButton variant="link" size="xs" @click="downloadSite(asset)">{{
        t(single ? 'panels.file.download' : 'assets.downloadAll')
      }}</UButton>
    </div>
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
  /* The site sees Canvas's scheme: one that follows it renders dark, like Canvas's own Markdown,
     and one that does not keeps its own light canvas. */
  background: var(--ui-bg);
  color-scheme: dark;
}
.site-status {
  position: absolute;
  inset: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px;
  background: var(--ui-bg);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  text-align: center;
}
</style>
