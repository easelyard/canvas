<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import type { GlobalSettings as Settings } from '../../../../shared/settings'
import UModal from '../CanvasModal.vue'
import AboutSettings from './AboutSettings.vue'
import GlobalSettings from './GlobalSettings.vue'
import LocalSettings from './LocalSettings.vue'

// Settings of this browser, of the instance, and the app's own identity, each on its own tab.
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
  { label: t('settings.about'), value: 'about', slot: 'about' },
])
// Only the panel shown is mounted: a control never measures itself while hidden, so it appears
// where it belongs rather than animating from nothing. The strip's height is animated to the
// panel's, so switching tabs hands the dialog between their heights instead of jumping.
const tabs = useTemplateRef<{ $el: HTMLElement }>('tabs')
const { height } = useElementSize(() => tabs.value?.$el, undefined, { box: 'border-box' })
function showFromTop() {
  tabs.value?.$el.closest('[data-slot=body]')?.scrollTo({ top: 0 })
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('common.settings')"
    :ui="{
      content: 'settings-modal [--dialog-width:28rem]',
      header: 'border-b-0 pb-2 sm:pb-2',
      body: 'p-0 sm:p-0',
      footer: 'justify-end',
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
            content: 'px-4 pb-4 pt-3 sm:px-6 sm:pb-6 sm:pt-4',
            trigger: 'px-0 py-2.5',
          }"
          @update:model-value="showFromTop"
        >
          <template #local><LocalSettings :cutout="cutout" /></template>
          <template #global><GlobalSettings :settings="settings" /></template>
          <template #about><AboutSettings /></template>
        </UTabs>
      </div>
    </template>
    <template #footer>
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
</style>
