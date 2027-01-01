<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import CardElsewhere from '../canvas/CardElsewhere.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { vCardControl } from '../../composables/canvas/card-control'
import { useMicaCover } from '../../composables/canvas/mica'
import { useCardWindow } from '../../composables/document-focus'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'

// Why a card's terminal is not there to use, with the action that brings it back.
const { firstFrame } = defineProps<{
  state?: 'closed' | 'unavailable' | 'maximized' | 'loading'
  unavailableReason?: 'disconnected' | 'offline' | 'starting' | 'missing'
  /** Loading covers the terminal in the material: it has no frame to show yet. */
  firstFrame: boolean
  status: TerminalStatus
  preview: boolean
  canStartRuntime?: boolean
  startingRuntime?: boolean
}>()
const emit = defineEmits<{ cancelMaximized: []; reconnect: []; startRuntime: [] }>()
const { t } = useI18n()
// Vue advances transitions on the main window's frames, which stop while its tab is hidden.
const detached = useCardWindow() !== window
const loadingCover = useTemplateRef<HTMLElement>('loadingCover')
useMicaCover(loadingCover, () => firstFrame)
</script>

<template>
  <div v-if="state === 'closed'" class="terminal-closed" role="status">
    {{ t('terminal.closed') }}
  </div>
  <div v-else-if="state === 'unavailable'" class="terminal-unavailable">
    <template v-if="unavailableReason === 'starting' || startingRuntime">
      <UIcon name="i-lucide-loader-circle" class="size-6 motion-safe:animate-spin" />
      <strong>{{ t('app.startingRuntime') }}</strong>
    </template>
    <template v-else-if="unavailableReason === 'disconnected'">
      <UIcon name="i-lucide-unplug" class="size-7" />
      <strong>{{ t('terminal.connectionDisconnected') }}</strong>
    </template>
    <template v-else-if="unavailableReason === 'offline'">
      <UIcon name="i-lucide-terminal" class="size-7" />
      <strong>{{ t('app.runtimeOffline') }}</strong>
      <UButton
        v-if="canStartRuntime"
        v-card-control
        class="terminal-start-runtime"
        color="neutral"
        variant="soft"
        size="xs"
        icon="i-lucide-play"
        :loading="startingRuntime"
        :label="t('app.startRuntime')"
        @click.stop="emit('startRuntime')"
      />
    </template>
    <template v-else>
      <UIcon name="i-lucide-terminal" class="size-7" />
      <strong>{{ t('terminal.unavailable') }}</strong>
    </template>
  </div>
  <template v-else>
    <CardElsewhere
      v-if="state === 'maximized'"
      class="absolute inset-0"
      :inert="preview || undefined"
      :aria-hidden="preview || undefined"
      :busy="status.presentationCancelling"
      :disabled="status.status !== 'connected' || status.presentation?.lease === undefined"
      @reclaim="emit('cancelMaximized')"
    />
    <div
      v-if="status.status === 'disconnected'"
      v-card-control
      class="terminal-disconnected"
      :inert="preview || undefined"
      :aria-hidden="preview || undefined"
    >
      <span class="truncate">{{ status.error || t('terminal.connection.disconnected') }}</span>
      <UButton
        color="neutral"
        variant="link"
        size="xs"
        icon="i-lucide-refresh-cw"
        class="terminal-reconnect shrink-0"
        :label="t('terminal.connection.reconnect')"
        data-keep-focus
        @pointerdown.prevent
        @click.stop="emit('reconnect')"
      />
    </div>
  </template>
  <Transition name="terminal-loading" :css="!detached">
    <div
      v-if="state === 'loading'"
      ref="loadingCover"
      v-card-control
      class="terminal-loading"
      :class="{ 'terminal-loading-initial mica': firstFrame }"
      role="status"
    >
      <span class="terminal-loading-label">
        <UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />
        {{
          status.retryAttempt
            ? t('terminal.connection.reconnecting', { attempt: status.retryAttempt })
            : status.linkDoubt
              ? t('terminal.connection.interrupted')
              : t('common.loading')
        }}
      </span>
    </div>
  </Transition>
</template>

<style scoped>
.terminal-closed,
.terminal-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* Full-size covers own the card's bottom curve, so they stay rounded without its clip. */
  border-bottom-left-radius: calc(var(--card-radius, calc(var(--ui-radius) * 2)) - 1px);
  border-bottom-right-radius: calc(var(--card-radius, calc(var(--ui-radius) * 2)) - 1px);
}
.terminal-closed {
  background: var(--scrim);
  color: var(--ui-text-muted);
  font-size: var(--text-sm);
  pointer-events: none;
}
.terminal-unavailable {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  height: 100%;
  padding: 1.25rem;
  color: var(--ui-text-dimmed);
  text-align: center;
}
.terminal-unavailable strong {
  color: var(--ui-text-muted);
  font-size: var(--text-sm);
  font-weight: 500;
}
.terminal-disconnected {
  position: absolute;
  inset: auto 0 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-top: 1px solid color-mix(in oklab, var(--ui-error) 25%, transparent);
  background: color-mix(in oklab, var(--ui-error) 10%, var(--ui-bg-elevated));
  color: var(--ui-error);
  font-size: var(--text-xs);
  /* The strip owns the card's bottom curve, so it stays rounded without the card's clip. */
  border-bottom-left-radius: calc(var(--card-radius, calc(var(--ui-radius) * 2)) - 1px);
  border-bottom-right-radius: calc(var(--card-radius, calc(var(--ui-radius) * 2)) - 1px);
}
.terminal-loading {
  color: var(--ui-text-toned);
  font-size: var(--text-xs);
}
.terminal-loading:not(.mica) {
  background: var(--scrim);
}
/* Without a settled frame a terminal is covered by the same material as during a resize, so the
   two read as one cover. A load that is quick shows no label at all. */
.terminal-loading-initial {
  z-index: 12;
}
.terminal-loading-label {
  display: inline-flex;
  align-items: center;
  gap: 0.75rem;
}
.terminal-loading-initial .terminal-loading-label {
  animation: terminal-loading-label 160ms ease-out 400ms both;
}
@keyframes terminal-loading-label {
  from {
    opacity: 0;
  }
}
.terminal-loading-leave-active {
  pointer-events: none;
  transition: opacity var(--duration) ease-out;
}
.terminal-loading-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .terminal-loading-leave-active {
    transition: none;
  }
}
</style>
