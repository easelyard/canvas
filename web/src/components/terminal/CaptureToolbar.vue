<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { captureToolbarHeight } from '../../../../shared/capture'
import { write } from '../../api/api'
import { vCardControl } from '../../composables/canvas/card-control'
import { useSubmit } from '../../composables/submit'
import type { CapturedApp } from '../../composables/terminal/capture'

// Names the app a window's program serves, switches between the two, opens it apart or stops it.
const { app, showing, locked, trusted } = defineProps<{
  app: CapturedApp
  /** The app is what the card shows now. */
  showing: boolean
  /** The card cannot switch between its terminal and its app. */
  locked: boolean
  /** The user has trusted the app, so its frame may be shown or reloaded. */
  trusted: boolean
  /** The buttons are full touch targets. */
  touch: boolean
}>()
const emit = defineEmits<{ show: []; hide: []; reload: []; open: []; stopped: [] }>()
const { t } = useI18n()
const { busy, error, run } = useSubmit()
async function stop() {
  if (await run(() => write(`/api/captured-apps/${app.id}/stop`, 'POST', {}))) emit('stopped')
}
const actions = computed(() => [
  {
    label: t('terminal.capture.reload'),
    icon: 'i-lucide-refresh-cw',
    disabled: !showing || !trusted,
    onClick: () => emit('reload'),
  },
  showing
    ? {
        label: t('terminal.capture.terminal'),
        icon: 'i-lucide-terminal',
        disabled: locked,
        onClick: () => emit('hide'),
      }
    : {
        label: t('terminal.capture.app'),
        icon: 'i-lucide-globe',
        disabled: locked,
        onClick: () => emit('show'),
      },
  {
    label: t('terminal.capture.open'),
    icon: 'i-lucide-external-link',
    onClick: () => emit('open'),
  },
  {
    label: t('terminal.capture.stop'),
    icon: 'i-lucide-square',
    loading: busy.value,
    disabled: busy.value,
    onClick: stop,
  },
])
</script>

<template>
  <div
    v-card-control
    class="capture-toolbar"
    :class="{ touch }"
    :style="{ '--capture-toolbar-height': touch ? '2.75rem' : `${captureToolbarHeight}px` }"
  >
    <span
      class="capture-title"
      :class="{ 'capture-error': error }"
      :role="error ? 'alert' : undefined"
      :title="error || app.title"
    >
      {{ error || app.title }}
    </span>
    <UButton
      v-for="(action, index) in actions"
      :key="index"
      v-bind="action"
      color="neutral"
      variant="ghost"
      :size="touch ? 'sm' : 'xs'"
      :ui="{
        base: 'capture-action',
        label: 'capture-action-label',
        leadingIcon: 'capture-action-icon',
      }"
      :title="action.label"
      :aria-label="action.label"
    />
  </div>
</template>

<style scoped>
.capture-toolbar {
  container: capture-toolbar / inline-size;
  flex: 0 0 var(--capture-toolbar-height);
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0 0.5rem;
  background: var(--ui-bg-elevated);
  color: var(--ui-text);
  font-size: var(--text-sm);
}
.capture-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.capture-error {
  color: var(--ui-error);
}
.capture-toolbar :deep(.capture-action) {
  flex: none;
  white-space: nowrap;
}
.capture-toolbar.touch :deep(.capture-action) {
  min-width: 2.75rem;
  min-height: 2.75rem;
  justify-content: center;
}
@container capture-toolbar (width > 30rem) {
  .capture-toolbar :deep(.capture-action-icon:not(.animate-spin)) {
    display: none;
  }
}
@container capture-toolbar (width <= 30rem) {
  .capture-toolbar :deep(.capture-action-label) {
    display: none;
  }
}
</style>
