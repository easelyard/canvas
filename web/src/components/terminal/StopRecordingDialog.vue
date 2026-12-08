<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UModal from '../CanvasModal.vue'
import type { useRecordingControl } from '../../composables/terminal/recording-control'
import { useSubmit } from '../../composables/use-submit'
import { clock } from '../../utils/duration'
import { formatBytes } from '../../utils/files/bytes'

// Stops what a window records or streams: one dialog for every mode. A recording and a dashcam
// ask whether to keep what they hold or discard it, told how long they have run and how large
// they are; a live stream is only stopped, told how long it has run. It runs the stop itself, so
// a failure stays in the dialog.
const props = defineProps<{ control: ReturnType<typeof useRecordingControl> }>()
const control = props.control
const { t, n } = useI18n()
const { busy, error, run } = useSubmit()
// What it last showed: the state it reads is gone once the stop begins.
const shown = ref(control.view.value)
watch(control.view, (value) => {
  if (value) shown.value = value
  else if (!busy.value) control.stopOpen.value = false
})
const live = computed(() => shown.value?.mode === 'live')
const title = computed(() =>
  t(
    live.value
      ? 'terminal.live.stopTitle'
      : shown.value?.mode === 'dashcam'
        ? 'terminal.recording.stopDashcamTitle'
        : 'terminal.recording.stopTitle',
  ),
)
const duration = computed(() => clock(shown.value?.ms ?? 0))
const size = computed(() => formatBytes(shown.value?.bytes ?? 0, n))
const detail = computed(() =>
  live.value
    ? t('terminal.live.stopDetail', { duration: duration.value })
    : t('terminal.recording.stopDetail', { duration: duration.value, size: size.value }),
)
const choice = ref<'stop' | 'discard' | 'save'>('save')
async function stop(discard: boolean) {
  choice.value = live.value ? 'stop' : discard ? 'discard' : 'save'
  if (await run(() => control.stop(discard))) control.stopOpen.value = false
}
function close() {
  if (!busy.value) control.stopOpen.value = false
}
</script>

<template>
  <UModal
    :open="true"
    :title="title"
    :description="detail"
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
      <template v-if="live">
        <UButton
          color="error"
          :loading="busy && choice === 'stop'"
          :disabled="busy"
          @click="stop(false)"
        >
          {{ t('terminal.live.stop') }}
        </UButton>
      </template>
      <template v-else>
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
    </template>
  </UModal>
</template>
