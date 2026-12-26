<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import type { GlobalSettings as Settings } from '../../../../shared/settings'
import TabbedModal from '../TabbedModal.vue'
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
  { label: t('settings.local'), value: 'local' },
  { label: t('settings.global'), value: 'global' },
  { label: t('settings.about'), value: 'about' },
])
</script>

<template>
  <TabbedModal
    v-model="scope"
    open
    :title="t('common.settings')"
    :tabs="scopes"
    @update:open="(open: boolean) => open || emit('close')"
  >
    <template #local><LocalSettings :cutout="cutout" /></template>
    <template #global><GlobalSettings :settings="settings" /></template>
    <template #about><AboutSettings /></template>
    <template #footer>
      <UButton
        key="done"
        color="neutral"
        variant="outline"
        class="settings-done"
        @click="emit('close')"
      >
        {{ t('common.done') }}
      </UButton>
    </template>
  </TabbedModal>
</template>
