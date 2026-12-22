<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import type { AssetView } from '../../../../shared/assets'
import { downloadSite, useSitePreview } from '../../composables/files/site-preview'
import { assetLabel } from '../../composables/files/assets'
import PreviewStatus from './PreviewStatus.vue'

// An Asset's site, running on its own origin, with a path bar and its own history. Its new tab is
// the site itself, served by that origin's worker, which no longer holds a reference to Canvas once
// it has the site. While the browser refuses the preview, it says why and offers the files instead.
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
const { state, location, retry, back, forward, reload, newTab } = useSitePreview(host, () => ({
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
    <div class="site-toolbar" role="toolbar" :aria-label="t('panels.site.toolbar')">
      <UButton
        class="site-back"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        :disabled="!location?.canBack"
        :aria-label="t('panels.site.back')"
        :title="t('panels.site.back')"
        @click="back"
      />
      <UButton
        class="site-forward"
        icon="i-lucide-arrow-right"
        color="neutral"
        variant="ghost"
        size="xs"
        :disabled="!location?.canForward"
        :aria-label="t('panels.site.forward')"
        :title="t('panels.site.forward')"
        @click="forward"
      />
      <span class="site-path" :title="location?.path">{{ location?.path || '/' }}</span>
      <UButton
        class="site-reload"
        icon="i-lucide-rotate-cw"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('panels.site.reload')"
        :title="t('panels.site.reload')"
        @click="reload"
      />
      <UButton
        class="site-new-tab"
        icon="i-lucide-external-link"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="t('panels.site.newTab')"
        :title="t('panels.site.newTab')"
        @click="newTab"
      />
    </div>
    <div class="site-body">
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
  </div>
</template>

<style scoped>
.site-preview {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 0;
}
.site-toolbar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  height: 2.25rem;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--ui-border);
  background: var(--surface);
}
.site-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  padding: 0 0.5rem;
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
  direction: ltr;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.site-body {
  position: relative;
  display: flex;
  flex: 1;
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
