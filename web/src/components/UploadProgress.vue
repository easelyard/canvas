<script setup lang="ts">
import { vCardControl } from '../composables/canvas/card-control'
import { useReducedMotion } from '../composables/reduced-motion'
import { useSmoothProgress } from '../composables/use-smooth-progress'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import ProgressTrack from './ProgressTrack.vue'

const props = defineProps<{
  name: string
  status: string
  transferred?: number
  total?: number
  active?: boolean
  queued?: number
  cancelling?: boolean
  failed?: boolean
  retryable?: boolean
  completed?: boolean
}>()
const emit = defineEmits<{ cancel: []; retry: []; skip: [] }>()
const { t } = useI18n()
const reducedMotion = useReducedMotion()
const rawRatio = computed(() =>
  props.total ? Math.min(1, Math.max(0, (props.transferred || 0) / props.total)) : null,
)
const { ratio, settled } = useSmoothProgress({
  target: () => rawRatio.value ?? 0,
  done: () => Boolean(props.completed),
  reducedMotion: () => reducedMotion.value,
  paused: () => Boolean(props.active && props.cancelling),
})
// The live line keeps the last working status while the bar finishes, then gives way to "done".
const liveStatus = ref(props.status)
watch(
  () => props.status,
  (value) => {
    if (!props.completed) liveStatus.value = value
  },
)
const revealing = computed(() => Boolean(props.completed) && settled.value)
const value = computed(() => (props.active && rawRatio.value === null ? null : ratio.value))
</script>

<template>
  <div v-card-control class="file-transfer-progress" :class="{ 'upload-failed': failed }">
    <div class="file-transfer-row">
      <span v-if="name || $slots.default" class="file-transfer-name" :title="name">
        <span v-if="name">{{ name }}</span>
        <slot />
      </span>
      <small v-if="queued">+{{ queued }}</small>
      <span
        class="file-transfer-status-slot"
        :class="{ 'file-transfer-message': !name, 'is-done': revealing }"
        :role="failed ? 'alert' : 'status'"
      >
        <span class="file-transfer-status" :aria-hidden="revealing || undefined">
          {{ liveStatus }}
        </span>
        <span v-if="completed" class="file-transfer-done" :aria-hidden="!revealing || undefined">
          <UIcon name="i-lucide-check" class="size-3.5 text-primary" />
          <span>{{ status }}</span>
        </span>
      </span>
      <template v-if="failed && retryable">
        <UButton
          color="neutral"
          variant="outline"
          size="xs"
          class="shrink-0 rounded-sm"
          @pointerdown.prevent
          @click.stop="emit('retry')"
        >
          {{ t('terminal.upload.retry') }}
        </UButton>
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          class="shrink-0 rounded-sm"
          @pointerdown.prevent
          @click.stop="emit('skip')"
        >
          {{ t('terminal.upload.skip') }}
        </UButton>
      </template>
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        class="shrink-0 rounded-sm text-muted"
        icon="i-lucide-x"
        :aria-label="active ? t('terminal.upload.cancel') : t('terminal.upload.close')"
        :title="active ? t('terminal.upload.cancel') : t('terminal.upload.close')"
        :disabled="cancelling"
        @pointerdown.prevent
        @click.stop="emit('cancel')"
      />
    </div>
    <ProgressTrack
      class="file-transfer-bar"
      size="sm"
      :value="value"
      :label="t('terminal.upload.progress')"
      :paused="!active || cancelling"
    />
  </div>
</template>

<style scoped>
.file-transfer-progress {
  padding: 0.1875rem 0.375rem 0.1875rem 0.5rem;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--ui-radius);
  background: var(--ui-bg-elevated);
  color: var(--ui-text-toned);
  box-shadow: var(--float-shadow);
  font-size: var(--text-xs);
}
.file-transfer-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.file-transfer-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.file-transfer-status-slot {
  display: inline-grid;
  justify-items: end;
  align-items: center;
  flex-shrink: 0;
  max-width: 60%;
  font-variant-numeric: tabular-nums;
}
.file-transfer-message {
  flex: 1;
  max-width: none;
}
.file-transfer-status,
.file-transfer-done {
  grid-area: 1 / 1;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  white-space: nowrap;
  transition:
    opacity 200ms ease,
    transform 200ms ease;
}
.file-transfer-status {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.file-transfer-done {
  opacity: 0;
  transform: translateY(3px);
  color: var(--ui-text-highlighted);
}
.file-transfer-status-slot.is-done .file-transfer-status {
  opacity: 0;
  transform: translateY(-3px);
}
.file-transfer-status-slot.is-done .file-transfer-done {
  opacity: 1;
  transform: translateY(0);
}
.file-transfer-row > small {
  color: var(--ui-text-dimmed);
  font-size: var(--text-xs);
}
.file-transfer-bar {
  margin-top: 0.25rem;
}
.upload-failed .file-transfer-status {
  color: var(--ui-error);
}
</style>
