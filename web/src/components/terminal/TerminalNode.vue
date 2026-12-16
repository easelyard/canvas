<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import type { NodeProps } from '@vue-flow/core'
import UButton from '@nuxt/ui/components/Button.vue'
import { progressShare } from '../../utils/canvas/progress-fill'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { NodeResizer } from '@vue-flow/node-resizer'
import { logWindow } from '../../../../shared/log-line'
import { log } from '../../utils/diagnostics/log'
import UploadProgress from '../UploadProgress.vue'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import TerminalDropDown from './TerminalDropDown.vue'
import { lazySurface } from '../../utils/lazy-surface'
import CardLayoutControls from '../canvas/CardLayoutControls.vue'
import { useLayoutCard } from '../../composables/canvas/layout-editing'
import { useMicaCover } from '../../composables/canvas/mica'
import { requestTrustedPreview } from '../../composables/files/trusted-preview'
import { captureTrusted, trustCapture } from '../../composables/terminal/capture-trust'
import { isMarkdownFile } from '../../utils/notes/markdown'
import { apiContext, isCurrentApi } from '../../api/api'
import WindowTitle from '../workspace/WindowTitle.vue'
import { windowLabel } from '../../utils/workspace/window-title'
import PaneIndicators from './PaneIndicators.vue'
import { useDnd } from '../../composables/workspace/dnd'
import MobileKeyboard from './MobileKeyboard.vue'
import { useHeld } from '../../composables/held'
import {
  immediateStart,
  terminalStarts,
  type TerminalStart,
} from '../../utils/terminal/terminal-starts'
import { statusColor } from '../../utils/status'
import { claimNoteDrop, readNoteTransfer } from '../../utils/notes/note-transfer'
import { isFileReference, readFileReference } from '../../utils/files/file-reference'
import { CANVAS_ASSET_TYPE, readAssetPull } from '../../utils/files/asset-transfer'
import { notify } from '../../composables/notify'
import {
  useComposer,
  composerHasContent,
  discardComposerDraft,
} from '../../composables/terminal/composers'
import { useAssets } from '../../composables/files/assets'
import { capturedApp, setCaptureVisible } from '../../composables/terminal/capture'
import { useRetainedFrame } from '../../composables/files/retained-frame'
import CardContent from '../canvas/CardContent.vue'
import { useCardActivation, useCardActive } from '../../composables/canvas/card-activation'
import { captureToolbarHeight } from '../../../../shared/capture'
import { api } from '../../api/api'
import { mountTerminal } from '../../composables/terminal/terminal-mount'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'
import {
  cachedTerminalView,
  hasTerminalFrame,
  terminalConsumesWheel,
} from '../../composables/terminal/terminals'
import '../../assets/css/terminal-grid.css'
import { emptyModifiers, type TerminalModifiers } from '../../utils/terminal/terminal-input'
import type { TerminalTouchMode } from '../../utils/terminal/terminal-touch'
import type { TouchpadControl } from '../../utils/touchpad-gesture'
import { useDocumentFocus } from '../../composables/document-focus'
import { useTerminalSettings } from '../../composables/terminal/terminal-settings'
import TerminalSettingsDialog from './TerminalSettingsDialog.vue'
import ContentZoom from '../canvas/ContentZoom.vue'
import CardHeader from '../canvas/CardHeader.vue'
import CardHeaderActions from '../canvas/CardHeaderActions.vue'
import { terminalHeaderOrder, terminalHeaderTrailing } from './terminal-header'
import PaneContextMenu from './PaneContextMenu.vue'
import TerminalAutomation from './TerminalAutomation.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useWindowActions } from '../../composables/workspace/window-actions'
import type { PaneAction, PaneContext } from '../../../../shared/pane-context'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import type { TerminalData } from '../../api/types'
import RecordButton from './RecordButton.vue'
import RecordingStatus from './RecordingStatus.vue'
import LiveDialog from './LiveDialog.vue'
import StopRecordingDialog from './StopRecordingDialog.vue'
import { useRecordingControl } from '../../composables/terminal/recording-control'
// The editor and the Assets list stay out of the terminal bundle until a card's buttons open them,
// and each loads with the shape its surface shows meanwhile: a slow chunk never holds it blank.
const loadComposer = () => import('./TerminalComposer.vue')
const loadTimeline = () => import('../files/AssetTimeline.vue')
const AssetTimeline = lazySurface(loadTimeline, () =>
  h(FeatureSkeleton, { variant: 'row', rows: 3, delay: 0, raised: true }),
)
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
const props = defineProps<
  Pick<NodeProps<TerminalData>, 'id' | 'data'> &
    Partial<Omit<NodeProps<TerminalData>, 'id' | 'data'>>
>()
const layoutRoot = ref<HTMLElement>()
const { editing } = useLayoutCard(layoutRoot)
const hostContent = ref<InstanceType<typeof CardContent>>()
const host = computed(() => hostContent.value?.element)
const app = computed(() => capturedApp(props.data.runtimeId, props.data.windowId))
const captureHost = ref<HTMLElement>()
const trustedApp = computed(
  () =>
    !!app.value &&
    (app.value.preview !== 'static' ||
      captureTrusted(props.data.runtimeId, props.data.windowId, app.value.id) ||
      isMarkdownFile(new URL(app.value.url).pathname)),
)
function withTrustedApp(run: (url: string) => void) {
  const current = app.value,
    context = apiContext()
  if (!current) return
  const execute = () => {
    if (!isCurrentApi(context) || app.value?.id !== current.id) return
    if (!trustedApp.value) trustCapture(props.data.runtimeId, props.data.windowId, current.id)
    run(current.url)
  }
  if (trustedApp.value) execute()
  else requestTrustedPreview(current.title, execute)
}
function activateApp() {
  withTrustedApp(() => showCapturedApp())
}
function openApp() {
  withTrustedApp((url) => window.open(url, '_blank', 'noopener,noreferrer'))
}

const showApp = computed(
  () =>
    !!app.value?.visible &&
    !closed.value &&
    !maximizedElsewhere.value &&
    status.value.status === 'connected',
)
function showCapturedApp() {
  setCaptureVisible(props.data.runtimeId, props.data.windowId, true)
}
function returnToTerminal() {
  const current = terminal
  setCaptureVisible(props.data.runtimeId, props.data.windowId, false)
  nextTick(() => {
    if (!showApp.value && host.value?.isConnected && terminal === current) current?.focus()
  })
}
const stoppingAppId = ref('')
const stoppingApp = computed(() => stoppingAppId.value === app.value?.id)
const captureError = ref('')
async function stopCapturedApp() {
  const current = app.value
  if (!current || stoppingApp.value) return
  stoppingAppId.value = current.id
  captureError.value = ''
  try {
    await api(`/api/captured-apps/${current.id}/stop`, { method: 'POST', body: '{}' })
    if (app.value?.id === current.id)
      setCaptureVisible(props.data.runtimeId, props.data.windowId, false)
  } catch (error) {
    if (app.value?.id === current.id)
      captureError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (stoppingAppId.value === current.id) stoppingAppId.value = ''
  }
}
const shortcuts = computed(() => [
  ...(showCanvasJumps.value ? ['previous', 'next'] : []),
  ...(mobileFocus.value && !showApp.value ? ['keyboard'] : []),
  ...(props.data.focus && !showApp.value ? ['zoom'] : []),
  ...(canCompose.value ? ['composer'] : []),
  ...(showAssets.value ? ['assets'] : []),
  ...(canRecord.value ? ['record'] : []),
])
const {
  effective: settings,
  overrides,
  zoom,
  resetZoom,
} = useTerminalSettings(() => props.data.preferenceKey)
const settingsOpen = ref(false)
// A card adopting a painted terminal shows it from its first render.
const adopted = hasTerminalFrame(props.data)
const status = ref<TerminalStatus>(
  adopted ? { status: 'connected', screenReady: true } : { status: 'connecting' },
)
const noteDrag = ref(false)
const fileDrag = ref(false)
const closed = computed(() => props.data.closed || status.value.status === 'closed')
const dnd = useDnd()
/** A quieted terminal keeps its real state for its own details; everything else reads unknown. */
const muted = computed(() => dnd.windowMuted(props.data.runtimeId, props.data.windowId))
const mobilePreview = computed(() => !!props.data.mobile && !props.data.focus && !closed.value)
const mobileFocus = computed(() => !!props.data.mobile && props.data.focus)
const modifiers = computed(() => status.value.modifiers || emptyModifiers())
const reconnecting = computed(
  () => status.value.status === 'connecting' && !!status.value.retryAttempt,
)
const keepTerminal = computed(
  () =>
    (!!closed.value && !!cachedTerminalView(props.data.runtimeId, props.data.windowId)) ||
    props.data.available ||
    (!!props.data.runtimeOffline && (status.value.status === 'connected' || reconnecting.value)),
)
const maximizedElsewhere = computed(
  () =>
    !!status.value.presentation?.maximized &&
    (!status.value.presentation.owned || !props.data.focus),
)
// Whether the captured app holds focus, as its CardContent body reports it.
const captureActive = ref(false)
// A menu or popover the card opened keeps it active while it holds focus.
const cardActive = useCardActive(layoutRoot)
const captureContent = ref<InstanceType<typeof CardContent>>()
// A press anywhere on the card makes it active: the app's body while it shows, else the terminal.
useCardActivation(layoutRoot, () => {
  if (mobilePreview.value || editing.value || closed.value) return
  if (showApp.value) captureContent.value?.focus()
  else terminal?.focus()
})
useRetainedFrame(captureHost, () =>
  app.value && trustedApp.value
    ? {
        key: `capture:${app.value.id}`,
        src: app.value.url,
        attributes: {
          class: 'capture-frame',
          title: app.value.title,
          sandbox: 'allow-scripts allow-forms allow-same-origin allow-downloads allow-popups',
          referrerpolicy: 'no-referrer',
          tabindex: !props.data.mobile && !captureActive.value ? '-1' : '0',
        },
      }
    : undefined,
)
const captureButtonUi = {
  base: 'capture-action',
  label: 'capture-action-label',
  leadingIcon: 'capture-action-icon',
}
const noteDropAvailable = computed(
  () =>
    !showApp.value &&
    keepTerminal.value &&
    !mobilePreview.value &&
    !maximizedElsewhere.value &&
    status.value.status === 'connected',
)
const noteDropLabel = computed(() =>
  showApp.value
    ? t('terminal.capture.terminal')
    : mobilePreview.value
      ? t('panels.note.openToPaste')
      : maximizedElsewhere.value
        ? t('terminal.maximized')
        : status.value.status !== 'connected' || !keepTerminal.value
          ? t('terminal.upload.disconnected')
          : t('panels.note.paste'),
)
const { activeElement, windowFocused } = useDocumentFocus()
const inputFocused = computed(
  () =>
    !showApp.value &&
    windowFocused.value &&
    !mobilePreview.value &&
    !maximizedElsewhere.value &&
    keepTerminal.value &&
    status.value.status === 'connected' &&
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
// The cover over an unsettled frame stays long enough to be seen as one, then fades.
const covered = useHeld(() => !!(status.value.transitioning || status.value.layoutRestoring), 240)
// A terminal that has no frame to show is under the loading panel in the cover's own material,
// until its first settled one: loading and a cover that follows are one. A maximized terminal
// that lost its connection has none either: the server gave its size up, so the window comes
// back in its shared shape first. A card keeps its frame, which comes back in the same shape.
const loaded = ref(adopted)
watch(
  () => status.value.status === 'connected',
  (connected) => {
    if (!connected && props.data.focus) loaded.value = false
  },
)
watchEffect(() => {
  if (status.value.status === 'connected' && status.value.screenReady && !covered.value)
    loaded.value = true
})
const firstFrame = computed(() => !status.value.screenReady || !loaded.value)
// Both covers show the wallpaper's material as it lies behind them.
const transitionSurface = ref<HTMLElement>()
const loadingCover = ref<HTMLElement>()
useMicaCover(transitionSurface, () => covered.value)
useMicaCover(loadingCover, () => firstFrame.value)
const loading = computed(
  () =>
    !showApp.value &&
    !closed.value &&
    keepTerminal.value &&
    !maximizedElsewhere.value &&
    (status.value.status === 'connecting' ||
      // The link may be stuck: the screen stays, under the notice, and takes no input.
      (status.value.status === 'connected' && (firstFrame.value || !!status.value.linkDoubt))),
)
watch(loading, (on) =>
  log('loading', {
    w: logWindow({ runtimeId: props.data.runtimeId, windowId: props.data.windowId }),
    on,
    opaque: firstFrame.value,
  }),
)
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
const canvasJumps = computed(() =>
  props.data.focus || props.data.mobile || !props.data.canvasJump
    ? []
    : (['previous', 'next'] as const).map((direction) => {
        const target = props.data.canvasJump![direction],
          action = t(`terminal.action.${direction}Canvas`)
        return {
          direction,
          target,
          label: target ? t('terminal.action.canvasNamed', { action, name: target.name }) : action,
        }
      }),
)
const showCanvasJumps = computed(() => canvasJumps.value.some((jump) => jump.target))
// The button preserves terminal focus for pointers; keyboard use keeps button focus.
function jumpCanvas(direction: 'previous' | 'next', event: MouseEvent) {
  props.data.canvasJump?.go(
    direction,
    event.detail === 0 ? 'button' : inputFocused.value ? 'terminal' : undefined,
  )
}
let terminal: ReturnType<typeof mountTerminal> | undefined
watch(
  () => app.value?.id,
  () => {
    captureError.value = ''
  },
)
watch(showApp, (value) => terminal?.setAppShowing(value))
watch(editing, (value) => terminal?.setEditing(value), { flush: 'sync' })
let ownedPresentation = false
let previewTap: { id: number; x: number; y: number; at: number } | undefined
let previewEligible = false
function clearPreviewTap() {
  previewTap = undefined
  previewEligible = false
  document.removeEventListener('pointerdown', cancelMultiTap, true)
}
function cancelMultiTap(event: PointerEvent) {
  if (previewTap && event.pointerId !== previewTap.id) clearPreviewTap()
}
function previewStart(event: PointerEvent) {
  previewEligible = false
  if (!event.isPrimary || event.button !== 0) {
    clearPreviewTap()
    return
  }
  previewTap = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() }
  document.addEventListener('pointerdown', cancelMultiTap, true)
}
function previewMove(event: PointerEvent) {
  if (
    previewTap &&
    (event.pointerId !== previewTap.id ||
      Math.hypot(event.clientX - previewTap.x, event.clientY - previewTap.y) > 6)
  )
    clearPreviewTap()
}
function previewEnd(event: PointerEvent) {
  const tap = previewTap
  clearPreviewTap()
  previewEligible =
    tap?.id === event.pointerId &&
    performance.now() - tap.at < 600 &&
    Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 6
}
function previewClick(event: MouseEvent) {
  const eligible = !editing.value && (previewEligible || event.detail === 0)
  clearPreviewTap()
  if (eligible) action('focus')
}
function contentPointerDown(event: PointerEvent) {
  if (mobilePreview.value || closed.value) return
  closeComposer()
  closeAssets()
  if (event.button === 2) return
  if (!props.data.mobile) terminal?.focus()
  else if (event.pointerType !== 'touch') terminal?.focus()
}
// The composer is a window-owned note shown over the terminal; it never resizes the grid.
const composerTarget = () => ({ runtimeId: props.data.runtimeId, windowId: props.data.windowId })
const composer = useComposer(composerTarget)
const composerOpen = ref(false)
// The window's Assets drop down over the terminal like the composer; only one of them is open.
const assets = useAssets()
const showAssets = computed(() => assets.enabled.value && !showApp.value && !closed.value)
/** Load what the card's buttons open before one is pressed, so a slow chunk never shows blank. */
function prefetchSurfaces() {
  if (showAssets.value) void loadTimeline()
  void loadComposer()
}
onMounted(() => {
  const idle = window.requestIdleCallback?.bind(window)
  if (idle) idle(prefetchSurfaces, { timeout: 2000 })
  else setTimeout(prefetchSurfaces, 1000)
})
const assetsOpen = ref(false)
/** Asset pushed to this terminal and opened from its notice, scrolled into view and expanded. */
const assetsFocus = ref<string>()
const assetsFocusSeq = ref(0)
/** When the list opened: its skeleton counts its wait from here, not from when it mounted. */
const assetsShownAt = ref(0)
const assetsUnseen = computed(
  () => !assetsOpen.value && assets.unseen(props.data.runtimeId, props.data.windowId),
)
// Like the composer, open Assets hold focus on desktop (so Escape and the wheel reach them) and
// hand it back to the terminal when they close.
const assetsDropDown = ref<{ focus(): void }>()
function closeAssets(focusTerminal = false) {
  if (!assetsOpen.value) return
  assetsOpen.value = false
  assetsFocus.value = undefined
  if (focusTerminal && !props.data.mobile) terminal?.focus()
}
function toggleAssets() {
  if (assetsOpen.value) return closeAssets(true)
  assetsFocus.value = undefined
  assetsShownAt.value = Date.now()
  assetsOpen.value = true
  closeComposer()
}
watch(assetsDropDown, (dropDown) => {
  if (dropDown && !props.data.mobile) dropDown.focus()
})
watch(composerOpen, (open) => {
  if (open) assetsOpen.value = false
})
const canCompose = computed(
  () =>
    !showApp.value &&
    keepTerminal.value &&
    !closed.value &&
    !mobilePreview.value &&
    !maximizedElsewhere.value &&
    (!props.data.mobile || props.data.focus),
)
const canSendComposer = computed(
  () => status.value.status === 'connected' && !status.value.readOnly && !!props.data.available,
)
const composerDraft = computed(
  () => !composerOpen.value && !composerSending.value && composerHasContent(composer.value.content),
)
// A draft or unseen Assets mark their shortcuts, or the menu and its items when they are there;
// each is read only while its shortcut is offered. A recording marks them as live, a dashcam as on.
const attention = computed(() => ({
  ...(canCompose.value && composerDraft.value ? { composer: 'unseen' as const } : {}),
  ...(showAssets.value && assetsUnseen.value ? { assets: 'unseen' as const } : {}),
  ...(canRecord.value && recording.kind.value !== 'idle'
    ? { record: recording.kind.value === 'dashcam' ? ('on' as const) : ('live' as const) }
    : {}),
}))
// Recording and streaming are built in, for every viewer: any card of a window that is there can
// record or stream it, and one control says which of the two, if either, runs now.
const recording = useRecordingControl(
  () => ({
    runtimeId: props.data.runtimeId,
    spaceId: props.data.spaceId,
    windowId: props.data.windowId,
  }),
  () => status.value.status === 'connected' && !!props.data.available,
)
const { live } = recording
// The live dialog asks the control's one stop dialog to stop the stream, as every mode stops.
function stopLive() {
  live.dialog.value = false
  recording.stopOpen.value = true
}
const canRecord = computed(() => !closed.value && !mobilePreview.value)
const composerLabel = computed(() =>
  composerDraft.value ? t('terminal.composer.draft') : t('terminal.composer.title'),
)
// The text-selection sheet borrows the IME; the mobile composer editor owns it until it closes.
const selecting = ref(false)
watch(selecting, (value) => terminal?.suspendKeyboard(value))
function openComposer() {
  if (composerOpen.value || !canCompose.value) return
  composerOpen.value = true
}
// A late claim from a collapsing composer is ignored.
function holdKeyboardForPicker() {
  return terminal?.holdKeyboardForPicker()
}
function holdInput() {
  return terminal?.holdInput()
}
function composerKeyboard(editor?: HTMLElement) {
  if (!editor || composerOpen.value) terminal?.composerKeyboard(editor, closeComposer)
}
function closeComposer(focusTerminal = false) {
  if (!composerOpen.value) return
  composerOpen.value = false
  if (props.data.mobile) terminal?.composerKeyboard()
  else if (focusTerminal) terminal?.focus()
}
function toggleComposer() {
  if (composerOpen.value) closeComposer(true)
  else openComposer()
}
// Sending collapses at once and counts the draft as clean; a failure reopens it with the error.
const composerSending = ref(false),
  composerError = ref('')
function sendComposer(id: string, version: number, files: string[]) {
  composerSending.value = true
  composerError.value = ''
  // Collapse first: a refusal reported synchronously must be able to reopen it.
  closeComposer(true)
  if (!terminal) {
    composerSending.value = false
    composerError.value = t('terminal.upload.disconnected')
    openComposer()
    return
  }
  terminal.sendComposer(id, version, files, (error) => {
    composerSending.value = false
    if (!error) return
    composerError.value = error
    openComposer()
  })
}
watch(canCompose, (value) => {
  if (!value) closeComposer()
})
// A loaded editor mounts within the opening tap, so the IME moves to it in the same gesture.
watch(
  mobileFocus,
  (value) => {
    if (value) void loadComposer()
  },
  { immediate: true },
)
watch(
  closed,
  (value) => {
    if (value) discardComposerDraft(composerTarget())
  },
  { flush: 'sync' },
)
function toggleKeyboard() {
  if (status.value.keyboardRequested) terminal?.blur()
  else terminal?.focus({ keyboard: true })
}
function switchKeyboard() {
  terminal?.switchKeyboard()
}
function readText(signal: AbortSignal) {
  return terminal?.readText(signal) ?? Promise.reject(new Error(t('terminal.unavailable')))
}
function paneContext(x: number, y: number, signal: AbortSignal) {
  return terminal?.paneContext(x, y, signal) ?? Promise.resolve(null)
}
function paneAction(pane: PaneContext, command: PaneAction) {
  return terminal?.paneAction(pane, command) ?? Promise.reject(new Error(t('terminal.unavailable')))
}
function allowsContextMenu() {
  return terminal?.allowsContextMenu() ?? true
}
function copyText(text?: string) {
  return terminal?.copySelection(text) ?? Promise.resolve(false)
}
function reading(active: boolean) {
  selecting.value = active
}
function mobileKey(key: string, modifiers?: Partial<TerminalModifiers>) {
  terminal?.sendKey(key, modifiers)
}
function mobileModifiers(value: TerminalModifiers) {
  terminal?.setModifiers(value)
}
function mobileMode(mode: TerminalTouchMode) {
  terminal?.setTouchMode(mode)
}
function mobilePointer(action: TouchpadControl) {
  terminal?.touchpadControl(action)
}
function prepareFiles() {
  return terminal?.prepareFiles()
}
const droppedAsset = (data: DataTransfer | null) => !!data?.types.includes(CANVAS_ASSET_TYPE)
function noteDragOver(event: DragEvent) {
  if (droppedAsset(event.dataTransfer)) {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer!.dropEffect = noteDropAvailable.value ? 'copy' : 'none'
    noteDrag.value = true
    fileDrag.value = false
  } else if (isFileReference(event.dataTransfer)) {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect =
      noteDropAvailable.value && !status.value.fileReading ? 'copy' : 'none'
    fileDrag.value = true
    noteDrag.value = false
  } else if (claimNoteDrop(event, noteDropAvailable.value)) {
    noteDrag.value = true
    fileDrag.value = false
  }
}
function clearNoteDrag() {
  noteDrag.value = false
  fileDrag.value = false
}
function noteDragLeave(event: DragEvent) {
  if (
    event.relatedTarget instanceof Node &&
    (event.currentTarget as HTMLElement).contains(event.relatedTarget)
  )
    return
  clearNoteDrag()
}
function dropNote(event: DragEvent) {
  // A whole Asset types the command that pulls it.
  if (droppedAsset(event.dataTransfer)) {
    event.preventDefault()
    event.stopPropagation()
    clearNoteDrag()
    const pull = readAssetPull(event.dataTransfer!.getData(CANVAS_ASSET_TYPE))
    if (typeof pull === 'object') notify.warning(t(pull.error))
    else if (pull && noteDropAvailable.value && terminal?.canPasteText()) {
      terminal.focus()
      terminal.pasteText(pull)
    }
    return
  }
  if (isFileReference(event.dataTransfer)) {
    event.preventDefault()
    event.stopPropagation()
    clearNoteDrag()
    const reference = readFileReference(event.dataTransfer)
    if (reference && noteDropAvailable.value && !status.value.fileReading)
      void terminal?.uploadReference(reference)
    return
  }
  if (!claimNoteDrop(event, noteDropAvailable.value)) return
  clearNoteDrag()
  const text = readNoteTransfer(event.dataTransfer)
  if (!text || !noteDropAvailable.value || !terminal?.canPasteText()) return
  terminal.focus()
  terminal.pasteText(text)
}
let start: TerminalStart | undefined
function inView() {
  const box = host.value?.getBoundingClientRect()
  return (
    !!box &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < window.innerHeight &&
    box.left < window.innerWidth
  )
}
/** A maximized or already painted terminal starts at once; cards in view start before the rest. */
const startRank = () =>
  props.data.focus || hasTerminalFrame(props.data) ? immediateStart : inView() ? 1 : 2
function mount() {
  start?.cancel()
  start = undefined
  if (!host.value || !keepTerminal.value) return
  start = terminalStarts.request(startRank, (current) => {
    if (!host.value) return current.done()
    terminal = mountTerminal(
      host.value,
      props.data,
      (state) => {
        const superseded = ownedPresentation && state.presentation && !state.presentation.owned
        ownedPresentation = props.data.focus && state.presentation?.owned === true
        status.value = state
        // The next terminal starts once this one has painted or failed. One outside the
        // view receives no frame until it is scrolled to, and does not hold a place.
        if (
          state.screenReady ||
          (state.status !== 'connecting' && (state.status !== 'connected' || !inView()))
        )
          current.done()
        if (superseded) props.data.onAction('unfocus', props.id)
      },
      {
        magnified: props.data.focus,
        mobile: props.data.mobile,
        zoom: zoom.value,
        closed: !!props.data.closed,
        settings: settings.value,
      },
    )
    terminal.setAppShowing(showApp.value)
    terminal.setEditing(editing.value)
    if (mobileFocus.value && !showApp.value) {
      if (status.value.touchMode === 'select') terminal.setTouchMode('scroll')
      terminal.focus()
    }
  })
}
onMounted(() => {
  mount()
  document.addEventListener('dragend', clearNoteDrag)
  window.addEventListener('blur', clearNoteDrag)
})
watch(
  () => props.data.closed,
  (value) => {
    if (value) terminal?.close()
  },
)
watch([zoom, () => props.data.focus], () => {
  terminal?.setZoom(zoom.value)
})
watch(settings, (value) => terminal?.setSettings(value), { flush: 'sync' })
watch([keepTerminal, () => props.data.mobile, () => props.data.focus], async () => {
  start?.cancel()
  terminal?.dispose()
  terminal = undefined
  await nextTick()
  mount()
})
onBeforeUnmount(() => {
  clearPreviewTap()
  start?.cancel()
  terminal?.dispose()
  document.removeEventListener('dragend', clearNoteDrag)
  window.removeEventListener('blur', clearNoteDrag)
})
function action(name: string) {
  if (name === 'reconnect') terminal?.reconnect()
  else {
    if (name === 'unfocus' && props.data.mobile) terminal?.blur()
    props.data.onAction(name, props.id)
  }
}
// The window's own actions are the ones its row in Connections offers (useWindowActions); the card
// adds what belongs to its view around them: keyboard, zoom, a new tab beside it, the composer,
// Assets and recording.
const scene = useCanvasScene()
const terminalMode = computed(() => scene.workspace.settings?.terminalTheme ?? 'dark')
watch(scene.reveal.terminalAssets, (request) => {
  if (
    !request ||
    (request.mode === 'maximized' ? !props.data.focus : !!props.data.focus) ||
    maximizedElsewhere.value ||
    request.runtimeId !== props.data.runtimeId ||
    request.windowId !== props.data.windowId ||
    !showAssets.value ||
    mobilePreview.value
  )
    return
  if (!assetsOpen.value) assetsShownAt.value = Date.now()
  assetsFocus.value = request.assetId
  assetsFocusSeq.value = request.seq
  assetsOpen.value = true
  closeComposer()
})
const windowActions = useWindowActions(
  scene,
  () => props.data,
  () => ({
    available: props.data.available,
    closed: closed.value,
    // A scan reads the painted terminal, which a shown capture app covers.
    scannable: keepTerminal.value && !showApp.value,
  }),
  () => {
    settingsOpen.value = true
  },
)
const menu = computed<DropdownMenuItem[]>(() => [
  ...(!showApp.value && mobileFocus.value
    ? [
        {
          slot: 'keyboard',
          label: t(
            status.value.keyboardRequested
              ? 'terminal.action.hideKeyboard'
              : 'terminal.action.showKeyboard',
          ),
          icon: 'i-lucide-keyboard',
          onSelect: toggleKeyboard,
        },
      ]
    : []),
  ...(props.data.focus && !showApp.value
    ? contentZoomMenu(zoom, !props.data.available, {
        reset: resetZoom,
        resetLabel: t('terminal.settings.restoreDefault'),
      })
    : []),
  ...(props.data.newWindow
    ? [
        {
          label: t('app.newWindow'),
          icon: 'i-lucide-square-plus',
          disabled: !props.data.available || closed.value || props.data.newWindow.pending(),
          onSelect: () => props.data.newWindow?.create(),
        },
      ]
    : []),
  ...(canCompose.value
    ? [
        {
          slot: 'composer',
          label: t('terminal.composer.title'),
          icon: 'i-lucide-square-pen',
          onSelect: toggleComposer,
        },
      ]
    : []),
  ...(showAssets.value
    ? [
        {
          slot: 'assets',
          label: t('assets.title'),
          icon: 'i-lucide-package',
          onSelect: toggleAssets,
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
const resizable = computed(() => status.value.status === 'connected' || closed.value)
function resizeStarted(event: { params: { x: number; y: number; width: number; height: number } }) {
  if (!resizable.value) return
  if (!editing.value) terminal?.setResizing(true)
  props.data.onResizeStart(props.id, event.params)
}
async function resized(event: { params: { width: number; height: number; x: number; y: number } }) {
  if (props.data.overview || props.data.focus) return
  await nextTick()
  terminal?.setResizing(false)
  if (!resizable.value) return
  const { width, height, x, y } = event.params
  props.data.onResize(props.id, width, height, x, y)
}
</script>
<template>
  <NodeResizer
    v-if="!data.mobile && !data.overview && !data.focus && !maximizedElsewhere"
    :should-resize="() => resizable"
    :handle-class-name="resizable ? undefined : 'resize-refused'"
    :line-class-name="resizable ? undefined : 'resize-refused'"
    :min-width="360"
    :min-height="220"
    :max-width="4000"
    :max-height="3000"
    @resize-start="resizeStarted"
    @resize-end="resized"
  />
  <article
    ref="layoutRoot"
    tabindex="-1"
    class="terminal-card"
    :class="[
      {
        'terminal-transition': covered,
        unavailable: !closed && !keepTerminal,
        recorded: canRecord && recording.kind.value !== 'idle',
        focused: data.focus,
        'card-active': cardActive,
        'terminal-mobile': data.mobile,
        'terminal-mobile-preview': mobilePreview,
        closed,
      },
      `program-${frameStatus}`,
    ]"
    :data-terminal-theme="terminalMode"
    :data-runtime-id="data.runtimeId"
    :data-space-id="data.spaceId"
    :data-window-id="data.windowId"
    :data-connection-status="closed ? 'closed' : keepTerminal ? status.status : 'unavailable'"
    :data-presentation="maximizedElsewhere ? 'paused' : data.focus ? 'maximized' : 'normal'"
    :data-program-status="muted ? 'unknown' : data.status"
    :data-resize-state="resizeState"
    :data-content-mode="showApp ? 'app' : 'terminal'"
    :data-input-focused="inputFocused"
    :data-note-drop="noteDrag ? (noteDropAvailable ? 'ready' : 'unavailable') : undefined"
    :style="{
      '--program-color': statusColor(frameStatus),
      '--capture-toolbar-height': `${captureToolbarHeight}px`,
      width: dimensions || data.focus ? '100%' : `${data.width}px`,
      height: dimensions || data.focus ? '100%' : `${data.height}px`,
    }"
    :aria-label="`${label} · ${data.subtitle}`"
    @dragenter.capture="noteDragOver"
    @dragover.capture="noteDragOver"
    @dragleave="noteDragLeave"
    @drop.capture="dropNote"
  >
    <CardHeader
      class="terminal-header drag-handle"
      :class="terminalMode"
      :split="mobileFocus"
      :edge="mobileFocus"
      :inert="mobilePreview || undefined"
      :aria-hidden="mobilePreview || undefined"
    >
      <!-- A program's progress report (OSC 9;4), as light behind the header's content. -->
      <div
        v-if="data.progress"
        class="terminal-progress"
        role="progressbar"
        :aria-label="t('terminal.progress')"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="data.progress.value ?? undefined"
        :data-state="data.progress.state"
        :style="{ '--progress-share': progressShare(data.progress) }"
      >
        <span class="terminal-progress-fill" />
      </div>
      <PaneIndicators
        :panes="data.panes"
        :status="data.status"
        :available="keepTerminal"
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
      <template #actions>
        <CardHeaderActions
          class="terminal-actions"
          :items="menu"
          :expanded="data.focus"
          :removable="!data.overview"
          :mobile="mobileFocus"
          :shortcuts="shortcuts"
          :priority="terminalHeaderOrder"
          :trailing="terminalHeaderTrailing"
          :attention="attention"
          :disabled="closed && !data.focus"
          :remove-label="t('terminal.action.removeFromCanvas')"
          :maximize-label="t('terminal.action.focus')"
          :restore-label="t('terminal.action.restore')"
          :more-label="t('terminal.action.windowActions')"
          @toggle="action(data.focus ? 'unfocus' : 'focus')"
          @remove="action('remove')"
        >
          <template v-for="jump in canvasJumps" :key="jump.direction" #[jump.direction]>
            <UButton
              :class="`card-${jump.direction}-canvas`"
              :icon="jump.direction === 'next' ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
              data-preserve-content-focus
              :disabled="!jump.target"
              :title="jump.label"
              :aria-label="jump.label"
              @pointerdown.prevent
              @click="jumpCanvas(jump.direction, $event)"
            />
          </template>
          <template #keyboard>
            <UButton
              class="terminal-keyboard"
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
              :active="!!status.keyboardRequested"
              :aria-pressed="!!status.keyboardRequested"
              @pointerdown.prevent
              @click="toggleKeyboard"
            />
          </template>
          <template #composer>
            <UButton
              class="terminal-composer-toggle"
              icon="i-lucide-square-pen"
              :class="{ 'has-draft': composerDraft }"
              :title="composerLabel"
              :aria-label="composerLabel"
              :active="composerOpen"
              :aria-pressed="composerOpen"
              @pointerenter="prefetchSurfaces"
              @focus="prefetchSurfaces"
              @pointerdown.prevent
              @click="toggleComposer"
            />
          </template>
          <template #assets>
            <UButton
              class="terminal-assets-toggle"
              icon="i-lucide-package"
              :class="{ 'has-draft': assetsUnseen }"
              :title="t('assets.title')"
              :aria-label="t('assets.title')"
              :active="assetsOpen"
              :aria-pressed="assetsOpen"
              @pointerenter="prefetchSurfaces"
              @focus="prefetchSurfaces"
              @pointerdown.prevent
              @click="toggleAssets"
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
        </CardHeaderActions>
      </template>
    </CardHeader>
    <div
      v-if="app"
      v-card-control
      :inert="mobilePreview || editing || undefined"
      class="capture-toolbar"
    >
      <span
        class="capture-title"
        :class="{ 'capture-error': captureError }"
        :role="captureError ? 'alert' : undefined"
        :title="captureError || app.title"
      >
        {{ captureError || app.title }}
      </span>
      <UButton
        type="button"
        color="neutral"
        variant="ghost"
        :size="mobileFocus ? 'sm' : 'xs'"
        :ui="captureButtonUi"
        :icon="showApp ? 'i-lucide-terminal' : 'i-lucide-globe'"
        :label="t(showApp ? 'terminal.capture.terminal' : 'terminal.capture.app')"
        :title="t(showApp ? 'terminal.capture.terminal' : 'terminal.capture.app')"
        :aria-label="t(showApp ? 'terminal.capture.terminal' : 'terminal.capture.app')"
        :disabled="status.status !== 'connected' || closed || maximizedElsewhere"
        @click="showApp ? returnToTerminal() : activateApp()"
      />
      <UButton
        type="button"
        color="neutral"
        variant="ghost"
        :size="mobileFocus ? 'sm' : 'xs'"
        :ui="captureButtonUi"
        icon="i-lucide-external-link"
        :label="t('terminal.capture.open')"
        :title="t('terminal.capture.open')"
        :aria-label="t('terminal.capture.open')"
        @click="openApp"
      />
      <UButton
        type="button"
        color="neutral"
        variant="ghost"
        :size="mobileFocus ? 'sm' : 'xs'"
        :ui="captureButtonUi"
        icon="i-lucide-square"
        :label="t('terminal.capture.stop')"
        :title="t('terminal.capture.stop')"
        :aria-label="t('terminal.capture.stop')"
        :loading="stoppingApp"
        :disabled="stoppingApp"
        @click="stopCapturedApp"
      />
    </div>
    <div class="terminal-body">
      <!-- A captured app takes its first click on CardContent's layer, as any frame does. -->
      <CardContent
        v-if="app"
        v-show="showApp && trustedApp"
        ref="captureContent"
        v-model:active="captureActive"
        class="capture-body"
        layer
        :label="app.title"
        :read-only="mobilePreview"
        :disabled="editing"
      >
        <div ref="captureHost" class="capture-host" />
      </CardContent>
      <CardContent
        v-if="showApp && !trustedApp"
        class="capture-trust-prompt"
        :tabindex="null"
        :disabled="mobilePreview || editing"
      >
        <UIcon name="i-lucide-globe" class="size-8" />
        <span>{{ app?.title }}</span>
        <UButton v-if="!mobilePreview" color="neutral" variant="outline" @click="activateApp">
          {{ t('terminal.capture.app') }}
        </UButton>
      </CardContent>
      <!-- The terminal's own input holds focus; its wheel goes to the program it runs. -->
      <CardContent
        v-if="keepTerminal"
        ref="hostContent"
        class="terminal-host"
        :class="{
          'terminal-paused': maximizedElsewhere,
          'terminal-drop-target': status.draggingFile,
        }"
        :tabindex="null"
        :read-only="mobilePreview"
        :disabled="closed || showApp"
        :wheel="terminalConsumesWheel"
        @pointerdown="contentPointerDown"
      >
        <div ref="transitionSurface" class="terminal-transition-surface mica" aria-hidden="true" />
      </CardContent>
      <Transition name="terminal-composer">
        <TerminalDropDown
          v-if="assetsOpen && showAssets"
          ref="assetsDropDown"
          class="terminal-assets"
          storage="canvas:assets-height"
          :label="t('assets.title')"
          :mobile="data.mobile"
          @close="closeAssets(true)"
        >
          <AssetTimeline
            class="terminal-assets-list"
            compact
            raised
            :focus="assetsFocus"
            :focus-seq="assetsFocusSeq"
            :since="assetsShownAt"
            :window="{ runtimeId: data.runtimeId, windowId: data.windowId }"
          />
        </TerminalDropDown>
      </Transition>
      <Transition name="terminal-composer">
        <TerminalComposer
          v-if="composerOpen && canCompose"
          :target="composerTarget()"
          :can-send="canSendComposer"
          :mobile="data.mobile"
          :hold-keyboard="data.mobile ? holdKeyboardForPicker : undefined"
          :hold-input="holdInput"
          :error="composerError"
          @close="closeComposer(true)"
          @send="sendComposer"
          @edited="composerError = ''"
          @keyboard="composerKeyboard"
        />
      </Transition>
      <PaneContextMenu
        :host="host"
        :enabled="
          !showApp &&
          keepTerminal &&
          !mobilePreview &&
          !closed &&
          !maximizedElsewhere &&
          !status.transitioning &&
          status.status === 'connected'
        "
        :allows-menu="allowsContextMenu"
        :lookup="paneContext"
        :action="paneAction"
      />
      <TerminalSettingsDialog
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
      <TerminalAutomation
        v-if="!closed"
        :runtime-id="data.runtimeId"
        :window-id="data.windowId"
        :read-only="mobilePreview"
      />
      <div v-if="status.draggingFile" class="terminal-file-drop" aria-hidden="true">
        {{ t('terminal.upload.drop') }}
      </div>
      <div
        v-if="noteDrag || fileDrag"
        class="terminal-file-drop terminal-note-drop"
        :class="{ 'note-drop-unavailable': !noteDropAvailable }"
        aria-hidden="true"
      >
        {{
          !noteDropAvailable
            ? noteDropLabel
            : fileDrag
              ? t(status.fileReading ? 'fileTransfer.preparing' : 'fileTransfer.drop')
              : noteDropLabel
        }}
      </div>
      <span v-if="status.upload?.rejected" class="terminal-notice copy-failed" role="alert">
        {{ status.upload.rejected }}
      </span>
      <span v-if="status.fileReading && !fileDrag" class="terminal-notice" role="status">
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
        v-if="data.available && maximizedElsewhere"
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
          :disabled="status.status !== 'connected' || status.presentation?.lease === undefined"
          @click.stop="terminal?.cancelMaximized()"
        >
          {{ t('terminal.action.cancelMaximized') }}
        </UButton>
      </div>
      <div v-if="closed" class="terminal-closed" role="status">{{ t('terminal.closed') }}</div>
      <div v-else-if="!keepTerminal" class="terminal-unavailable">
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
          @click.stop="action('reconnect')"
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
    <div
      v-if="mobilePreview && !closed && !editing"
      class="terminal-preview-button outline-primary/25 -outline-offset-3 focus-visible:outline-3"
      role="button"
      tabindex="0"
      :aria-label="t('terminal.action.openWindow', { name: label })"
      @pointerdown="previewStart"
      @pointermove="previewMove"
      @pointerup="previewEnd"
      @pointercancel="clearPreviewTap"
      @click.stop.prevent="previewClick"
      @keydown.enter.stop.prevent="action('focus')"
      @keydown.space.stop.prevent="action('focus')"
    />
    <MobileKeyboard
      v-if="mobileFocus && !showApp"
      :session-key="`${data.runtimeId}/${data.windowId}`"
      :disabled="!data.available || status.status !== 'connected' || maximizedElsewhere"
      :modifiers="modifiers"
      :touch-mode="status.touchMode || 'scroll'"
      :keyboard-mode="status.keyboardMode || 'system'"
      :keyboard-open="!!status.keyboardRequested"
      :composing="!!status.keyboardComposer"
      :deck="!!status.keyboardDeck"
      :read-text="readText"
      :copy-text="copyText"
      :prepare-files="prepareFiles"
      @switch-keyboard="switchKeyboard"
      @key="mobileKey"
      @modifiers="mobileModifiers"
      @mode="mobileMode"
      @pointer="mobilePointer"
      @composer="openComposer"
      @reading="reading"
    />
  </article>
  <CardLayoutControls
    :id="id"
    :label="label"
    :kind="app ? 'app' : 'terminal'"
    :width="data.width"
    :height="data.height"
  />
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
.closed .terminal-actions {
  opacity: 1;
  pointer-events: auto;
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
.terminal-assets .terminal-assets-list {
  flex: 1;
  height: auto;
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
.terminal-transition :deep(.terminal-grid) {
  opacity: 0;
  pointer-events: none;
}
.terminal-card:not(.card-active) .terminal-host :deep(.terminal-grid) {
  cursor: inherit;
}
.terminal-card.card-active {
  --frame-rest: color-mix(in srgb, var(--program-color) 60%, var(--frame-contrast));
}
.terminal-card.card-active.program-unknown {
  --frame-rest: var(--ui-text-toned);
}
.terminal-card.card-active .terminal-header {
  --terminal-tint: var(--terminal-active-tint);
}
/* The chips give way before the title does, and neither reaches the actions beside them. */
.terminal-chips {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 4px;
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
  gap: 10px;
}
.terminal-drop-target {
  outline: 1px solid var(--ui-primary);
  outline-offset: -3px;
  background: color-mix(in srgb, var(--ui-primary) 3%, transparent);
}
.terminal-note-drop {
  z-index: 5;
}
.terminal-note-drop.note-drop-unavailable {
  color: var(--ui-text-muted);
  background: var(--scrim);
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
  top: 6px;
  left: 8px;
  right: 8px;
}
.terminal-preview-button {
  position: absolute;
  inset: 0;
  z-index: 4;
  border-radius: inherit;
  pointer-events: auto;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}
.terminal-mobile-preview .terminal-host {
  pointer-events: none;
}
.terminal-mobile-preview .terminal-actions {
  visibility: hidden;
}
.terminal-mobile.focused {
  min-height: 0;
  border-radius: 0;
  box-shadow: none;
}
.terminal-mobile.focused .terminal-name {
  height: 44px;
  font-size: var(--text-base);
}
.terminal-mobile.focused {
  container-type: inline-size;
}
.terminal-mobile.focused :deep(.terminal-status-trigger) {
  min-width: 44px;
  min-height: 44px;
}
.terminal-mobile.focused .terminal-host {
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
.terminal-mobile-preview .capture-body,
.terminal-mobile-preview .capture-toolbar {
  pointer-events: none;
}
.terminal-mobile-preview .terminal-preview-button {
  z-index: 10;
}
.capture-trust-prompt {
  position: absolute;
  inset: 0;
  z-index: 6;
  background: var(--surface);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  color: var(--ui-text-muted);
}
.capture-toolbar {
  container: capture-toolbar / inline-size;
  flex: 0 0 var(--capture-toolbar-height);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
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
.capture-body {
  position: absolute;
  z-index: 5;
  inset: 0;
  background: var(--paper);
}
.capture-host,
.capture-body :deep(.capture-frame) {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
.terminal-mobile.focused .capture-toolbar {
  flex-basis: 44px;
}
.terminal-mobile.focused .capture-toolbar :deep(.capture-action) {
  min-width: 44px;
  min-height: 44px;
  justify-content: center;
}
@container capture-toolbar (width > 420px) {
  .capture-toolbar :deep(.capture-action-icon:not(.animate-spin)) {
    display: none;
  }
}
@container capture-toolbar (width <= 420px) {
  .capture-toolbar :deep(.capture-action-label) {
    display: none;
  }
}
</style>
