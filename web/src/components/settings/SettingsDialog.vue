<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import { buildLabel } from '../../../../shared/build-info'
import type { GlobalSettings as Settings } from '../../../../shared/settings'
import { copyText } from '../../composables/clipboard'
import { frontendBuild } from '../../utils/build-info'
import UModal from '../CanvasModal.vue'
import GlobalSettings from './GlobalSettings.vue'
import LocalSettings from './LocalSettings.vue'

// Settings of this browser and of the instance, each on its own tab.
defineProps<{
  settings: Settings
  /** The phone's camera cuts into the app. */
  cutout: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const scope = ref('local')
const scopes = computed(() => [
  { label: t('settings.local'), value: 'local', slot: 'local' },
  { label: t('settings.global'), value: 'global', slot: 'global' },
])
// Only the panel shown is mounted: a control never measures itself while hidden, so it appears
// where it belongs rather than animating from nothing. The strip's height is animated to the
// panel's, so switching tabs hands the dialog between their heights instead of jumping.
const tabs = useTemplateRef<{ $el: HTMLElement }>('tabs')
const { height } = useElementSize(() => tabs.value?.$el, undefined, { box: 'border-box' })
function showFromTop() {
  tabs.value?.$el.closest('[data-slot=body]')?.scrollTo({ top: 0 })
}
const build = buildLabel(frontendBuild)
const revision = build.slice(frontendBuild.version.length).trim()
const copyVersion = () => copyText(JSON.stringify(frontendBuild, null, 2))
</script>

<template>
  <UModal
    :open="true"
    :title="t('common.settings')"
    :ui="{
      content: 'settings-modal [--dialog-width:28rem]',
      header: 'border-b-0 pb-2 sm:pb-2',
      body: 'p-0 sm:p-0',
      footer: 'justify-between',
    }"
    @update:open="(open) => open || emit('close')"
  >
    <template #body>
      <!-- The tab strip is the header's divider: it spans the dialog edge to edge, its labels start
           in the title's column, and the underline is exactly as wide as its label. -->
      <div class="settings-tabs" :style="height ? { height: `${height}px` } : undefined">
        <UTabs
          ref="tabs"
          v-model="scope"
          :items="scopes"
          :unmount-on-hide="true"
          variant="link"
          :ui="{
            root: 'items-stretch',
            list: 'gap-5 px-4 py-0 sm:px-6',
            content: 'p-4 sm:p-6',
            trigger: 'px-0 py-2.5',
          }"
          @update:model-value="showFromTop"
        >
          <template #local><LocalSettings :cutout="cutout" /></template>
          <template #global><GlobalSettings :settings="settings" /></template>
        </UTabs>
      </div>
    </template>
    <template #footer>
      <UButton
        color="neutral"
        variant="link"
        class="settings-version"
        :title="`${t('settings.copyFrontendVersion')}: ${build}`"
        :aria-label="`${t('settings.copyFrontendVersion')}: ${build}`"
        @click="copyVersion"
      >
        <span class="settings-version-number">{{ frontendBuild.version }}</span>
        <span v-if="revision" class="settings-version-revision">{{ revision }}</span>
      </UButton>
      <a href="./third-party-notices.txt" target="_blank" rel="noopener" class="settings-notices">
        {{ t('settings.thirdPartyNotices') }}
      </a>
      <UButton color="neutral" variant="outline" class="settings-done" @click="emit('close')">
        {{ t('common.done') }}
      </UButton>
    </template>
  </UModal>
</template>

<style scoped>
.settings-tabs {
  overflow: clip;
  transition: height var(--duration) ease-out;
}
.settings-version {
  flex: 1;
  min-width: 0;
  justify-content: flex-start;
  gap: 0.25rem;
  padding: 0;
  font-size: var(--text-xs);
  font-weight: 400;
  white-space: nowrap;
}
.settings-notices {
  flex: none;
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
  text-decoration: none;
  white-space: nowrap;
}
.settings-notices:hover {
  text-decoration: underline;
}
.settings-version-number {
  flex: none;
}
.settings-version-revision {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
