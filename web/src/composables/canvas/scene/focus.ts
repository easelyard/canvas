import type { WindowTarget } from '../../../utils/workspace/completion-focus.ts'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { apiContext, apiRevision, isCurrentApi } from '../../../api/api.ts'
import { cardMenuOpen } from '../card-menu.ts'
import { useDocumentFocus } from '../../document-focus.ts'
import { contentFontReady } from '../../settings/content-font.ts'
import { hideMobileKeyboard } from '../../terminal/mobile-keyboard.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'
import {
  prepareTerminalReadFocus,
  setTerminalReadFocus,
} from '../../terminal/terminal-read-focus.ts'
import type { AssetCanvasNode, NoteCanvasNode, TerminalCanvasNode } from '../../../api/types.ts'
import type {
  CardFocusRequest,
  CardFocusRequests,
  CardKind,
  CardRef,
  CardSurface,
} from '../card-activation.ts'
import type { CanvasScene } from './scene.ts'

/**
 * What holds the user's attention: the maximized card, the terminal they last chose, and the one
 * focus request waiting for a card to take focus. Leaving a maximized card by restoring it keeps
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
  const selected = shallowRef<WindowTarget>()
  /** The one focus request waiting for its card to mount or become ready. */
  const request = shallowRef<CardFocusRequest>()
  let requestSettled: ((taken: boolean) => void) | undefined
  function endRequest(taken: boolean) {
    const current = request.value
    request.value = undefined
    const settle = requestSettled
    requestSettled = undefined
    if (current) settle?.(taken)
  }
  const requests: CardFocusRequests = {
    request,
    settle(value) {
      if (request.value === value) endRequest(true)
    },
  }
  const overlay = ref<HTMLElement>()
  const { activeElement, windowFocused } = useDocumentFocus()

  watch(card, (value) => {
    if (cardId.value && !value) void dismissCard()
  })

  /** Reading follows the terminal the user is actually looking at and able to type into. */
  const logical = computed<WindowTarget | undefined>(() => {
    if (
      !session.authenticated ||
      !workspace.pageVisible ||
      !windowFocused.value ||
      shell.modalOpen ||
      scene.menus.minimap.value ||
      cardMenuOpen.value ||
      activeElement.value?.closest('[role="menu"]') ||
      shell.sidebarOpen ||
      shell.connectionsOpen ||
      shell.featurePage ||
      cardId.value
    )
      return
    return terminal.value && selected.value && terminal.value.id !== selected.value.terminalId
      ? { terminalId: terminal.value.id }
      : selected.value
  })
  watch(logical, (value) => setTerminalReadFocus(value), { flush: 'sync', immediate: true })

  /** Give up content focus and any request for it: the user has moved on. */
  function clearContent() {
    selected.value = undefined
    endRequest(false)
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('.card-content')) active.blur()
    hideMobileKeyboard()
  }
  watch([scene.route.canvasId, apiRevision], clearContent, { flush: 'sync' })

  function blurOverlay() {
    const active = document.activeElement
    if (active instanceof HTMLElement && overlay.value?.contains(active)) active.blur()
  }
  /**
   * Ask the matching card to take focus, once it is mounted and can. Resolves true when a card
   * took it, false when the request was replaced or given up first.
   */
  function requestFocus(card: CardRef, surface: CardSurface, control?: string) {
    endRequest(false)
    request.value = control ? { card, surface, control } : { card, surface }
    return new Promise<boolean>((resolve) => {
      requestSettled = resolve
    })
  }
  // A press or key anywhere ends a request no card has taken yet: the user has gone elsewhere.
  useEventListener(
    window,
    ['pointerdown', 'keydown'],
    () => {
      endRequest(false)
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
    if (node && !shell.mobile && onCanvas({ kind: node.type as CardKind, id: node.id }))
      requestFocus({ kind: node.type as CardKind, id: node.id }, 'canvas')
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
  function maximizeTerminal(node: TerminalCanvasNode) {
    shell.closePanels()
    scene.camera.save()
    if (selected.value?.terminalId !== node.id) selected.value = { terminalId: node.id }
    terminal.value = node
    if (!shell.mobile) requestFocus({ kind: 'terminal', id: node.id }, 'maximized')
  }
  function maximizeCard(id: string) {
    const node = scene.canvas.value?.nodes.find(
      (item) => item.id === id && item.type !== 'terminal',
    )
    if (!node) return
    shell.closePanels()
    hideMobileKeyboard()
    scene.camera.save()
    cardId.value = id
    if (!shell.mobile) requestFocus({ kind: node.type as CardKind, id }, 'maximized')
  }
  /** Leaving a canvas drops its maximized card without restoring the old graph beneath it. */
  function reset() {
    terminal.value = null
    cardId.value = ''
    endRequest(false)
  }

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

  function select(event: Event) {
    if (scene.layout.editing.value) return
    if (!(event.target instanceof Element) || (event instanceof PointerEvent && event.button !== 0))
      return
    if (event.target.closest('.card-header-actions, [role="menu"]')) return
    const element =
      event.target.closest<HTMLElement>('.terminal-card') ||
      (event instanceof KeyboardEvent &&
      ['Enter', ' '].includes(event.key) &&
      event.target.matches('.vue-flow__node')
        ? event.target.querySelector<HTMLElement>('.terminal-card')
        : undefined)
    if (element?.dataset.runtimeId && element.dataset.terminalId) {
      if (
        element.classList.contains('terminal-mobile-preview') ||
        element.dataset.presentation === 'paused' ||
        element.dataset.connectionStatus === 'closed'
      )
        return
      const target = {
        terminalId: element.dataset.terminalId,
      }
      if (event instanceof PointerEvent && event.target.closest('.terminal-host'))
        prepareTerminalReadFocus(target)
      selected.value = target
    } else if (event.target.closest('.note-card, .file-card, .vue-flow__pane, .empty-state'))
      selected.value = undefined
  }
  useEventListener(window, 'keydown', select, { capture: true, passive: true })

  return {
    terminal,
    cardId,
    card,
    maximized,
    workspaceInert,
    selected,
    select,
    requests,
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
