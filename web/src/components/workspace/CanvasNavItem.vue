<script setup lang="ts">
import { computed, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useTimeoutFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import WindowTitle from './WindowTitle.vue'
import StatusDot from '../StatusDot.vue'
import { paneName, statusColor, statusLabel } from '../../utils/status'
import { windowLabel } from '../../utils/workspace/window-title'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { useShellStore } from '../../stores/shell'
import {
  needsAttention,
  type CanvasIndicator,
  type RuntimeUnavailable,
} from '../../utils/workspace/canvas-status'
import type { CanvasAgent } from '../../utils/workspace/canvas-agents'
import type { WindowTarget } from '../../utils/workspace/completion-focus'

defineOptions({ inheritAttrs: false })
// One sidebar row: a counted item whose status dot lists its agents when it has any, or an
// unavailable item whose dashed indicator explains why.
const {
  detail: givenDetail,
  indicator,
  unavailable,
  name,
  agents,
  actionsAvailable,
} = defineProps<{
  name: string
  icon: string
  active?: boolean
  indicator?: CanvasIndicator
  /** What the indicator says, when it is not its status. */
  detail?: string
  unavailable?: RuntimeUnavailable
  fresh?: boolean
  agents?(): CanvasAgent[]
  actionsAvailable?: boolean
}>()
const emit = defineEmits<{
  select: []
  go: [target: WindowTarget]
}>()
const { t, n } = useI18n()
const detail = computed(
  () => givenDetail ?? (indicator?.status ? statusLabel(indicator.status) : unavailable?.text),
)
const label = computed(() =>
  detail.value ? t('canvasUi.canvasStatus', { name: name, status: detail.value }) : name,
)
const triggerButton = useTemplateRef<{ $el: HTMLElement }>('triggerButton'),
  trigger = computed(() => triggerButton.value?.$el),
  panel = ref<HTMLElement>(),
  pinned = ref(false)
const panelId = useId()
const open = useShellStore().menuModel(panelId)
/** A row without windows shows the dot of a window that reports nothing. */
const status = computed(() => indicator?.status ?? 'unknown')
const currentAgents = computed(() => agents?.() ?? []),
  openedKeys = shallowRef<string[]>([])
// Live labels/status remain reactive, but a row cannot move under an active
// pointer or keyboard focus. Reopening adopts the latest requested sort order.
watch(
  () => (open.value ? currentAgents.value : undefined),
  (current) => {
    if (!current?.length) {
      if (current) close()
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
  if (!agent.available || actionsAvailable === false) return
  close()
  emit('go', { terminalId: agent.terminalId, paneId: agent.pane.id })
}
const content = computed(() => ({
  'aria-label': t('canvasUi.agentsInCanvas', { name: name }),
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
      <UIcon :name="icon" class="size-4 shrink-0" />
      <span class="canvas-nav-name">
        <span>{{ name }}</span>
        <small v-if="indicator && indicator.count > 0" class="canvas-nav-count">
          {{ n(indicator.count) }}
        </small>
      </span>
      <span
        v-if="unavailable !== undefined"
        class="canvas-nav-status canvas-nav-unavailable col-start-3 text-dimmed"
        :title="unavailable.text"
      >
        <UIcon
          v-if="unavailable.state === 'connecting' || unavailable.state === 'starting'"
          name="i-lucide-loader-circle"
          class="size-3 motion-safe:animate-spin"
        />
        <UIcon
          v-else-if="unavailable.state === 'disconnected'"
          name="i-lucide-unplug"
          class="size-3"
        />
        <UIcon v-else name="i-lucide-circle-dashed" class="size-3" />
      </span>
      <span v-else-if="indicator && !currentAgents.length" class="canvas-nav-status col-start-3">
        <StatusDot :status="status" :pulse="fresh && needsAttention(status)" decorative />
      </span>
    </UButton>
    <UButton
      v-if="indicator && currentAgents.length"
      ref="triggerButton"
      color="neutral"
      variant="ghost"
      class="canvas-nav-status canvas-agent-trigger absolute inset-y-0 right-0 w-(--sidebar-rail) justify-center p-0 aria-expanded:bg-inverted/10"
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
      <StatusDot :status="status" :pulse="fresh && needsAttention(status)" decorative />
    </UButton>
    <UPopover
      v-if="agents"
      v-model:open="open"
      :modal="false"
      :reference="trigger"
      :content="content"
      :ui="{
        content:
          'canvas-agent-popover w-80 max-w-[calc(var(--ui-viewport-width)-1rem)] max-h-[min(26.25rem,var(--reka-popover-content-available-height))] overflow-y-auto',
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
            :data-terminal-id="agent.terminalId"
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

<style scoped>
/* An icon, the name and the status, in the columns of the sidebar. */
.nav-item {
  display: grid;
  grid-template-columns: var(--sidebar-rail) minmax(0, 1fr) var(--sidebar-rail);
  align-items: center;
  column-gap: var(--sidebar-gap);
  width: 100%;
  height: var(--sidebar-row);
  padding-inline: 0;
  border-radius: calc(var(--ui-radius) * 1.5);
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
  text-align: left;
}
.sidebar-open .nav-item {
  font-size: var(--text-base);
}
.nav-item > :first-child {
  justify-self: center;
}
.nav-item:hover {
  background: color-mix(in oklab, var(--ui-bg-inverted) 10%, transparent);
  color: var(--ui-text-toned);
}
.nav-item.active {
  background: color-mix(in srgb, var(--ui-primary) 6%, transparent);
  color: var(--ui-primary);
}
.canvas-nav-name {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  line-height: 1.4;
}
/* Center labels by cap height, independent of each font's ascent and descent.
   Padding keeps descenders and CJK glyphs inside ellipsis clipping. */
.canvas-nav-name > * {
  padding-block: 0.3em;
  text-box: trim-both cap alphabetic;
}
.canvas-nav-name > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Chromium puts a baseline on a whole pixel, so the smaller count, centred on its own, landed a
   pixel above the icon's centre. The same box with its padding shifted down by 0.05em does not. */
.canvas-nav-name > .canvas-nav-count {
  flex: none;
  padding-block: 0.35em 0.25em;
  color: var(--ui-text-dimmed);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.canvas-nav-status {
  display: flex;
  justify-content: center;
  align-items: center;
}
</style>
