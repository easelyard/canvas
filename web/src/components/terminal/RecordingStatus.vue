<script setup lang="ts">
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { useI18n } from 'vue-i18n'
import type { useRecordingControl } from '../../composables/terminal/recording-control'
import { recordingIcons } from '../../composables/terminal/recording-control'

// What every viewer of a recorded window must see over it, even on a card it only previews: that
// what they type is recorded, and, where they can act, that a recording is about to stop at its
// cap, with the choice to let it go on.
const props = defineProps<{ control: ReturnType<typeof useRecordingControl>; readOnly?: boolean }>()
const { t } = useI18n()
const control = props.control
</script>

<template>
  <div v-if="control.state.value" class="recording-status">
    <UBadge
      v-if="control.state.value.input"
      color="error"
      variant="solid"
      size="md"
      :icon="recordingIcons.input"
      :label="t('terminal.recording.input')"
      role="status"
    />
    <div
      v-if="control.state.value.nearCap && !control.state.value.unlimited && !readOnly"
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
  </div>
</template>

<style scoped>
/* Over the terminal's top end, clear of its edge; only the controls take the pointer. */
.recording-status {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
}
.recording-status > * {
  pointer-events: auto;
}
.recording-cap {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 4px 4px 10px;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--ui-radius);
  background: var(--surface);
  box-shadow: var(--float-shadow);
  color: var(--ui-text);
  font-size: var(--text-xs);
}
</style>
