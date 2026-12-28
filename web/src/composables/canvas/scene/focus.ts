import type { TerminalRef } from '../../../../../shared/ids.ts'
import type { WindowTarget } from '../../../utils/workspace/completion-focus.ts'
import { computed, nextTick, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { apiContext, apiRevision, isCurrentApi } from '../../../api/api.ts'
import { cardMenuOpen } from '../card-menu.ts'
import { useDocumentFocus } from '../../document-focus.ts'
import { contentFontReady } from '../../settings/content-font.ts'
import { hideMobileKeyboard } from '../../terminal/mobile-keyboard.ts'
import {
  prepareTerminalReadFocus,
  setTerminalReadFocus,
} from '../../terminal/terminal-read-focus.ts'
import type {
  AssetCanvasNode,
  CanvasNode,
  NoteCanvasNode,
  TerminalCanvasNode,
} from '../../../api/types.ts'
import {
  cardRoot,
  useCardViews,
  type CardFocusRequest,
  type CardRef,
  type CardSurface,
} from '../card-focus.ts'
import { expandable, type ExpandedCard } from './expand.ts'
import type { CanvasScene } from './scene.ts'

/** Reading follows the terminal the user is actually looking at and able to type into. */
function useReadingFocus(
  scene: CanvasScene,
  selected: Ref<TerminalRef | undefined>,
  views: ReturnType<typeof useCardViews>,
  terminal: ComputedRef<TerminalCanvasNode | undefined>,
  card: ComputedRef<NoteCanvasNode | AssetCanvasNode | undefined>,
) {
  const { workspace, shell, session } = scene
  const { activeElement, windowFocused } = useDocumentFocus()
  function readingWindow() {
    return (
      session.authenticated &&
      workspace.pageVisible &&
      windowFocused.value &&
      !shell.modalOpen &&
      !scene.minimapOpen.value &&
      !cardMenuOpen.value &&
      !activeElement.value?.closest('[role="menu"]') &&
      !shell.sidebarOpen &&
      !shell.connectionsOpen &&
      !shell.featurePage &&
      !card.value
    )
  }
  const logical = computed<WindowTarget | undefined>(() => {
    const pip = scene.pip.current.value
    if (scene.pip.focused.value && pip?.node.type === 'terminal') return { terminalId: pip.node.id }
    if (!readingWindow() || !selected.value) return
    const terminalId = terminal.value?.id ?? selected.value.terminalId
    // While a pane is on its way to being the focused one, the one it replaces is not being read.
    const { card: waiting, paneId } = views.request.value ?? {}
    return { terminalId, paneId: waiting?.id === terminalId ? paneId : undefined }
  })
  watch(logical, (value) => setTerminalReadFocus(value), { flush: 'sync', immediate: true })
  return { activeElement, windowFocused }
}

/** Which terminal a press or key chooses, or clears the choice. */
function selectTarget(
  event: PointerEvent | KeyboardEvent,
): { terminalId: string } | null | undefined {
  if (!(event.target instanceof Element)) return
  if (event instanceof PointerEvent && event.button !== 0) return
  if (
    event instanceof KeyboardEvent &&
    (event.target.closest('.card-header-actions') ||
      (event.target.matches('.vue-flow__node') && !['Enter', ' '].includes(event.key)))
  )
    return
  const root = cardRoot(event.target)
  if (root?.dataset.terminalId) {
    if (
      root.classList.contains('mobile-card-preview') ||
      root.dataset.presentation === 'paused' ||
      root.dataset.connectionStatus === 'closed'
    )
      return
    return { terminalId: root.dataset.terminalId }
  }
  if (root || event.target.closest('.vue-flow__pane, .empty-state')) return null
  return undefined
}

/** The maximized card for a target, when the canvas can expand it. */
function placeMaximized(scene: CanvasScene, target: CanvasNode): ExpandedCard | undefined {
  const { id } = target
  const placed =
    !scene.custom.value || scene.canvas.value?.nodes.some((candidate) => candidate.id === id)
  const next = { node: target, source: placed ? scene.route.canvasId.value : 'overview' }
  if (!expandable(scene, next)) return
  if (scene.pip.holds(id)) scene.pip.close()
  scene.shell.closePanels()
  return next
}

/**
 * What holds the user's attention: the maximized card, the terminal they last chose, and the card
 * that has or is to take focus (useCardViews). Leaving a maximized card by restoring it keeps
 * the terminal chosen and hands focus back to the same card on the canvas; dismissing a card
 * gives up its content and chosen terminal instead.
 */
export function useCardFocus(scene: CanvasScene) {
  const { shell, edits } = scene
  const expanded = shallowRef<ExpandedCard>()
  /** The maximized card. A notice can maximize a terminal the current canvas holds no card for. */
  const node = computed<CanvasNode | undefined>(
    () => expanded.value && expandable(scene, expanded.value),
  )
  const terminal = computed<TerminalCanvasNode | undefined>(() =>
    node.value?.type === 'terminal' ? node.value : undefined,
  )
  const card = computed<NoteCanvasNode | AssetCanvasNode | undefined>(() =>
    node.value && node.value.type !== 'terminal' ? node.value : undefined,
  )
  const maximized = computed(() => !!node.value)
  // Maximized notes and files block the underlying workspace once their content can mount.
  const workspaceInert = computed(() => (contentFontReady.value && !!card.value) || undefined)
  /** The terminal chosen in this window by pointer or keyboard; it keeps logical focus between inputs. */
  const selected = shallowRef<TerminalRef>()
  const views = useCardViews()
  const overlay = ref<HTMLElement>()
  const { activeElement, windowFocused } = useReadingFocus(scene, selected, views, terminal, card)

  watch(node, (value) => {
    if (!value) void dismiss()
  })

  /** Give up content focus and any request for it: the user has moved on. */
  function clearContent() {
    selected.value = undefined
    views.request.value = undefined
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('.card-content')) active.blur()
    hideMobileKeyboard()
  }
  watch([scene.route.canvasId, apiRevision], clearContent, { flush: 'sync' })

  function blurOverlay() {
    const active = document.activeElement
    if (active instanceof HTMLElement && overlay.value?.contains(active)) active.blur()
  }
  /** Have the matching card take focus once it is mounted and can; a terminal is then the chosen one. */
  function requestFocus(
    card: CardRef,
    surface: CardSurface,
    options: Pick<CardFocusRequest, 'control' | 'paneId'> = {},
  ) {
    if (surface !== 'pip')
      selected.value = card.kind === 'terminal' ? { terminalId: card.id } : undefined
    views.request.value = { card, surface, ...options }
  }
  // A press or key anywhere ends a request no card has taken yet: the user has gone elsewhere.
  useEventListener(
    window,
    ['pointerdown', 'keydown'],
    () => {
      views.request.value = undefined
    },
    { capture: true, passive: true },
  )
  /** Back from a maximized card to the canvas, at the camera it had before. */
  async function restoreCamera() {
    const context = apiContext(),
      canvasId = scene.route.canvasId.value
    await nextTick()
    if (!isCurrentApi(context) || scene.route.canvasId.value !== canvasId || maximized.value) return
    await scene.camera.restore()
  }
  /** Whether the canvas shows a card for this reference, ready to take focus back. */
  function onCanvas(ref: CardRef) {
    const node = scene.nodes.find(ref.id)
    return !!node && node.type === ref.kind
  }
  /** Empty the maximized host. What was typed in a note is saved from there. */
  function release() {
    const shown = expanded.value
    expanded.value = undefined
    if (shown?.node.type === 'note') void edits.flushNotes(shown.source)
  }
  /** Leave the maximized card for the canvas, handing focus back to its card there. */
  async function restore() {
    const left = node.value
    if (!expanded.value) return
    release()
    blurOverlay()
    hideMobileKeyboard()
    if (left && !shell.mobile && onCanvas({ kind: left.type, id: left.id }))
      requestFocus({ kind: left.type, id: left.id }, 'canvas')
    await restoreCamera()
  }
  /** Drop the maximized card and its focus: it is gone, or something else takes its place. */
  async function dismiss() {
    if (!expanded.value) return
    clearContent()
    blurOverlay()
    release()
    await restoreCamera()
  }
  /** Show a card over the canvas; a terminal may be asked to show one of its panes. */
  function maximize(target: CanvasNode, paneId?: string) {
    const next = placeMaximized(scene, target)
    if (!next) return
    const { type, id } = target
    if (type !== 'terminal') hideMobileKeyboard()
    scene.camera.save()
    expanded.value = next
    // A touch layout reads a note or a file first; a tap in it brings the keyboard.
    if (type === 'terminal' || !shell.mobile)
      requestFocus({ kind: type, id }, 'maximized', { paneId })
  }
  /** Leaving a canvas drops its maximized card without restoring the old graph beneath it. */
  function reset() {
    release()
    views.request.value = undefined
  }

  /** A press, or a key that acts, on a terminal chooses it; elsewhere on the canvas, none is chosen. */
  function select(event: PointerEvent | KeyboardEvent) {
    if (scene.layout.editing.value) return
    const target = selectTarget(event)
    if (target === undefined) return
    if (target === null) selected.value = undefined
    else {
      if (
        event instanceof PointerEvent &&
        event.target instanceof Element &&
        event.target.closest('.terminal-host')
      )
        prepareTerminalReadFocus(target)
      selected.value = target
    }
  }
  useEventListener(window, 'keydown', select, { capture: true, passive: true })
  useEventListener(document, 'keydown', views.enter, { capture: true })
  /** A press on a card makes it active, in whichever window shows it. */
  function activate(event: PointerEvent) {
    if (!shell.mobile) views.press(event)
  }
  function holdFocus(event: MouseEvent) {
    if (!shell.mobile) views.holdFocus(event)
  }
  useEventListener(document, 'mousedown', holdFocus, { capture: true })

  return {
    expanded,
    node,
    terminal,
    card,
    maximized,
    workspaceInert,
    selected,
    /** A press that is not the canvas's own (a modifier pan) chooses and activates its card. */
    press(event: PointerEvent) {
      select(event)
      activate(event)
    },
    activate,
    holdFocus,
    request: views.request,
    register: views.register,
    requestFocus,
    overlay,
    activeElement,
    windowFocused,
    clearContent,
    maximize,
    restore,
    dismiss,
    reset,
  }
}
export type CardFocus = ReturnType<typeof useCardFocus>
