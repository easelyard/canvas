<script setup lang="ts">
import { useId, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import { copyText } from '../../composables/clipboard'
import UModal from '../CanvasModal.vue'
import InstallCommand from '../InstallCommand.vue'

// The link a machine pairs with. It is shown this once: the server never names its code again.
defineProps<{ url: string }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const noteId = useId()
const copyButton = useTemplateRef('copyButton')
// Copy comes first: focus on the close button would let a stray Enter lose the link.
const content = {
  onOpenAutoFocus(event: Event) {
    event.preventDefault()
    copyButton.value?.$el.focus()
  },
}
</script>

<template>
  <UModal
    :title="t('app.connectionPairing')"
    :dismissible="false"
    :content="content"
    :ui="{ content: 'connection-modal [--dialog-width:30rem]' }"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <p :id="noteId">{{ t('app.connectionPairingDescription') }}</p>
        <div class="flex min-w-0 gap-2">
          <UInput
            :model-value="url"
            :aria-label="t('app.pairingUrl')"
            readonly
            class="min-w-0 flex-1"
            :ui="{ base: 'text-ellipsis' }"
          />
          <UButton
            ref="copyButton"
            icon="i-lucide-copy"
            color="neutral"
            variant="outline"
            :aria-label="t('app.copyPairingUrl')"
            :aria-describedby="noteId"
            :title="t('app.copyPairingUrl')"
            @click="copyText(url)"
          />
        </div>
      </div>
    </template>
    <template #footer>
      <InstallCommand :pairing-url="url" />
      <UButton @click="emit('close')">{{ t('common.done') }}</UButton>
    </template>
  </UModal>
</template>
