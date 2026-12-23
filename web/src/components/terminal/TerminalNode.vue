<script setup lang="ts">
import { removeAutomation, windowAutomation } from '../../composables/terminal/window-automation'
import { vCardControl } from '../../composables/canvas/card-control'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, ref, watch } from 'vue'
import UButton from '@nuxt/ui/components/Button.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UploadProgress from '../UploadProgress.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import TerminalAssets, { loadTimeline } from './TerminalAssets.vue'
import TerminalDropDown from './TerminalDropDown.vue'
import { lazySurface } from '../../utils/lazy-surface'
import CanvasCard from '../canvas/CanvasCard.vue'
import { useMicaCover } from '../../composables/canvas/mica'
import WindowTitle from '../workspace/WindowTitle.vue'
import { windowLabel } from '../../utils/workspace/window-title'
import PaneIndicators from './PaneIndicators.vue'
import { useDnd } from '../../composables/workspace/dnd'
import MobileKeyboard from './MobileKeyboard.vue'
import { statusColor } from '../../utils/status'
import { setCaptureVisible } from '../../composables/terminal/capture'
import { useCanvasJumps } from '../../composables/canvas/canvas-jumps'
import { useTerminalPanels } from '../../composables/terminal/terminal-panels'
import { useCapturedApp } from '../../composables/terminal/captured-app'
import CaptureToolbar from './CaptureToolbar.vue'
import CapturedAppView from './CapturedAppView.vue'
import CardContent from '../canvas/CardContent.vue'
import { useMountedTerminal } from '../../composables/terminal/mounted-terminal'
import { useRequestedPane } from '../../composables/terminal/requested-pane'
import { useTerminalCover } from '../../composables/terminal/terminal-cover'
import '../../assets/css/terminal-grid.css'
import { useDocumentFocus } from '../../composables/document-focus'
import { useTerminalSettings } from '../../composables/terminal/terminal-settings'
import TerminalSettingsDialog from './TerminalSettingsDialog.vue'
import ContentZoom from '../canvas/ContentZoom.vue'
import { terminalHeaderOrder, terminalHeaderTrailing } from '../../utils/terminal/terminal-header'
import PaneContextMenu from './PaneContextMenu.vue'
import AutomationBanner from '../automation/AutomationBanner.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useWindowActions } from '../../composables/workspace/window-actions'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import type { TerminalData } from '../../api/types'
import RecordButton from './RecordButton.vue'
import RecordingStatus from './RecordingStatus.vue'
import LiveDialog from './LiveDialog.vue'
import StopRecordingDialog from './StopRecordingDialog.vue'
import { useRecordingControl } from '../../composables/terminal/recording-control'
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
      mobile: props.data.mobile,
    },
    () =>
      h(
        'div',
        { class: 'flex items-start p-3' },
        h(USkeleton, { class: 'skeleton-raised h-4 w-2/3' }),
      ),
  ),
)
const { t } = useI18n()
const props = defineProps<{ id: string; data: TerminalData }>()
const scene = useCanvasScene()
const { editing } = scene.layout
const hostContent = ref<InstanceType<typeof CardContent>>()
const host = computed(() => hostContent.value?.element)
const shortcuts = computed(() => [
  ...(jumps.value.some(({ possible }) => possible) ? ['previous', 'next'] : []),
  ...(mobileFocus.value && !appShowing.value ? ['keyboard'] : []),
  ...(props.data.focus && !appShowing.value ? ['zoom'] : []),
  ...(canCompose.value ? ['composer'] : []),
  ...(canShowAssets.value ? ['assets'] : []),
  ...(canRecord.value ? ['record'] : []),
])
const {
  effective: settings,
  overrides,
  zoom,
  resetZoom,
} = useTerminalSettings(() => props.data.preferenceKey)
const settingsOpen = ref(false)
const mounted = useMountedTerminal(host, () => props.data, settings)
const { status, terminal, connected, closed, kept, elsewhere, app, appShowing } = mounted
const { covered, firstFrame, loading } = useTerminalCover(mounted, props.data)
const paneShown = useRequestedPane(props.id, mounted)
const captured = useCapturedApp(props.data.terminalId, mounted)
const panels = useTerminalPanels(() => props.data, mounted)
const { canCompose, canShowAssets, draft, unseen } = panels
const { jumps, jump } = useCanvasJumps(props.id, () => !props.data.focus && !props.data.mobile)
const takenOver = computed(() => !!windowAutomation(props.data.terminalId)?.takeover)
const dnd = useDnd()
/** A quieted terminal keeps its real state for its own details; everything else reads unknown. */
const muted = computed(() => dnd.windowMuted(props.data.terminalId))
const mobilePreview = computed(() => props.data.mobile && !props.data.focus && !closed.value)
const mobileFocus = computed(() => props.data.mobile && props.data.focus)
const composer = ref<InstanceType<typeof TerminalComposer>>()
const assetsPanel = ref<InstanceType<typeof TerminalAssets>>()
const appView = ref<InstanceType<typeof CapturedAppView>>()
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
  muted.value
    ? 'unknown'
    : !closed.value && !props.data.runtimeOffline
      ? props.data.status
      : 'unknown',
)
// Both covers show the wallpaper's material as it lies behind them.
const transitionSurface = ref<HTMLElement>()
const loadingCover = ref<HTMLElement>()
useMicaCover(transitionSurface, () => covered.value)
useMicaCover(loadingCover, () => firstFrame.value)
const resizeState = computed(() =>
  !props.data.focus
    ? 'passive'
    : !status.value.focusResize
      ? 'pending'
      : status.value.focusResize.owned
        ? 'owned'
        : 'passive',
)
const uploadActive = computed(
  () =>
    status.value.upload &&
    ['waiting', 'preparing', 'uploading'].includes(status.value.upload.state),
)
const uploadPercent = computed(() => {
  const upload = status.value.upload
  return upload?.total
    ? Math.min(100, Math.floor((upload.transferred / upload.total) * 100))
    : upload?.state === 'completed'
      ? 100
      : 0
})
const uploadName = computed(() =>
  status.value.upload?.fileCount && status.value.upload.fileCount > 1
    ? t('terminal.upload.files', { count: status.value.upload.fileCount })
    : status.value.upload?.name || '',
)
const uploadLabel = computed(() => {
  const upload = status.value.upload
  if (!upload) return ''
  if (upload.cancelling) return t('terminal.upload.cancelling')
  if (upload.state === 'failed') return upload.error || t('terminal.upload.failed')
  if (upload.state === 'cancelled') return t('terminal.upload.cancelled')
  if (upload.state === 'completed')
    return t(
      upload.kind === 'send'
        ? 'terminal.upload.sent'
        : (upload.fileCount || 0) > 1
          ? 'terminal.upload.pathsInserted'
          : 'terminal.upload.pathInserted',
    )
  return upload.state === 'waiting'
    ? t('terminal.upload.waiting')
    : upload.state === 'preparing'
      ? t('terminal.upload.preparing')
      : `${uploadPercent.value}%`
})
const label = computed(() => windowLabel(props.data, status.value.focusedPaneId))
function contentPointerDown(event: PointerEvent) {
  if (mobilePreview.value || closed.value) return
  if (panels.shown.value === 'composer') {
    event.preventDefault()
    event.stopPropagation()
    panels.close(true)
    return
  }
  panels.close()
  if (event.button === 2 || (props.data.mobile && event.pointerType === 'touch')) return
  terminal.value?.focus()
}
// If the runtime and channel both went down, a released takeover cannot reach this card.
watch(
  () => props.data.runtimeOffline && !connected.value,
  (offline) => {
    const id = props.data.terminalId
    if (offline && windowAutomation(id)?.takeover) removeAutomation(id)
  },
  { immediate: true },
)
// A draft or unseen Assets mark their shortcuts, or the menu and its items when they are there;
// each is read only while its shortcut is offered. A recording marks them as live, a dashcam as on.
const attention = computed(() => ({
  ...(canCompose.value && draft.value ? { composer: 'unseen' as const } : {}),
  ...(canShowAssets.value && unseen.value ? { assets: 'unseen' as const } : {}),
  ...(canRecord.value && recording.kind.value !== 'idle'
    ? { record: recording.kind.value === 'dashcam' ? ('on' as const) : ('live' as const) }
    : {}),
}))
// Recording and streaming are built in, for every viewer: any card of a window that is there can
// record or stream it, and one control says which of the two, if either, runs now.
const recording = useRecordingControl(
  () => ({
    runtimeId: props.data.runtimeId,
    terminalId: props.data.terminalId,
  }),
  () => connected.value && !!props.data.available,
)
const { live } = recording
// The live dialog asks the control's one stop dialog to stop the stream, as every mode stops.
function stopLive() {
  live.dialog.value = false
  recording.stopOpen.value = true
}
const canRecord = computed(() => !closed.value && !mobilePreview.value)
const composerLabel = computed(() =>
  draft.value ? t('terminal.composer.draft') : t('terminal.composer.title'),
)
function toggleKeyboard() {
  if (status.value.keyboardRequested) terminal.value?.blur()
  else if (panels.shown.value === 'composer') composer.value?.claimKeyboard()
  else terminal.value?.focus({ keyboard: true })
}
// The window's own actions are the ones its row in Connections offers (useWindowActions); the card
// adds what belongs to its view around them: keyboard, zoom, a new tab beside it, the composer,
// Assets and recording.
const terminalMode = computed(() => scene.workspace.settings?.terminalTheme ?? 'dark')
const windowActions = useWindowActions(
  scene,
  () => props.data,
  () => ({
    available: props.data.available,
    closed: closed.value,
    // Both reads use a live terminal, which a shown capture app covers.
    scannable: kept.value && connected.value && !appShowing.value,
  }),
  () => {
    settingsOpen.value = true
  },
)
function newWindow() {
  const { runtimeId, nativeSpaceId } = props.data
  const canvasId = scene.canvas.value?.id
  const anchor = scene.graph.terminalOf(props.id) ?? scene.focus.terminal.value
  if (anchor && canvasId && nativeSpaceId)
    scene.windows.createWindow(runtimeId, nativeSpaceId, {
      canvasId,
      anchor,
      focusedId: scene.focus.terminal.value?.id,
    })
}
const menu = computed<DropdownMenuItem[]>(() => [
  ...(!appShowing.value && mobileFocus.value
    ? [
        {
          slot: 'keyboard',
          label: t(
            status.value.keyboardRequested
              ? 'terminal.action.hideKeyboard'
              : 'terminal.action.showKeyboard',
          ),
          icon: 'i-lucide-keyboard',
          disabled: takenOver.value,
          onSelect: toggleKeyboard,
        },
      ]
    : []),
  ...(props.data.focus && !appShowing.value
    ? contentZoomMenu(zoom, !props.data.available, {
        reset: resetZoom,
        resetLabel: t('terminal.settings.restoreDefault'),
      })
    : []),
  ...(!props.data.overview && props.data.nativeSpaceId
    ? [
        {
          label: t('app.newWindow'),
          icon: 'i-lucide-square-plus',
          disabled:
            !props.data.available ||
            closed.value ||
            scene.windows.creating.has(
              scene.windows.creationId(props.data.runtimeId, props.data.nativeSpaceId),
            ),
          onSelect: newWindow,
        },
      ]
    : []),
  ...(canCompose.value
    ? [
        {
          slot: 'composer',
          label: t('terminal.composer.title'),
          icon: 'i-lucide-square-pen',
          onSelect: () => panels.toggle('composer'),
        },
      ]
    : []),
  ...(composer.value?.menu ?? []),
  ...(canShowAssets.value
    ? [
        {
          slot: 'assets',
          label: t('assets.title'),
          icon: 'i-lucide-package',
          onSelect: () => panels.toggle('assets'),
        },
      ]
    : []),
  ...(canRecord.value
    ? [
        {
          slot: 'record',
          label: recording.label.value,
          icon: recording.icon.value,
          children: recording.items.value,
        },
      ]
    : []),
  ...windowActions.items.value,
  windowActions.close.value,
])
// A card whose terminal is not connected keeps its size: the terminal could not follow it.
const resizable = computed(() => connected.value || closed.value)
// A touch on a header toggle leaves the on-screen keyboard as it is.
function keepKeyboard(event: PointerEvent) {
  if (props.data.mobile) event.preventDefault()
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
        unavailable: !closed && !kept,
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
      removable: !data.overview,
      disabled: closed && !data.focus,
      removeLabel: t('terminal.action.removeFromCanvas'),
      maximizeLabel: t('terminal.action.focus'),
      restoreLabel: t('terminal.action.restore'),
      moreLabel: t('terminal.action.windowActions'),
      lazy: !closed && recording.kind.value === 'idle',
    }"
    :progress="data.progress"
    :preview="mobilePreview"
    :ready="contentReady"
    :focus-content="focusContent"
    :fixed="data.overview || elsewhere"
    :unresizable="!resizable"
    :data-terminal-theme="terminalMode"
    :data-runtime-id="data.runtimeId"
    :data-terminal-id="data.terminalId"
    :data-connection-status="closed ? 'closed' : kept ? status.status : 'unavailable'"
    :data-presentation="elsewhere ? 'paused' : data.focus ? 'maximized' : 'normal'"
    :data-program-status="muted ? 'unknown' : data.status"
    :data-resize-state="resizeState"
    :data-content-mode="appShowing ? 'app' : 'terminal'"
    :data-input-focused="inputFocused"
    :style="{ '--program-color': statusColor(frameStatus) }"
    :aria-label="`${label} · ${data.subtitle}`"
    @resize-start="terminal?.setResizing(true)"
    @resize-end="terminal?.setResizing(false)"
  >
    <template #header>
      <PaneIndicators
        :panes="data.panes"
        :status="data.status"
        :available="kept"
        :connection="closed ? 'closed' : status.status"
        :error="status.error"
        :read-only="status.readOnly"
        :fresh="data.statusFresh && !data.runtimeOffline"
        :masked="muted"
      />
      <WindowTitle
        class="terminal-name"
        :window="data"
        :pane-id="status.focusedPaneId"
        :description="data.subtitle"
      />
      <!-- What every viewer must know of the window now, in one place after its title. -->
      <span class="terminal-chips">
        <RecordingStatus
          v-if="!closed"
          :control="recording"
          place="header"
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
        :title="
          status.keyboardRequested
            ? t('terminal.action.hideKeyboard')
            : t('terminal.action.showKeyboard')
        "
        :aria-label="
          status.keyboardRequested
            ? t('terminal.action.hideKeyboard')
            : t('terminal.action.showKeyboard')
        "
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
      :touch="mobileFocus"
      :inert="mobilePreview || editing || undefined"
      @show="captured.show"
      @hide="captured.hide"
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
        v-if="kept"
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
      <Transition name="terminal-composer">
        <TerminalAssets
          v-if="panels.shown.value === 'assets'"
          ref="assetsPanel"
          :window="{ runtimeId: data.runtimeId, terminalId: data.terminalId }"
          :mobile="data.mobile"
          :requested="panels.requestedAsset.value"
          @close="panels.close(true)"
        />
      </Transition>
      <Transition name="terminal-composer">
        <TerminalComposer
          v-if="panels.shown.value === 'composer'"
          ref="composer"
          :target="{ terminalId: data.terminalId }"
          :terminal="terminal"
          :status="status"
          :can-send="connected && !status.readOnly && data.available"
          :mobile="data.mobile"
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

      <RecordingStatus
        v-if="!closed"
        :control="recording"
        place="body"
        :read-only="mobilePreview"
      />
      <StopRecordingDialog v-if="recording.stopOpen.value" :control="recording" />
      <LiveDialog v-if="live.dialog.value" :control="live" @stop="stopLive" />
      <AutomationBanner v-if="!closed" :terminal="data" :read-only="mobilePreview" />
      <div v-if="status.draggingFile" class="terminal-file-drop" aria-hidden="true">
        {{ t('terminal.upload.drop') }}
      </div>
      <span v-if="status.upload?.rejected" class="terminal-notice copy-failed" role="alert">
        {{ status.upload.rejected }}
      </span>
      <span v-if="status.fileReading" class="terminal-notice" role="status">
        {{ t('fileTransfer.preparing') }}
      </span>
      <span v-if="status.clipboardError" class="terminal-notice" role="status">
        {{ t(`terminal.clipboard.${status.clipboardError}`) }}
      </span>
      <UploadProgress
        v-if="status.upload && !status.upload.hidden"
        class="terminal-upload"
        :inert="mobilePreview || undefined"
        :aria-hidden="mobilePreview || undefined"
        :data-upload-id="status.upload.id"
        :data-upload-state="status.upload.state"
        :name="uploadName"
        :status="uploadLabel"
        :transferred="status.upload.transferred"
        :total="status.upload.total"
        :active="!!uploadActive"
        :queued="status.upload.queued"
        :cancelling="status.upload.cancelling"
        :failed="status.upload.state === 'failed'"
        @cancel="terminal?.cancelUpload()"
      />
      <div
        v-if="data.available && elsewhere"
        v-card-control
        class="terminal-maximized"
        :inert="mobilePreview || undefined"
        :aria-hidden="mobilePreview || undefined"
        @click.stop
      >
        <span>{{ t('terminal.maximized') }}</span>
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          size="xs"
          :loading="status.presentationCancelling"
          :disabled="!connected || status.presentation?.lease === undefined"
          @click.stop="terminal?.cancelMaximized()"
        >
          {{ t('terminal.action.cancelMaximized') }}
        </UButton>
      </div>
      <div v-if="closed" class="terminal-closed" role="status">{{ t('terminal.closed') }}</div>
      <div v-else-if="!kept" class="terminal-unavailable">
        <UIcon name="i-lucide-terminal" class="size-7" />
        <strong>{{ t('terminal.unavailable') }}</strong>
      </div>
      <div
        v-if="!closed && data.available && status.status === 'disconnected'"
        v-card-control
        class="terminal-disconnected"
        :inert="mobilePreview || undefined"
        :aria-hidden="mobilePreview || undefined"
      >
        <span>{{ status.error || t('terminal.connection.disconnected') }}</span>
        <UButton
          color="neutral"
          variant="link"
          size="xs"
          icon="i-lucide-refresh-cw"
          class="terminal-reconnect shrink-0"
          @click.stop="terminal?.reconnect()"
        >
          {{ t('terminal.connection.reconnect') }}
        </UButton>
      </div>
      <Transition name="terminal-loading">
        <div
          v-if="loading"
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
    </div>
    <MobileKeyboard
      v-if="mobileFocus && !appShowing"
      :terminal="terminal"
      :status="status"
      :disabled="!data.available || !connected || elsewhere || takenOver"
      @composer="panels.show('composer')"
    />
  </CanvasCard>
</template>

<style scoped>
.terminal-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: clip;
}
.terminal-closed {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--scrim);
  color: var(--ui-text-muted);
  font-size: var(--text-sm);
  pointer-events: none;
}
.closed .terminal-host {
  opacity: 0.45;
}
.terminal-host {
  position: relative;
  isolation: isolate;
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
.terminal-card.card-active .terminal-name {
  color: var(--ui-text-highlighted);
  --window-title-color: var(--ui-text-toned);
}
.terminal-loading {
  inset: 0;
  color: var(--ui-text-toned);
}
/* Without a settled frame a terminal is covered by the same material as during a resize, so the
   two read as one cover. A load that is quick shows no label at all. */
.terminal-loading-initial {
  z-index: 12;
}
.terminal-loading-label {
  display: inline-flex;
  align-items: center;
  gap: inherit;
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
.terminal-maximized {
  inset: 0;
  z-index: 5;
  flex-direction: column;
  gap: 0.75rem;
}
.terminal-drop-target {
  outline: 1px solid var(--ui-primary);
  outline-offset: -3px;
  background: color-mix(in srgb, var(--ui-primary) 3%, transparent);
}
.terminal-file-drop {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  background: var(--scrim);
  color: var(--ui-primary);
  font-size: var(--text-sm);
}
.terminal-upload {
  position: absolute;
  z-index: 8;
  top: 0.5rem;
  left: 0.5rem;
  right: 0.5rem;
}
.terminal-mobile.card-focused .terminal-name {
  height: 2.75rem;
  font-size: var(--text-base);
}
.terminal-mobile.card-focused .terminal-host {
  min-height: 0;
  flex: 1;
  touch-action: none;
}
</style>

<style scoped>
/* The library sets a resize cursor on each handle and line by its side. */
:global(.vue-flow__resize-control.resize-refused) {
  cursor: not-allowed !important;
}
</style>
