<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import { useCardWindow } from '../../composables/document-focus'
import { useCardMenu } from '../../composables/canvas/card-menu'
import { useI18n } from 'vue-i18n'
import { computed, ref, useId, useTemplateRef } from 'vue'
import { useEventListener, useTimeoutFn } from '@vueuse/core'
import UBadge from '@nuxt/ui/components/Badge.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import { paneLabel, paneName, statusColor, statusLabel } from '../../utils/status'
import { needsAttention } from '../../utils/workspace/canvas-status'
import StatusDot from '../StatusDot.vue'
import type { PaneSnapshot, ProgramStatus } from '../../api/types'

const { t } = useI18n()
const { document } = useCardWindow()
const { connection, available, unavailableReason, status, fresh, masked } = defineProps<{
  panes: PaneSnapshot[]
  status: ProgramStatus
  available: boolean
  unavailableReason?: 'disconnected' | 'offline' | 'starting' | 'missing'
  connection: 'connecting' | 'connected' | 'disconnected' | 'closed'
  error?: string
  readOnly?: boolean
  fresh?: boolean
  /** A quieted terminal shows as not reported; its details still say what is really happening. */
  masked?: boolean
}>()
const triggerButton = useTemplateRef<{ $el: HTMLElement }>('triggerButton')
const trigger = computed(() => triggerButton.value?.$el)
const panel = useTemplateRef<HTMLElement>('panel')
// One card surface at a time: its own capture listener closes it, as the shared menu's does.
const open = useCardMenu()
const pinned = ref(false)
const panelId = useId()
const summary = computed(() =>
  connection === 'closed'
    ? t('terminal.closed')
    : !available
      ? unavailableReason === 'starting'
        ? t('app.startingRuntime')
        : unavailableReason === 'disconnected'
          ? t('terminal.connectionDisconnected')
          : unavailableReason === 'offline'
            ? t('app.runtimeOffline')
            : t('terminal.unavailable')
      : connection === 'connecting'
        ? t('terminal.connection.connecting')
        : connection === 'disconnected'
          ? t('terminal.connection.disconnected')
          : statusLabel(status),
)
const live = computed(() => !!fresh && available && connection === 'connected')
/** What the header's dot says: quieted terminals report nothing, whatever they are doing. */
const dotStatus = computed(() => (masked ? 'unknown' : status))

function contains(target: EventTarget | null) {
  return (
    target instanceof Node &&
    (trigger.value?.contains(target) || panel.value?.parentElement?.contains(target))
  )
}
function close() {
  stopLeave()
  open.value = false
  pinned.value = false
}
function enter() {
  stopLeave()
  open.value = true
}
const { start: leave, stop: stopLeave } = useTimeoutFn(
  () => {
    if (!pinned.value && !contains(document.activeElement)) open.value = false
  },
  100,
  { immediate: false },
)
function toggle() {
  stopLeave()
  pinned.value = !pinned.value
  open.value = pinned.value
}
function blur(event: FocusEvent) {
  if (!contains(event.relatedTarget) && (event.relatedTarget || !pinned.value)) close()
}
function outside(event: Event) {
  if (!contains(event.target)) close()
}
function escape(event: KeyboardEvent) {
  if (pinned.value) {
    event.preventDefault()
    event.stopPropagation()
  }
  close()
}
function panelKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
    // Continue native tab order from the trigger, outside this read-only scope.
    trigger.value?.focus({ preventScroll: true })
    close()
    event.stopPropagation()
  }
}
const content = computed(() => ({
  'aria-label': t('terminal.windowStatus'),
  side: 'bottom' as const,
  align: 'start' as const,
  sideOffset: 6,
  collisionPadding: 8,
  onMouseenter: enter,
  onMouseleave: leave,
  onKeydownCapture: panelKeydown,
  onOpenAutoFocus: (event: Event) => event.preventDefault(),
  onCloseAutoFocus: (event: Event) => event.preventDefault(),
  onInteractOutside: (event: Event) => {
    if (contains(event.target)) event.preventDefault()
  },
  onEscapeKeyDown: escape,
}))
// Terminal gestures stop propagation; observe dismissal before those handlers.
useEventListener(
  computed(() => (open.value ? document : undefined)),
  ['pointerdown', 'wheel'],
  outside,
  { capture: true, passive: true },
)
</script>

<template>
  <UButton
    ref="triggerButton"
    v-card-control
    color="neutral"
    variant="ghost"
    size="md"
    square
    class="terminal-status-trigger justify-center"
    :active="open"
    active-color="primary"
    active-variant="soft"
    :data-connection-status="available ? connection : 'unavailable'"
    :aria-label="t('terminal.statusSummary', { status: summary })"
    :aria-expanded="open"
    :aria-controls="panelId"
    @mouseenter="enter"
    @mouseleave="leave"
    @focus="enter"
    @blur="blur"
    @click.stop="toggle"
    @keydown.esc.stop.prevent="close"
  >
    <span class="grid size-5 place-items-center">
      <StatusDot
        :status="dotStatus"
        :pulse="live && !masked && needsAttention(status)"
        decorative
      />
    </span>
  </UButton>
  <UPopover
    :open="open"
    :reference="trigger"
    :content="content"
    :ui="{
      content:
        'w-66 max-w-[calc(var(--ui-viewport-width)-1rem)] max-h-(--reka-popover-content-available-height) overflow-y-auto text-xs',
    }"
    @update:open="
      (value) => {
        if (!value) close()
      }
    "
  >
    <template #content>
      <div
        :id="panelId"
        ref="panel"
        role="region"
        :aria-label="t('terminal.windowStatus')"
        @pointerdown.stop
        @keydown.esc.stop.prevent="close"
      >
        <div class="p-3 not-last:pb-2">
          <div class="flex items-center gap-2">
            <StatusDot :status="status" :pulse="live && needsAttention(status)" decorative />
            <span class="flex-1">{{ summary }}</span>
            <UBadge
              v-if="readOnly && connection === 'connected'"
              color="neutral"
              variant="subtle"
              size="sm"
            >
              {{ t('terminal.readOnly') }}
            </UBadge>
          </div>
          <p v-if="error" class="mt-2 text-error [overflow-wrap:anywhere]">{{ error }}</p>
        </div>
        <div
          v-if="available && panes.length"
          class="pane-status-list border-t border-default pt-1 pb-1.5"
        >
          <div
            v-for="pane in panes"
            :key="pane.id"
            class="pane-status-row flex min-h-8 items-center gap-2 px-3 py-1.5"
            :class="{ 'bg-elevated/50': pane.active }"
            :style="{ '--program-color': statusColor(pane.status) }"
            :data-pane-id="pane.id"
            :data-program-status="pane.status"
            :title="paneLabel(pane)"
          >
            <StatusDot
              :status="pane.status"
              :pulse="live && needsAttention(pane.status)"
              decorative
            />
            <span class="min-w-0 flex-1 truncate">
              {{ paneName(pane) }}
              <span v-if="pane.agent && pane.agent !== pane.name" class="block truncate text-muted">
                {{ pane.agent }}
              </span>
            </span>
            <span
              class="flex-none"
              :class="pane.status === 'unknown' ? 'text-muted' : 'text-(--program-color)'"
            >
              {{ statusLabel(pane.status) }}
            </span>
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.terminal-mobile.card-focused .terminal-status-trigger {
  min-width: 2.75rem;
  min-height: 2.75rem;
}
</style>
