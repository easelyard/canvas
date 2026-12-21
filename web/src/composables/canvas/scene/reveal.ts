import type { TerminalRef } from '../../../../../shared/ids.ts'
import type { Node } from '@vue-flow/core'
import { computed, nextTick, shallowRef, watch } from 'vue'
import { apiContext, isCurrentApi } from '../../../api/api.ts'
import { activeInstance } from '../../instances/instances.ts'
import { notificationSurface } from '../../notifications/notification-surface.ts'
import { notificationTarget } from '../../../utils/notifications/notification-model.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'
import { windowAutomation } from '../../terminal/window-automation.ts'
import { terminalReadFocus } from '../../terminal/terminal-read-focus.ts'
import { capturedApp } from '../../terminal/capture.ts'
import { focusPane, focusWindow } from '../../terminal/terminals.ts'
import { terminalIdentityKey } from '../../../utils/terminal/terminal-identity.ts'
import { resolveAssetPushAction } from '../../../utils/files/asset-push-target.ts'
import { lastWindowCanvas, useWindowCanvasHistory } from '../../workspace/window-canvas.ts'
import type { WindowTarget } from '../../../utils/workspace/completion-focus.ts'
import type { CanvasNotification } from '../../../../../shared/notification.ts'
import {
  adjacentCanvas,
  canvasAnchor,
  type CanvasAnchor,
  type CanvasDirection,
} from '../../../utils/canvas/canvas-jump.ts'
import { isTerminalNode, type TerminalCanvasNode } from '../../../api/types.ts'
import type { FeaturePage } from '../../../stores/shell.ts'
import type { CanvasScene } from './scene.ts'

type JumpFocus = 'terminal' | 'button' | undefined
const FOCUS_ATTEMPTS = 30

/** Going to a particular window: from a notification, the sidebar, or a card's canvas jump. */
export function useWindowReveal(scene: CanvasScene) {
  const { workspace, shell, flow } = scene
  const { findNode, getViewport, getNodesInitialized } = flow
  /** A window to bring into view on a canvas, once that canvas and its nodes are there. */
  const reveal = shallowRef<{ canvasId: string; target: WindowTarget; pending: boolean }>()
  /** A named pane can belong to a terminal that is still mounting. */
  const focus = shallowRef<{ target: WindowTarget; requested?: boolean }>()
  /** A card's jump to its neighbouring canvas keeps that window fixed on screen. */
  const jumping = shallowRef<{
    canvasId: string
    anchor: CanvasAnchor
    focus: JumpFocus
    direction: CanvasDirection
  }>()
  /** An Asset push opened directly inside its focused or maximized terminal's drop-down. */
  const terminalAssets = shallowRef<{
    mode: 'maximized' | 'canvas'
    terminalId: string
    assetId: string
    seq: number
  }>()
  const assetFocus = shallowRef<{ focus: string; focusSeq: number }>()
  watch(
    () => shell.featurePage,
    () => {
      assetFocus.value = undefined
    },
  )
  let assetRevealSeq = 0
  let intent = 0

  function cancel() {
    intent++
    reveal.value = undefined
    if (focus.value && focus.value.target === scene.focus.selected.value)
      scene.focus.selected.value = undefined
    focus.value = undefined
    terminalAssets.value = undefined
  }
  /** Whether a notification may take the user elsewhere right now. */
  const available = computed(
    () =>
      !scene.layout.busy.value &&
      (!notificationSurface.value ||
        (!!notificationSurface.value.closest('.overlay-root') &&
          shell.settingsOpen &&
          !shell.dialogOpen)),
  )
  function prepare() {
    if (!available.value) return false
    scene.focus.clearContent()
    scene.dialogs.closeSettings()
    return true
  }
  function online(target: TerminalRef) {
    const listing = workspace.terminalFor(target.terminalId)?.listing
    return listing?.status === 'online' && !listing.error
  }
  /** Whether the canvas shows the window: Overview every one, the Working set the recent ones it lists. */
  const holds = (canvasId: string, target: TerminalRef) =>
    canvasId === 'overview' ||
    (canvasId === 'working-set' && workspace.workingSetIds.has(target.terminalId)) ||
    !!workspace.canvases
      .find((canvas) => canvas.id === canvasId)
      ?.nodes.some((node) => isTerminalNode(node) && node.id === target.terminalId)

  /** Open a window's card on a canvas that holds it, then focus its terminal. */
  async function goTo(canvasId: string, target: WindowTarget) {
    const context = apiContext()
    if (!(await scene.layout.leave()) || !isCurrentApi(context) || !prepare()) return
    cancel()
    const started = intent
    if (canvasId === scene.route.canvasId.value) await scene.focus.close()
    if (!isCurrentApi(context) || started !== intent) return
    if (!online(target) || !holds(canvasId, target)) return
    reveal.value = { canvasId, target, pending: true }
    shell.closePanels()
    if (shell.featurePage || canvasId !== scene.route.canvasId.value) return scene.visit(canvasId)
    scene.morph.cancel()
    scene.graph.rebuild()
    await nextTick()
    if (isCurrentApi(context) && started === intent) void show()
  }
  /** The canvas where this browser last used the window; Overview if it never has. */
  async function goToWindow(target: WindowTarget) {
    if (!workspace.state) return
    await goTo(
      lastWindowCanvas(
        terminalIdentityKey(activeInstance.value.id, target.terminalId),
        target.terminalId,
        workspace.canvases,
      ),
      target,
    )
  }
  /** Centre the revealed window (maximize it on touch) once its card is measured. */
  async function show(animate = true) {
    const request = reveal.value
    if (
      !request?.pending ||
      request.canvasId !== scene.route.canvasId.value ||
      scene.camera.restoring() ||
      scene.route.request.value ||
      scene.focus.maximized.value
    )
      return
    const card = findNode(request.target.terminalId)
    if (!card) {
      cancel()
      return
    }
    if (!getNodesInitialized.value.some((node) => node.id === card.id)) return
    const settled = (reveal.value = { ...request, pending: false })
    // Touch cards stay read-only: frame the card, then let the maximized view own interaction.
    if (!(await scene.camera.show(card, animate && !shell.mobile)) || reveal.value !== settled)
      return
    if (windowAutomation(card.id)?.takeover || capturedApp(card.id)?.visible) return
    requestFocus(request.target)
    if (shell.mobile) scene.cards.terminalAction('focus', card.id)
  }
  /** Open the notification's window maximized where the user is, without changing canvas. */
  async function open(event: CanvasNotification) {
    if (!(await scene.layout.leave()) || !prepare()) return
    cancel()
    const found = notificationTarget(event, workspace.topology)
    if (!found) return
    const context = apiContext(),
      started = intent
    await scene.focus.close()
    if (!isCurrentApi(context) || started !== intent) return
    const window = { terminalId: found.window.id, paneId: found.pane?.id }
    const placed = scene.canvas.value?.nodes.find(
      (node): node is TerminalCanvasNode => isTerminalNode(node) && node.id === window.terminalId,
    )
    const node: TerminalCanvasNode = placed || {
      type: 'terminal',
      id: found.window.id,
      x: 0,
      y: 0,
      ...workspace.windowSize(window.terminalId),
    }
    requestFocus(window)
    scene.focus.maximizeTerminal(node)
  }
  async function goToNotification(event: CanvasNotification) {
    const found = notificationTarget(event, workspace.topology)
    if (found) await goToWindow({ terminalId: found.window.id, paneId: found.pane?.id })
  }
  /** Whether a canvas card sits wholly inside the visible stage, so it needs no camera move. */
  function cardInView(nodeId: string) {
    const surface = scene.surface.value
    const card = surface?.querySelector<HTMLElement>(
      `.vue-flow__node[data-id="${CSS.escape(nodeId)}"]`,
    )
    if (!surface || !card) return false
    const stage = surface.getBoundingClientRect()
    const box = card.getBoundingClientRect()
    const pad = 2
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.left >= stage.left - pad &&
      box.right <= stage.right + pad &&
      box.top >= stage.top - pad &&
      box.bottom <= stage.bottom + pad
    )
  }
  /** Opens a global Feature page cleanly: leaves layout editing, drops hidden focus and closes any overlay. */
  async function openFeaturePage(
    feature: FeaturePage,
    focusId?: string,
    options?: { fromNotice?: boolean },
  ) {
    if (!scene.view.features.includes(feature)) return
    if (options?.fromNotice && !available.value) return
    const context = apiContext()
    if (options?.fromNotice) scene.dialogs.closeSettings()
    shell.closePanels()
    await scene.camera.save()
    if (!isCurrentApi(context)) return
    await scene.route.feature(feature, feature === 'assets' ? undefined : focusId)
    if (feature === 'assets' && shell.featurePage === 'assets' && isCurrentApi(context))
      assetFocus.value = focusId ? { focus: focusId, focusSeq: ++assetRevealSeq } : undefined
  }
  /** Opens the global Assets page on `assetId`, closing any maximized overlay first. */
  async function openAssetPage(assetId: string) {
    await openFeaturePage('assets', assetId)
  }
  /** Opens an Asset push notice in its focused/maximized terminal, or in the global Assets page. */
  async function openAssetNotice(notice: CanvasNotification) {
    if (!available.value) return
    const context = apiContext()
    const target = notice.terminalId ? { terminalId: notice.terminalId } : undefined
    const maximizedTerminal = scene.focus.terminal.value
    const canvasCard =
      !scene.focus.maximized.value && target ? findNode(target.terminalId) : undefined
    const terminalClosed = maximizedTerminal
      ? !!scene.graph.terminalData(maximizedTerminal).closed
      : !!canvasCard?.data.closed
    const terminalCanShowAssets =
      !!target && !terminalClosed && !capturedApp(target.terminalId)?.visible
    const action = resolveAssetPushAction({
      assetsEnabled: scene.view.features.includes('assets'),
      notice,
      maximizedTerminal: maximizedTerminal
        ? { terminalId: maximizedTerminal.id }
        : maximizedTerminal,
      maximizedCard: !!scene.focus.cardId.value,
      selectedTerminal: scene.focus.selected.value,
      featurePageOpen: !!shell.featurePage,
      mobile: shell.mobile,
      layoutEditing: scene.layout.editing.value,
      panelOpen: shell.sidebarOpen || shell.connectionsOpen,
      canvasHasTerminal: !!canvasCard,
      terminalCanShowAssets,
    })
    if (action.kind === 'ignore') return
    if (action.kind === 'terminal-dropdown') {
      scene.dialogs.closeSettings()
      shell.closePanels()
      if (action.mode === 'canvas' && canvasCard) {
        const started = ++intent
        if (!cardInView(canvasCard.id) && !(await scene.camera.show(canvasCard))) return
        if (
          !isCurrentApi(context) ||
          started !== intent ||
          scene.focus.maximized.value ||
          shell.featurePage
        )
          return
      }
      terminalAssets.value = {
        mode: action.mode,
        terminalId: action.terminalId,
        assetId: action.assetId,
        seq: ++assetRevealSeq,
      }
      return
    }
    await openFeaturePage('assets', action.assetId, { fromNotice: true })
  }
  /** Opens any notification: an Asset push, an Automation session, or a terminal window. */
  async function openNotice(notice: CanvasNotification) {
    if (notice.assetId) {
      await openAssetNotice(notice)
      return
    }
    if (notice.sessionId) {
      await openFeaturePage('automation', notice.sessionId, { fromNotice: true })
      return
    }
    await open(notice)
  }
  function requestFocus(target: WindowTarget) {
    focus.value = { target }
    scene.focus.selected.value = target
  }
  // A terminal may mount after navigation. Ask once and wait for its native focus.
  watch(
    [
      focus,
      terminalReadFocus,
      () => focus.value && liveTerminalMetadata.value.get(focus.value.target.terminalId)?.bootId,
    ],
    async ([request, ready]) => {
      if (!request || request.target !== scene.focus.selected.value) return
      const { terminalId, paneId } = request.target
      if (windowAutomation(terminalId)?.takeover) return cancel()
      if (ready?.terminalId === terminalId && focusWindow(terminalId)) {
        focus.value = undefined
        scene.focus.selected.value = { terminalId }
      } else if (paneId && !request.requested) {
        const action = focusPane(terminalId, paneId)
        if (!action) return
        request.requested = true
        try {
          await action
        } catch {
          if (focus.value === request) cancel()
        }
      }
    },
    { flush: 'post' },
  )

  /** Follow a window to the previous or next canvas that also shows it. */
  function jump(nodeId: string, direction: CanvasDirection, focusAfter: JumpFocus) {
    const node = scene.graph.terminalOf(nodeId),
      card = findNode(nodeId)
    if (!node || !card || scene.focus.maximized.value) return
    const next = adjacentCanvas(
      workspace.windowCanvases(node.id),
      scene.route.canvasId.value,
      direction,
    )
    if (!next) return
    const anchor = canvasAnchor({ terminalId: node.id }, card.position, getViewport())
    jumping.value = { canvasId: next.id, anchor, focus: focusAfter, direction }
    void scene.visit(next.id, { anchor })
  }
  function finishJump(card: Node) {
    const done = jumping.value
    jumping.value = undefined
    if (!done || done.canvasId !== scene.route.canvasId.value) return
    scene.presence.activity(card.id)
    const { terminalId } = done.anchor
    scene.focus.selected.value = { terminalId }
    if (!done.focus) return
    // The cached terminal moves into the destination card; keep keyboard context there.
    const restore = (attempt = 0) => {
      if (
        jumping.value ||
        scene.route.canvasId.value !== done.canvasId ||
        scene.focus.maximized.value
      )
        return
      const button = document.querySelector<HTMLButtonElement>(
        `.vue-flow__node[data-id="${CSS.escape(card.id)}"] .card-${done.direction}-canvas`,
      )
      const focused =
        done.focus === 'terminal'
          ? focusWindow(terminalId)
          : !!button &&
            ((button.disabled ? button.closest<HTMLElement>('.vue-flow__node') : button)?.focus({
              preventScroll: true,
            }),
            true)
      if (!focused && attempt < FOCUS_ATTEMPTS) requestAnimationFrame(() => restore(attempt + 1))
    }
    restore()
  }

  // Remember which canvas each native window was last used on.
  useWindowCanvasHistory(
    () => {
      const element = scene.focus.activeElement.value
      if (
        scene.layout.editing.value ||
        !workspace.pageVisible ||
        !scene.focus.windowFocused.value ||
        !element?.matches('.terminal-desktop-input, .terminal-mobile-input')
      )
        return
      const card = element.closest<HTMLElement>('.terminal-card'),
        terminalId = card?.dataset.terminalId
      if (!terminalId || !workspace.state) return
      // A notification may maximize a window on a canvas that has no card for it.
      if (scene.kind.value === 'working-set' || !holds(scene.route.canvasId.value, { terminalId }))
        return
      return terminalIdentityKey(activeInstance.value.id, terminalId)
    },
    () => scene.route.canvasId.value,
    scene.focus.activeElement,
  )

  return {
    available,
    terminalAssets,
    cancel,
    goTo,
    goToWindow,
    goToNotification,
    open,
    openNotice,
    openAssetPage,
    openFeaturePage,
    assetFocus,
    show,
    jump,
    finishJump,
    cancelJump() {
      jumping.value = undefined
    },
    /** The window a canvas is asked to keep visible: a pending reveal or an arriving jump. */
    target(canvasId: string, includeJump = true): TerminalRef | undefined {
      if (reveal.value?.canvasId === canvasId) return reveal.value.target
      if (includeJump && jumping.value?.canvasId === canvasId) return jumping.value.anchor
    },
    /** Input anywhere but the revealed card gives up the reveal. */
    interacted(event: Event) {
      const card =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.terminal-card')
          : undefined
      const target = reveal.value?.target
      if (!target || card?.dataset.terminalId !== target.terminalId) cancel()
    },
  }
}
export type WindowReveal = ReturnType<typeof useWindowReveal>
