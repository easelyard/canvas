<script setup lang="ts">
import { ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UModal from '../CanvasModal.vue'
import { useSubmit } from '../../composables/submit'
import type { TerminalHandle } from '../../composables/terminal/terminal-mount'
import type { PaneContext } from '../../../../shared/pane-context'

// Asks for a pane's new name, or whether to close it.
const props = defineProps<{
  action: 'rename' | 'close'
  pane: PaneContext
  terminal: TerminalHandle
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const form = useId()
const name = ref(props.pane.name)
const { busy, error, run } = useSubmit()
async function submit() {
  const command =
    props.action === 'rename'
      ? { action: props.action, name: name.value }
      : { action: props.action }
  if (await run(() => props.terminal.paneAction(props.pane, command))) emit('close')
}
</script>

<template>
  <UModal
    :open="true"
    :title="t(action === 'rename' ? 'terminal.paneMenu.rename' : 'terminal.paneMenu.close')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'pane-dialog [--dialog-width:23.75rem]' }"
    @update:open="(open) => !open && !busy && emit('close')"
  >
    <template #body>
      <form :id="form" class="text-base" @submit.prevent="submit">
        <UFormField v-if="action === 'rename'" :label="t('terminal.paneMenu.name')">
          <UInput v-model="name" autofocus maxlength="200" class="w-full" :disabled="busy" />
        </UFormField>
        <p v-else>{{ t('terminal.paneMenu.closeConfirm') }}</p>
        <p v-if="error" class="mt-3 text-error" role="alert">{{ error }}</p>
      </form>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton
        type="submit"
        :form="form"
        :color="action === 'close' ? 'error' : 'primary'"
        :loading="busy"
      >
        {{ t(action === 'close' ? 'common.close' : 'common.save') }}
      </UButton>
    </template>
  </UModal>
</template>
