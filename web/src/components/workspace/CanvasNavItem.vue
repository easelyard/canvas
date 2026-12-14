<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { useTimeoutFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import WindowTitle from './WindowTitle.vue'
import StatusDot from '../StatusDot.vue'
import ConnectionHealth from './ConnectionHealth.vue'
import { paneName, statusColor, statusLabel } from '../../utils/status'
import { windowLabel } from '../../utils/workspace/window-title'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import {
  needsAttention,
  type CanvasIndicator,
  type ConnectionSummary,
} from '../../utils/workspace/canvas-status'
import type { CanvasAgent } from '../../utils/workspace/canvas-agents'
import type { WindowTarget } from '../../utils/workspace/completion-focus'

defineOptions({ inheritAttrs: false })
// One sidebar row: a counted item whose status dot lists its agents when it has any, or a
// connection whose health glyphs read its runtimes' work.
const props = defineProps<{
  name: string
  icon: string
  active?: boolean
  indicator?: CanvasIndicator
  /** A connection's health, shared with every surface that names it. */
  health?: ConnectionSummary
  /** A short service detail shown beneath this Runtime row's name. */
  subtitle?: string
  /** What the indicator says, when it is not its status. */
  detail?: string
  fresh?: boolean
  agents(): CanvasAgent[]
  actionsAvailable?: boolean
  open?: boolean
}>()
const emit = defineEmits<{
  select: []
  'update:open': [open: boolean]
  go: [target: WindowTarget]
}>()
const { t, n } = useI18n()
const detail = computed(
  () => props.detail ?? (props.indicator?.status ? statusLabel(props.indicator.status) : undefined),
)
/** The row's accessible name and the drawer's word; the glyphs themselves stay silent there. */
const healthWord = computed(() => {
  const summary = props.health
  if (!summary) return ''
  if (summary.state === 'online') return statusLabel(summary.status ?? 'unknown')
  if (summary.state === 'partial')
    return t('app.connectionPartial', { online: summary.online, total: summary.total })
  if (summary.state === 'failed') return t('app.connectionFailed')
  if (summary.state === 'offline') return t('app.connectionOffline')
  if (summary.state === 'connecting') return t('app.checkingConnection')
  return t('app.connectionUnconfigured')
})
const label = computed(() =>
  props.health
    ? t('canvasUi.connectionStatus', {
        name: props.name,
        count: n(props.health.windows),
        status: healthWord.value,
      })
    : detail.value
      ? t('canvasUi.canvasStatus', { name: props.name, status: detail.value })
      : props.name,
)
const count = computed(() => props.health?.windows ?? props.indicator?.count ?? 0)
const triggerButton = ref<{ $el: HTMLElement }>(),
  trigger = computed(() => triggerButton.value?.$el),
  panel = ref<HTMLElement>(),
  pinned = ref(false)
const open = computed({ get: () => !!props.open, set: (value) => emit('update:open', value) })
const panelId = useId()
/** A row without windows shows the dot of a window that reports nothing. */
const status = computed(() => props.indicator?.status ?? 'unknown')
const currentAgents = computed(() => props.agents()),
  openedKeys = shallowRef<string[]>([])
// Live labels/status remain reactive, but a row cannot move under an active
// pointer or keyboard focus. Reopening adopts the latest requested sort order.
watch(
  () => (open.value ? currentAgents.value : undefined),
  (current) => {
    if (!current) {
      openedKeys.value = []
      pinned.value = false
      return
    }
    const present = new Set(current.map((agent) => agent.key)),
      known = new Set(openedKeys.value)
    openedKeys.value = [
      ...openedKeys.value.filter((key) => present.has(key)),
      ...current.filter((agent) => !known.has(agent.key)).map((agent) => agent.key),
    ]
  },
  { immediate: true },
)
const listed = computed(() => {
  if (!open.value) return currentAgents.value
  const current = new Map(currentAgents.value.map((agent) => [agent.key, agent]))
  return openedKeys.value.flatMap((key) => current.get(key) || [])
})
const dismiss = usePointerDismiss(open, trigger)
const { start: leave, stop: stopLeave } = useTimeoutFn(
  () => {
    if (
      !pinned.value &&
      !panel.value?.contains(document.activeElement) &&
      document.activeElement !== trigger.value
    )
      open.value = false
  },
  120,
  { immediate: false },
)
function enter(event?: PointerEvent) {
  if (event?.pointerType === 'touch') return
  stopLeave()
  open.value = true
}
function close() {
  stopLeave()
  open.value = false
}
function focusFirst() {
  const target =
    panel.value?.querySelector<HTMLButtonElement>('button:not(:disabled)') || panel.value
  target?.focus({ preventScroll: true })
}
function toggle(event: MouseEvent) {
  stopLeave()
  pinned.value = !pinned.value
  open.value = pinned.value
  // A hover-open panel is already mounted. Newly opened panels use native autofocus.
  if (pinned.value && event.detail === 0) focusFirst()
}
function go(agent: CanvasAgent) {
  if (!agent.available || props.actionsAvailable === false) return
  close()
  emit('go', {
    runtimeId: agent.runtimeId,
    windowId: agent.windowId,
    paneId: agent.pane.id,
  })
}
watch(
  () => currentAgents.value.length,
  (count) => {
    if (!count) close()
  },
)
const content = computed(() => ({
  'aria-label': t('canvasUi.agentsInCanvas', { name: props.name }),
  side: 'right' as const,
  align: 'start' as const,
  sideOffset: 8,
  collisionPadding: 8,
  prioritizePosition: true,
  onPointerenter: enter,
  onPointerleave: () => leave(),
  onOpenAutoFocus: (event: Event) => {
    event.preventDefault()
    if (pinned.value) focusFirst()
  },
  ...dismiss,
  onInteractOutside: (event: Event) => {
    dismiss.onInteractOutside(event)
    if (event.target instanceof Node && trigger.value?.contains(event.target))
      event.preventDefault()
  },
  onEscapeKeyDown: (event: Event) => {
    event.preventDefault()
    close()
    trigger.value?.focus({ preventScroll: true })
  },
}))
</script>

<template>
  <div class="canvas-nav-row relative">
    <UButton
      color="neutral"
      variant="ghost"
      class="nav-item"
      :class="{ active }"
      :aria-current="active ? 'page' : undefined"
      :aria-label="label"
      :title="label"
      v-bind="$attrs"
      @click="emit('select')"
    >
      <UIcon :name="icon" class="size-[16px] shrink-0" />
      <span class="canvas-nav-label">
        <span class="canvas-nav-name">
          <span>{{ name }}</span>
          <small v-if="count > 0" class="canvas-nav-count">{{ n(count) }}</small>
          <small v-if="health && health.state !== 'online'" class="canvas-nav-health">
            {{ healthWord }}
          </small>
        </span>
        <small v-if="subtitle" class="canvas-nav-subtitle">{{ subtitle }}</small>
      </span>
      <span v-if="health && !currentAgents.length" class="canvas-nav-status col-start-3">
        <ConnectionHealth :summary="health" :fresh="fresh" decorative />
      </span>
      <span
        v-else-if="!health && indicator && !currentAgents.length"
        class="canvas-nav-status col-start-3"
      >
        <StatusDot :status="status" :pulse="fresh && needsAttention(status)" decorative />
      </span>
    </UButton>
    <UButton
      v-if="currentAgents.length && (indicator || health)"
      ref="triggerButton"
      color="neutral"
      variant="ghost"
      class="canvas-nav-status canvas-agent-trigger absolute inset-y-0 right-0 w-(--sidebar-rail) justify-center p-0"
      :active="open"
      aria-haspopup="dialog"
      data-no-reorder
      :aria-label="t('canvasUi.agentsInCanvas', { name })"
      :aria-expanded="open"
      :aria-controls="panelId"
      @pointerenter="enter"
      @pointerleave="leave()"
      @click.stop="toggle"
      @keydown.esc.stop.prevent="close"
    >
      <ConnectionHealth v-if="health" :summary="health" :fresh="fresh" decorative />
      <StatusDot v-else :status="status" :pulse="fresh && needsAttention(status)" decorative />
    </UButton>
    <UPopover
      v-model:open="open"
      :modal="false"
      :reference="trigger"
      :content="content"
      :ui="{
        content:
          'canvas-agent-popover w-[320px] max-w-[calc(var(--ui-viewport-width)-16px)] max-h-[min(420px,var(--reka-popover-content-available-height))] overflow-y-auto',
      }"
    >
      <template #content>
        <div :id="panelId" ref="panel" class="canvas-agents-panel p-1 outline-none" tabindex="-1">
          <div class="flex items-baseline justify-between px-2 py-1.5 text-sm">
            <span>{{ t('canvasUi.agents') }}</span>
            <span class="text-xs text-muted tabular-nums">{{ n(listed.length) }}</span>
          </div>
          <UButton
            v-for="agent in listed"
            :key="agent.key"
            color="neutral"
            variant="ghost"
            block
            class="canvas-agent-row justify-start gap-2 p-2 text-left font-normal"
            :data-agent-id="agent.key"
            :data-window-id="agent.windowId"
            :disabled="!agent.available || actionsAvailable === false"
            :title="[agent.context, windowLabel(agent.window, agent.pane.id)].join('\n')"
            @click="go(agent)"
          >
            <StatusDot
              :status="agent.status"
              :pulse="fresh && agent.available && needsAttention(agent.status)"
              decorative
            />
            <span class="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
              <span class="truncate text-sm font-medium">
                {{ agent.pane.agent || paneName(agent.pane) }}
              </span>
              <WindowTitle :window="agent.window" :pane-id="agent.pane.id" />
              <span class="truncate text-muted">{{ agent.context }}</span>
            </span>
            <span class="flex-none text-xs" :style="{ color: statusColor(agent.status) }">
              {{ agent.available ? statusLabel(agent.status) : t('canvasUi.agentUnavailable') }}
            </span>
          </UButton>
        </div>
      </template>
    </UPopover>
  </div>
</template>
