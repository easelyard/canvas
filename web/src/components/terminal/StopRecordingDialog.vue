<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UModal from '../CanvasModal.vue'
import type { useRecordingControl } from '../../composables/terminal/recording-control'
import { useSubmit } from '../../composables/use-submit'
import { formatBytes } from '../../utils/files/bytes'

// Stops what a window records, saving it as an Asset or discarding it: the one choice a recording
// and a dashcam offer when they are asked to stop, told how long they have run and how large they
// are. It runs the stop itself, so a failure stays in the dialog.
const props = defineProps<{ control: ReturnType<typeof useRecordingControl> }>()
const control = props.control
const { t, n } = useI18n()
const { busy, error, run } = useSubmit()
// What it last showed: the state it reads is gone once the stop begins.
const shown = ref(control.state.value)
watch(control.state, (value) => {
  if (value) shown.value = value
  else if (!busy.value) control.stopOpen.value = false
})
const dashcam = computed(() => shown.value?.mode === 'dashcam')
const duration = computed(() => clock(shown.value?.ms ?? 0))
const size = computed(() => formatBytes(shown.value?.bytes ?? 0, n))
/** Minutes and seconds, and hours before them once there are any. */
function clock(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const parts = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
  return parts
    .slice(parts[0] ? 0 : 1)
    .map((part, index) => (index ? String(part).padStart(2, '0') : String(part)))
    .join(':')
}
const choice = ref<'save' | 'discard'>('save')
async function stop(discard: boolean) {
  choice.value = discard ? 'discard' : 'save'
  if (await run(() => control.stop(discard))) control.stopOpen.value = false
}
function close() {
  if (!busy.value) control.stopOpen.value = false
}
</script>

<template>
  <UModal
    :open="true"
    :title="t(dashcam ? 'terminal.recording.stopDashcamTitle' : 'terminal.recording.stopTitle')"
    :description="t('terminal.recording.stopDetail', { duration, size })"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: '[--dialog-width:24rem]' }"
    @update:open="(open) => !open && close()"
  >
    <template v-if="error" #body>
      <UAlert
        color="error"
        variant="subtle"
        :title="error"
        role="alert"
        class="[overflow-wrap:anywhere]"
      />
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" :disabled="busy" @click="close">
        {{ t('common.cancel') }}
      </UButton>
      <UButton
        color="error"
        variant="outline"
        :loading="busy && choice === 'discard'"
        :disabled="busy"
        @click="stop(true)"
      >
        {{ t('terminal.recording.discard') }}
      </UButton>
      <UButton :loading="busy && choice === 'save'" :disabled="busy" @click="stop(false)">
        {{ t('terminal.recording.save') }}
      </UButton>
    </template>
  </UModal>
</template>
