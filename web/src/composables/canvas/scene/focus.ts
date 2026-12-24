import type { TerminalRef } from '../../../../../shared/ids.ts'
import type { WindowTarget } from '../../../utils/workspace/completion-focus.ts'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { apiContext, apiRevision, isCurrentApi } from '../../../api/api.ts'
import { cardMenuOpen } from '../card-menu.ts'
import { useDocumentFocus } from '../../document-focus.ts'
import { contentFontReady } from '../../settings/content-font.ts'
import { hideMobileKeyboard } from '../../terminal/mobile-keyboard.ts'
import { windowAutomation } from '../../terminal/window-automation.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'
import {
  prepareTerminalReadFocus,
  setTerminalReadFocus,
} from '../../terminal/terminal-read-focus.ts'
import type { AssetCanvasNode, NoteCanvasNode, TerminalCanvasNode } from '../../../api/types.ts'
import {
  cardRoot,
  useCardViews,
  type CardFocusRequest,
  type CardRef,
  type CardSurface,
} from '../card-focus.ts'
import type { CanvasScene } from './scene.ts'

/**
 * What holds the user's attention: the maximized card, the terminal they last chose, and the card
 * that has or is to take focus (useCardViews). Leaving a maximized card by restoring it keeps
 * the terminal chosen and hands focus back to the same card on the canvas; dismissing a card
 * gives up its content and chosen terminal instead.
 */
export function useCardFocus(scene: CanvasScene) {
  const { workspace, shell, session, edits } = scene
  /** The maximized terminal. It may be a window the current canvas holds no card for. */
  const terminal = ref<TerminalCanvasNode | null>(null)
  /** The maximized note or file card. */
  const cardId = ref('')
  const card = computed(() =>
    scene.canvas.value?.nodes.find(
      (node): node is NoteCanvasNode | AssetCanvasNode =>
        node.id === cardId.value && node.type !== 'terminal',
    ),
  )
  const maximized = computed(() => !!terminal.value || !!cardId.value)
  // Maximized notes and files block the underlying workspace once their content can mount.
  const workspaceInert = computed(() => (contentFontReady.value && !!card.value) || undefined)
  /** The terminal chosen by pointer or keyboard; it keeps logical focus between inputs. */
  const selected = shallowRef<TerminalRef>()
  const views = useCardViews()
  const overlay = ref<HTMLElement>()
  const { activeElement, windowFocused } = useDocumentFocus()

  watch(card, (value) => {
    if (cardId.value && !value) void dismissCard()
  })

  /** Reading follows the terminal the user is actually looking at and able to type into. */
  const logical = computed<WindowTarget | undefined>(() => {
    const pip = scene.pip.current.value
    if (scene.pip.focused.value && pip?.node.type === 'terminal') return { terminalId: pip.node.id }
    if (
      !session.authenticated ||
      !workspace.pageVisible ||
      !windowFocused.value ||
      shell.modalOpen ||
      scene.minimapOpen.value ||
      cardMenuOpen.value ||
      activeElement.value?.closest('[role="menu"]') ||
      shell.sidebarOpen ||
      shell.connectionsOpen ||
      shell.featurePage ||
      cardId.value
    )
      return
    if (!selected.value) return
    const terminalId = terminal.value?.id ?? selected.value.terminalId
    // While a pane is on its way to being the focused one, the one it replaces is not being read.
    const { card, paneId } = views.request.value ?? {}
    return { terminalId, paneId: card?.id === terminalId ? paneId : undefined }
  })
  watch(logical, (value) => setTerminalReadFocus(value), { flush: 'sync', immediate: true })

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
    const node = scene.flow.findNode(ref.id)
    return !!node && node.type === ref.kind
  }
  /** Leave a maximized terminal for the canvas, handing focus back to its card there. */
  async function restoreTerminal() {
    const node = terminal.value
    if (!node) return
    terminal.value = null
    blurOverlay()
    hideMobileKeyboard()
    if (!shell.mobile && onCanvas({ kind: 'terminal', id: node.id }))
      requestFocus({ kind: 'terminal', id: node.id }, 'canvas')
    await restoreCamera()
  }
  /** Leave a maximized note or file for the canvas, handing focus back to its card there. */
  async function restoreCard() {
    const node = card.value
    if (!cardId.value) return
    cardId.value = ''
    blurOverlay()
    hideMobileKeyboard()
    void edits.flushNotes(scene.route.canvasId.value)
    if (node && !shell.mobile && onCanvas({ kind: node.type, id: node.id }))
      requestFocus({ kind: node.type, id: node.id }, 'canvas')
    await restoreCamera()
  }
  /** Give up a maximized terminal's content: it closed, left the canvas, or another card replaces it. */
  async function dismissTerminal() {
    terminal.value = null
    clearContent()
    blurOverlay()
    await restoreCamera()
  }
  /** Give up a maximized note or file's content, as when it was removed or hidden. */
  async function dismissCard() {
    clearContent()
    blurOverlay()
    void edits.flushNotes(scene.route.canvasId.value)
    cardId.value = ''
    await restoreCamera()
  }
  /** Drop any maximized card without handing focus back to the canvas beneath it. */
  async function dismiss() {
    if (cardId.value) await dismissCard()
    if (terminal.value) await dismissTerminal()
  }
  function maximizeTerminal(node: TerminalCanvasNode, paneId?: string) {
    if (windowAutomation(node.id)?.takeover) return
    if (scene.pip.holds(node.id)) scene.pip.close()
    shell.closePanels()
    scene.camera.save()
    terminal.value = node
    requestFocus({ kind: 'terminal', id: node.id }, 'maximized', { paneId })
  }
  function maximizeCard(id: string) {
    const node = scene.canvas.value?.nodes.find(
      (item) => item.id === id && item.type !== 'terminal',
    )
    if (!node) return
    if (scene.pip.holds(id)) scene.pip.close()
    shell.closePanels()
    hideMobileKeyboard()
    scene.camera.save()
    cardId.value = id
    if (!shell.mobile) requestFocus({ kind: node.type, id }, 'maximized')
  }
  /** Leaving a canvas drops its maximized card without restoring the old graph beneath it. */
  function reset() {
    terminal.value = null
    cardId.value = ''
    views.request.value = undefined
  }

  watch(
    () => terminal.value && windowAutomation(terminal.value.id)?.takeover,
    (held) => {
      if (held) void dismissTerminal()
    },
  )

  // The maximized window closed natively, or its card left this canvas.
  watch(
    () => terminal.value && liveTerminalMetadata.value.get(terminal.value.id) === null,
    (closed) => {
      if (closed) void dismissTerminal()
    },
  )
  const referenced = computed(
    () => !!scene.canvas.value?.nodes.some((node) => node.id === terminal.value?.id),
  )
  watch(referenced, (now, before) => {
    if (before && !now && terminal.value && scene.custom.value) void dismissTerminal()
  })
  watch(
    () => workspace.discovered && !!terminal.value && !workspace.terminalFor(terminal.value.id),
    (gone) => {
      if (gone) void dismissTerminal()
    },
  )

  /** A press, or a key that acts, on a terminal chooses it; elsewhere on the canvas, none is chosen. */
  function select(event: PointerEvent | KeyboardEvent) {
    if (scene.layout.editing.value || !(event.target instanceof Element)) return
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
      const target = { terminalId: root.dataset.terminalId }
      if (event instanceof PointerEvent && event.target.closest('.terminal-host'))
        prepareTerminalReadFocus(target)
      selected.value = target
    } else if (root || event.target.closest('.vue-flow__pane, .empty-state'))
      selected.value = undefined
  }
  useEventListener(window, 'keydown', select, { capture: true, passive: true })
  useEventListener(document, 'keydown', views.enter, { capture: true })
  useEventListener(
    document,
    'mousedown',
    (event) => {
      if (!shell.mobile) views.holdFocus(event)
    },
    { capture: true },
  )

  return {
    terminal,
    // Notifications can open an unplaced terminal over a custom canvas.
    source: computed(() =>
      terminal.value && scene.custom.value && !referenced.value
        ? 'overview'
        : scene.route.canvasId.value,
    ),
    cardId,
    card,
    maximized,
    workspaceInert,
    selected,
    /** A press that is not the canvas's own (a modifier pan) chooses and activates its card. */
    press(event: PointerEvent) {
      select(event)
      if (!shell.mobile) views.press(event)
    },
    request: views.request,
    register: views.register,
    requestFocus,
    overlay,
    activeElement,
    windowFocused,
    clearContent,
    maximizeTerminal,
    maximizeCard,
    restoreTerminal,
    restoreCard,
    dismissTerminal,
    dismissCard,
    dismiss,
    reset,
  }
}
export type CardFocus = ReturnType<typeof useCardFocus>
