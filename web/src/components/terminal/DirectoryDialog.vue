<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { directoryRequest, dismissDirectory } from '../../composables/terminal/directories'
import { copyText } from '../../composables/clipboard'

const { t } = useI18n()

function openChanged(open: boolean) {
  if (!open) dismissDirectory()
}
</script>

<template>
  <UModal
    v-if="directoryRequest"
    :key="directoryRequest.id"
    :open="true"
    :title="t(directoryRequest.uri ? 'panels.directory.title' : 'panels.directory.working')"
    :ui="{
      content: 'directory-modal overflow-auto [--dialog-width:28rem]',
      description: 'whitespace-pre-wrap break-all',
      footer: 'flex-wrap justify-end',
    }"
    @update:open="openChanged"
  >
    <template #description>
      <span :data-directory-id="directoryRequest.id">{{ directoryRequest.path }}</span>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="copyText(directoryRequest.path)">
        {{ t('panels.scan.copyPath') }}
      </UButton>
      <UButton
        v-if="directoryRequest.uri"
        :href="directoryRequest.uri"
        external
        target="_self"
        class="no-underline"
        @click="dismissDirectory"
      >
        {{ t('panels.directory.openVSCode') }}
      </UButton>
    </template>
  </UModal>
</template>
