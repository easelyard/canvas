<script setup lang="ts">
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import type { useRecordingControl } from '../../composables/terminal/recording-control'
import { recordingIcons } from '../../composables/terminal/recording-control'

// What every viewer of a recorded window must see, on every card of it: in its header, that what
// they type is recorded; over its terminal, where they can act, that a recording is about to stop
// at its cap, with the choice to let it go on.
const props = defineProps<{
  control: ReturnType<typeof useRecordingControl>
  place: 'header' | 'body'
  readOnly?: boolean
}>()
const { t } = useI18n()
const control = props.control
</script>

<template>
  <UBadge
    v-if="place === 'header' && control.state.value?.input"
    class="recording-input"
    color="error"
    variant="solid"
    size="sm"
    :icon="recordingIcons.input"
    :label="t('terminal.recording.input')"
    role="status"
  />
  <div
    v-else-if="
      place === 'body' &&
      control.state.value?.nearCap &&
      !control.state.value.unlimited &&
      !readOnly
    "
    class="recording-cap"
    role="status"
  >
    <span>{{ t('terminal.recording.nearCap') }}</span>
    <UButton
      color="error"
      variant="soft"
      size="xs"
      icon="i-lucide-infinity"
      :label="t('terminal.recording.unlimited')"
      @click="control.unlimited"
    />
  </div>
</template>

<style scoped>
.recording-input {
  flex: none;
}
/* A notice over the terminal's top end, as its copy notices are. */
.recording-cap {
  position: absolute;
  z-index: 8;
  top: 8px;
  right: 9px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 3px 3px 8px;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--ui-radius);
  background: var(--ui-bg-elevated);
  color: var(--ui-text-toned);
  font-size: var(--text-xs);
}
</style>
