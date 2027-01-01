<script setup lang="ts">
import { computed, h, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import type { TerminalData } from '../../api/types'
import { keepWindow } from '../../composables/automation/actions'
import { useCanvasJumps } from '../../composables/canvas/canvas-jumps'
import { useMicaCover } from '../../composables/canvas/mica'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useCardWindow, useDocumentFocus } from '../../composables/document-focus'
import { setCaptureVisible } from '../../composables/terminal/capture'
import { useCapturedApp } from '../../composables/terminal/captured-app'
import { useMountedTerminal } from '../../composables/terminal/mounted-terminal'
import { recordingIcons, useRecordingControl } from '../../composables/terminal/recording-control'
import { useRequestedPane } from '../../composables/terminal/requested-pane'
import { useTerminalCover } from '../../composables/terminal/terminal-cover'
import { useTerminalMenu } from '../../composables/terminal/terminal-menu'
import { useTerminalPanels } from '../../composables/terminal/terminal-panels'
import { useTerminalSettings } from '../../composables/terminal/terminal-settings'
import { automations, windowAutomation } from '../../composables/terminal/window-automation'
import { lazySurface } from '../../utils/lazy-surface'
import { statusColor } from '../../utils/status'
import { terminalHeaderOrder, terminalHeaderTrailing } from '../../utils/terminal/terminal-header'
import { windowLabel } from '../../utils/workspace/window-title'
import AutomationBanner from '../automation/AutomationBanner.vue'
import CanvasCard from '../canvas/CanvasCard.vue'
import CardContent from '../canvas/CardContent.vue'
import ContentZoom from '../canvas/ContentZoom.vue'
import HeaderChip from '../canvas/HeaderChip.vue'
import WindowTitle from '../workspace/WindowTitle.vue'
import CapturedAppView from './CapturedAppView.vue'
import CaptureToolbar from './CaptureToolbar.vue'
import LiveDialog from './LiveDialog.vue'
import MobileKeyboard from './MobileKeyboard.vue'
import PaneContextMenu from './PaneContextMenu.vue'
import PaneIndicators from './PaneIndicators.vue'
import RecordButton from './RecordButton.vue'
import RecordingCapNotice from './RecordingCapNotice.vue'
import StopRecordingDialog from './StopRecordingDialog.vue'
import TerminalAssets, { loadTimeline } from './TerminalAssets.vue'
import TerminalDropDown from './TerminalDropDown.vue'
import TerminalNotices from './TerminalNotices.vue'
import TerminalSettingsDialog from './TerminalSettingsDialog.vue'
import TerminalState from './TerminalState.vue'
import '../../assets/css/terminal-grid.css'

const { data, id } = defineProps<{ id: string; data: TerminalData }>()
const { t } = useI18n()
const scene = useCanvasScene()
const editing = computed(() => !data.focus && scene.layout.editing.value)

// The editor stays out of the terminal bundle until it is opened, and loads with the shape its
// surface shows meanwhile: a slow chunk never holds it blank.
const loadComposer = () => import('./TerminalComposer.vue')
// The composer's frame is the drop-down's, so what it shows while it loads stands where it will.
const TerminalComposer = lazySurface(loadComposer, () =>
  h(
    TerminalDropDown,
    {
      storage: 'canvas:composer-height',
      label: t('terminal.composer.title'),
      mobile: data.mobile,
    },
    () =>
      h(
        'div',
        { class: 'flex items-start p-3' },
        h(USkeleton, { class: 'skeleton-raised h-4 w-2/3' }),
      ),
  ),
)

const hostContent = useTemplateRef<InstanceType<typeof CardContent>>('hostContent')
const host = computed(() => hostContent.value?.element)
const {
  effective: settings,
  overrides,
  zoom,
  touchMode,
  resetZoom,
} = useTerminalSettings(() => data.preferenceKey)
const settingsOpen = ref(false)
const mounted = useMountedTerminal(host, () => data, settings)
const { status, terminal, connected, closed, kept, elsewhere, touchKeyboard, app, appShowing } =
  mounted
const discovering = computed(
  () => !closed.value && !kept.value && !data.runtimeOffline && !scene.workspace.discovered,
)
const {
  covered,
  firstFrame,
  state,
  status: shownStatus,
  kept: shownKept,
} = useTerminalCover(mounted, () => data, discovering)
const paneShown = useRequestedPane(id, mounted)
const captured = useCapturedApp(data.terminalId, mounted, focusContent)
const panels = useTerminalPanels(() => data, mounted)
const { draft, unseen } = panels
const { jumps, jump } = useCanvasJumps(id, () => !data.focus && !data.mobile)
// Recording and streaming are built in, for every viewer: any card of a window that is there can
// record or stream it, and one control says which of the two, if either, runs now.
const recording = useRecordingControl(
  () => data,
  () => connected.value && data.available,
)
const { live } = recording
// The live dialog asks the control's one stop dialog to stop the stream, as every mode stops.
function stopLive() {
  live.dialog.value = false
  recording.stopOpen.value = true
}

const takeover = computed(() => windowAutomation(data.terminalId)?.takeover)
const takenOver = computed(() => !!takeover.value)
watchEffect((cleanup) => {
  if (!elsewhere.value || data.focus) return
  const id = data.terminalId
  scene.graph.elsewhere.add(id)
  cleanup(() => scene.graph.elsewhere.delete(id))
})

// A touch preview is inert. Offer its take-back action without first changing the terminal grid.
const reclaim = ref(false)
function openPreview() {
  if (takenOver.value || elsewhere.value) reclaim.value = true
  else scene.cards.maximize(id)
}
watch([takeover, () => status.value.presentation?.lease], () => (reclaim.value = false))
function takeBack() {
  reclaim.value = false
  if (takenOver.value) void keepWindow(data, true)
  else if (elsewhere.value) terminal.value?.cancelMaximized()
}
/** A quieted terminal keeps its real state for its own details; everything else reads unknown. */
const muted = computed(() => scene.workspace.muted(data.terminalId))
const mobilePreview = computed(() => data.mobile && !data.focus && !closed.value)
const canRecord = computed(() => !closed.value && !mobilePreview.value)
const canStart = computed(() => !mobilePreview.value && data.runtimeStatus === 'offline')
const startingRuntime = computed(
  () =>
    data.runtimeStatus === 'starting' ||
    (!!data.runtimeId && scene.workspace.startingRuntime(data.runtimeId)),
)
const unavailableReason = computed<'disconnected' | 'offline' | 'starting' | 'missing'>(() => {
  if (startingRuntime.value) return 'starting'
  if (data.runtimeStatus === 'disconnected') return 'disconnected'
  if (data.runtimeStatus === 'offline') return 'offline'
  return 'missing'
})

const composer = useTemplateRef<InstanceType<typeof TerminalComposer>>('composer')
const assetsPanel = useTemplateRef<InstanceType<typeof TerminalAssets>>('assetsPanel')
const appView = useTemplateRef<InstanceType<typeof CapturedAppView>>('appView')
const contentReady = computed(
  () =>
    !!terminal.value && !closed.value && paneShown.value && (!appShowing.value || !!appView.value),
)
// The content is what the card shows: the app, a panel dropped over the terminal, or the terminal.
function focusContent() {
  if (appShowing.value) appView.value?.focus()
  else if (panels.shown.value) (composer.value ?? assetsPanel.value)?.focus()
  else terminal.value?.focus()
}
// Vue advances transitions on the main window's frames, which stop while its tab is hidden.
const detached = useCardWindow() !== window
const { activeElement, windowFocused } = useDocumentFocus()
const inputFocused = computed(
  () =>
    !appShowing.value &&
    windowFocused.value &&
    !mobilePreview.value &&
    !elsewhere.value &&
    kept.value &&
    connected.value &&
    !status.value.readOnly &&
    !!activeElement.value?.matches('.terminal-desktop-input, .terminal-mobile-input') &&
    !!host.value?.contains(activeElement.value),
)
const frameStatus = computed(() =>
  muted.value || closed.value || data.runtimeOffline ? 'unknown' : data.status,
)
const transitionSurface = useTemplateRef<HTMLElement>('transitionSurface')
useMicaCover(transitionSurface, () => covered.value)
const resizeState = computed(() => {
  const { focusResize } = status.value
  if (data.focus && !focusResize) return 'pending'
  return data.focus && focusResize?.owned ? 'owned' : 'passive'
})
const label = computed(() => windowLabel(data, status.value.focusedPaneId))
function contentPointerDown(event: PointerEvent) {
  if (mobilePreview.value || closed.value) return
  if (panels.shown.value === 'composer') {
    event.preventDefault()
    event.stopPropagation()
    panels.close(true)
    return
  }
  panels.close()
  if (event.button === 2 || (data.mobile && event.pointerType === 'touch')) return
  terminal.value?.focus()
}
// If the runtime and channel both went down, a released takeover cannot reach this card.
watch(
  () => data.runtimeOffline && !connected.value,
  (offline) => {
    const id = data.terminalId
    if (offline && windowAutomation(id)?.takeover) automations.remove(id)
  },
  { immediate: true },
)
const composerLabel = computed(() =>
  draft.value ? t('terminal.composer.draft') : t('terminal.composer.title'),
)
const terminalMode = computed(() => scene.workspace.settings?.terminalTheme ?? 'dark')
const { shortcuts, attention, menu, keyboardLabel, toggleKeyboard } = useTerminalMenu(
  id,
  () => data,
  {
    mounted,
    panels,
    recording,
    jumps,
    zoom,
    resetZoom,
    takenOver,
    canRecord,
    composer,
    openSettings: () => (settingsOpen.value = true),
  },
)
// A touch on a header toggle leaves the on-screen keyboard as it is.
function keepKeyboard(event: PointerEvent) {
  if (data.mobile) event.preventDefault()
}
</script>

<template>
  <CanvasCard
    :id="id"
    kind="terminal"
    :data="data"
    :label="label"
    :layout-kind="app && 'app'"
    class="terminal-card"
    :class="[
      {
        'terminal-transition': covered,
        unavailable: !closed && !shownKept && !discovering,
        recorded: canRecord && recording.kind.value !== 'idle',
        'terminal-mobile': data.mobile,
        closed,
      },
      `program-${frameStatus}`,
    ]"
    :header-class="`terminal-header ${terminalMode}`"
    :actions="{
      items: menu,
      shortcuts,
      priority: terminalHeaderOrder,
      trailing: terminalHeaderTrailing,
      attention,
      disabled: !data.focus && (closed || takenOver || elsewhere),
      moreLabel: t('app.windowActions'),
      lazy: !closed && recording.kind.value === 'idle',
    }"
    :progress="data.progress"
    :preview="mobilePreview"
    :ready="contentReady"
    :focus-content="focusContent"
    :fixed="data.overview || elsewhere"
    :unresizable="takenOver || (!connected && !closed)"
    :data-terminal-theme="terminalMode"
    :data-runtime-id="data.runtimeId"
    :data-terminal-id="data.terminalId"
    :data-connection-status="
      closed
        ? 'closed'
        : shownKept
          ? shownStatus.status
          : discovering
            ? 'connecting'
            : 'unavailable'
    "
    :data-presentation="
      elsewhere || (!data.focus && scene.pip.holds(id))
        ? 'paused'
        : data.focus
          ? 'maximized'
          : 'normal'
    "
    :data-program-status="muted ? 'unknown' : data.status"
    :data-resize-state="resizeState"
    :data-content-mode="appShowing ? 'app' : 'terminal'"
    :data-input-focused="inputFocused"
    :style="{ '--program-color': statusColor(frameStatus) }"
    :aria-label="data.subtitle ? `${label} · ${data.subtitle}` : label || t('common.loading')"
    @preview-open="openPreview"
    @resize-start="terminal?.setResizing(true)"
    @resize-end="terminal?.setResizing(false)"
  >
    <template #header>
      <PaneIndicators
        :panes="data.panes"
        :status="data.status"
        :available="shownKept || discovering"
        :unavailable-reason="unavailableReason"
        :connection="closed ? 'closed' : discovering ? 'connecting' : shownStatus.status"
        :error="shownStatus.error"
        :read-only="shownStatus.readOnly"
        :fresh="data.statusFresh && !data.runtimeOffline"
        :masked="muted"
      />
      <span v-if="discovering && !data.name" class="terminal-name flex items-center">
        <USkeleton class="skeleton-raised h-3.5 w-24 max-w-full" />
      </span>
      <WindowTitle
        v-else
        class="terminal-name"
        :window="data"
        :pane-id="status.focusedPaneId"
        :description="data.subtitle"
      />
      <!-- What every viewer must know of the window now, in one place after its title. -->
      <span class="terminal-chips">
        <HeaderChip
          v-if="!closed && recording.input.value"
          class="recording-input"
          color="error"
          :icon="recordingIcons.input"
          :label="t('terminal.recording.input')"
          :compact="data.mobile"
        />
      </span>
    </template>
    <template v-for="item in jumps" :key="item.direction" #[item.direction]>
      <UButton
        :class="`card-${item.direction}-canvas`"
        :icon="item.direction === 'next' ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
        :disabled="!item.possible"
        :title="item.label"
        :aria-label="item.label"
        @click="jump(item.direction, $event)"
      />
    </template>
    <template #keyboard>
      <UButton
        class="terminal-keyboard"
        :disabled="takenOver"
        icon="i-lucide-keyboard"
        :title="keyboardLabel"
        :aria-label="keyboardLabel"
        :active="status.keyboardRequested"
        :aria-pressed="status.keyboardRequested"
        @pointerdown.prevent
        @click="toggleKeyboard"
      />
    </template>
    <template #composer>
      <UButton
        class="terminal-composer-toggle"
        icon="i-lucide-square-pen"
        :class="{ 'has-unseen': draft }"
        :title="composerLabel"
        :aria-label="composerLabel"
        :active="panels.shown.value === 'composer'"
        :aria-pressed="panels.shown.value === 'composer'"
        @pointerenter="loadComposer"
        @focus="loadComposer"
        @pointerdown="keepKeyboard"
        @click="panels.toggle('composer')"
      />
    </template>
    <template #assets>
      <UButton
        class="terminal-assets-toggle"
        icon="i-lucide-package"
        :class="{ 'has-unseen': unseen }"
        :title="t('assets.title')"
        :aria-label="t('assets.title')"
        :active="panels.shown.value === 'assets'"
        :aria-pressed="panels.shown.value === 'assets'"
        @pointerenter="loadTimeline"
        @focus="loadTimeline"
        @pointerdown="keepKeyboard"
        @click="panels.toggle('assets')"
      />
    </template>
    <template #record><RecordButton :control="recording" :mobile="data.mobile" /></template>
    <template #zoom>
      <ContentZoom
        v-model="zoom"
        :mobile="data.mobile"
        :disabled="!data.available"
        :label="t('terminal.zoom.title')"
        :reset="resetZoom"
        :reset-label="t('terminal.settings.restoreDefault')"
      />
    </template>
    <CaptureToolbar
      v-if="app"
      :key="app.id"
      :app="app"
      :showing="appShowing"
      :locked="!connected || closed || elsewhere"
      :trusted="captured.trusted.value"
      :touch="data.mobile && data.focus"
      :inert="mobilePreview || editing || undefined"
      @show="captured.show"
      @hide="captured.hide"
      @reload="captured.reload"
      @open="captured.open"
      @stopped="setCaptureVisible(data.terminalId, false)"
    />
    <div class="terminal-body">
      <CapturedAppView
        v-if="app"
        ref="appView"
        :app="app"
        :showing="appShowing"
        :trusted="captured.trusted.value"
        :mobile="data.mobile"
        :read-only="mobilePreview"
        :disabled="editing"
        @trust="captured.show"
      />
      <CardContent
        v-if="shownKept"
        ref="hostContent"
        class="terminal-host"
        :class="{
          'terminal-paused': elsewhere,
          'terminal-drop-target': status.draggingFile,
        }"
        :tabindex="null"
        :read-only="mobilePreview"
        :disabled="closed || appShowing"
        @pointerdown.capture="contentPointerDown"
      >
        <div ref="transitionSurface" class="terminal-transition-surface mica" aria-hidden="true" />
      </CardContent>
      <Transition name="terminal-composer" :css="!detached">
        <TerminalAssets
          v-if="panels.shown.value === 'assets'"
          ref="assetsPanel"
          :window="{ runtimeId: data.runtimeId, terminalId: data.terminalId }"
          :mobile="data.mobile"
          :requested="panels.requestedAsset.value"
          @close="panels.close(true)"
        />
      </Transition>
      <Transition name="terminal-composer" :css="!detached">
        <TerminalComposer
          v-if="panels.shown.value === 'composer'"
          ref="composer"
          :target="{ terminalId: data.terminalId }"
          :terminal="terminal"
          :status="status"
          :can-send="connected && !status.readOnly && data.available"
          :mobile="data.mobile"
          :touch-keyboard="touchKeyboard"
          :read-only="takenOver"
          @close="panels.close(true)"
        />
      </Transition>
      <PaneContextMenu
        v-if="
          terminal &&
          host &&
          connected &&
          kept &&
          !appShowing &&
          !mobilePreview &&
          !closed &&
          !elsewhere &&
          !status.transitioning
        "
        :terminal-id="data.terminalId"
        :host="host"
        :terminal="terminal"
      />
      <TerminalSettingsDialog
        v-if="settingsOpen"
        v-model="overrides"
        :open="settingsOpen"
        @close="settingsOpen = false"
      />
      <RecordingCapNotice
        v-if="!closed && !mobilePreview && recording.nearCap.value"
        @unlimited="recording.unlimited"
      />
      <StopRecordingDialog v-if="recording.stopOpen.value" :control="recording" />
      <LiveDialog v-if="live.dialog.value" :control="live" @stop="stopLive" />
      <AutomationBanner v-if="!closed" :terminal="data" :read-only="mobilePreview" />
      <TerminalNotices
        :status="status"
        :preview="mobilePreview"
        @cancel-upload="terminal?.cancelUpload()"
        @retry-upload="terminal?.retryUpload()"
        @skip-upload="terminal?.skipUpload()"
      />
      <TerminalState
        :state="state"
        :unavailable-reason="unavailableReason"
        :first-frame="firstFrame"
        :status="shownStatus"
        :preview="mobilePreview"
        :can-start-runtime="canStart"
        :starting-runtime="startingRuntime"
        @cancel-maximized="terminal?.cancelMaximized()"
        @reconnect="terminal?.reconnect()"
        @start-runtime="data.runtimeId && scene.workspace.startRuntime(data.runtimeId)"
      />
    </div>
    <MobileKeyboard
      v-if="touchKeyboard && !appShowing"
      v-model:touch-mode="touchMode"
      :terminal="terminal"
      :status="status"
      :disabled="!data.available || !connected || elsewhere || takenOver"
      @composer="panels.show('composer')"
    />
  </CanvasCard>
  <USlideover
    v-if="reclaim && mobilePreview"
    v-model:open="reclaim"
    side="bottom"
    :title="label"
    :description="
      takeover ? t('automation.controlling', { name: takeover.name }) : t('terminal.maximized')
    "
    :ui="{
      content: 'rounded-t-xl',
      title: 'truncate',
      description: 'break-words',
      wrapper: 'min-w-0 pe-8',
    }"
  >
    <template #footer>
      <UButton
        block
        size="lg"
        color="neutral"
        variant="outline"
        :disabled="!connected"
        :label="t('automation.takeBack')"
        @click="takeBack"
      />
    </template>
  </USlideover>
</template>

<!-- Unscoped: the card and its header are CanvasCard's elements. -->
<style>
.terminal-card {
  --frame-rest: color-mix(in srgb, var(--program-color) 70%, var(--frame-edge));
  --card-frame: var(--frame-rest);
  background: var(--terminal-bg);
}
@media (hover: hover) {
  .terminal-card:hover {
    --frame-rest: var(--program-color);
  }
}
.terminal-card.card-focused {
  --frame-rest: color-mix(in srgb, var(--program-color) 82%, var(--frame-contrast));
}
.terminal-card.program-unknown:hover {
  --frame-rest: var(--ui-color-neutral-500);
}
.terminal-card.program-unknown.card-focused {
  --frame-rest: var(--ui-text-muted);
}
.terminal-card.card-active {
  --frame-rest: color-mix(in srgb, var(--program-color) 60%, var(--frame-contrast));
}
.terminal-card.card-active.program-unknown {
  --frame-rest: var(--ui-text-toned);
}
.terminal-card.unavailable {
  --card-frame-style: dashed;
  opacity: 0.65;
}
/* The header has a theme of its own, which would bring that theme's primary colour. */
.terminal-card .terminal-header {
  --ui-primary: var(--program-color);
  gap: 0.25rem;
  color: var(--ui-text);
  background: var(--ui-bg-elevated);
  user-select: none;
}
.terminal-card.card-active .terminal-header {
  --terminal-tint: var(--terminal-active-tint);
}
.terminal-card:is(.card-active, :not(.program-unknown)) .terminal-header {
  background: color-mix(in srgb, var(--program-color) var(--terminal-tint), var(--ui-bg-elevated));
}
</style>

<style scoped>
.terminal-name {
  flex: 1;
  color: var(--ui-text);
  font-size: var(--text-xs);
  font-weight: 500;
}
.card-active .terminal-name {
  color: var(--ui-text-highlighted);
  --window-title-color: var(--ui-text-toned);
}
.card-focused .terminal-name {
  font-size: var(--text-sm);
}
.terminal-mobile.card-focused .terminal-name {
  height: 2.75rem;
  font-size: var(--text-base);
}
/* The chips give way before the title does, and neither reaches the actions beside them. */
.terminal-chips {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  max-width: 50%;
}
.terminal-chips:empty {
  display: none;
}
.terminal-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: clip;
}
.terminal-host {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: clip;
  isolation: isolate;
}
.terminal-host[data-content-active='true'] {
  cursor: text;
}
.terminal-mobile .terminal-host {
  touch-action: none;
}
.terminal-mobile:not(.card-focused) .terminal-host {
  cursor: default;
  user-select: none;
  -webkit-user-select: none;
}
.terminal-mobile:not(.card-focused) .terminal-host :deep(.terminal-surface) {
  pointer-events: none;
}
.terminal-host.terminal-paused {
  visibility: hidden;
  pointer-events: none;
}
.terminal-drop-target {
  outline: 1px solid var(--ui-primary);
  outline-offset: -3px;
  background: color-mix(in srgb, var(--ui-primary) 3%, transparent);
}
.terminal-composer-enter-active,
.terminal-composer-leave-active {
  transition:
    transform var(--duration) ease-out,
    opacity var(--duration) ease-out;
}
.terminal-composer-enter-from,
.terminal-composer-leave-to {
  transform: translateY(-100%);
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .terminal-composer-enter-active,
  .terminal-composer-leave-active {
    transition: none;
  }
}
.terminal-transition-surface {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  visibility: hidden;
  opacity: 0;
  transition:
    opacity var(--duration) ease-out,
    visibility 0s var(--duration);
}
.terminal-transition .terminal-transition-surface {
  visibility: visible;
  opacity: 1;
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .terminal-transition-surface {
    transition: none;
  }
}
.terminal-transition .terminal-host :deep(.terminal-grid) {
  opacity: 0;
  pointer-events: none;
}
.terminal-card:not(.card-active) .terminal-host :deep(.terminal-grid) {
  cursor: inherit;
}
</style>
