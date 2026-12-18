import { computed, nextTick, shallowRef, watch } from 'vue'
import type { Node } from '@vue-flow/core'
import { apiContext, isCurrentApi } from '../../../api/api.ts'
import { activeInstance } from '../../instances/instances.ts'
import { notificationSurface } from '../../notifications/notification-surface.ts'
import { notificationTarget } from '../../../utils/notifications/notification-model.ts'
import { terminalReadFocus } from '../../terminal/terminal-read-focus.ts'
import { capturedApp } from '../../terminal/capture.ts'
import { focusPane, focusWindow } from '../../terminal/terminals.ts'
import { terminalIdentityKey } from '../../../utils/terminal/terminal-identity.ts'
import { resolveAssetPushAction } from '../../../utils/files/asset-push-target.ts'
import { lastWindowCanvas, useWindowCanvasHistory } from '../../workspace/window-canvas.ts'
import type { WindowFocus, WindowTarget } from '../../../utils/workspace/completion-focus.ts'
import type { CanvasNotification } from '../../../../../shared/notification.ts'
import {
  adjacentCanvas,
  canvasAnchor,
  type CanvasAnchor,
  type CanvasDirection,
} from '../../../utils/canvas/canvas-jump.ts'
import { isTerminalNode, type TerminalCanvasNode } from '../../../api/types.ts'
import { windowNode } from './graph.ts'
import type { FeaturePage } from '../../../stores/shell.ts'
import type { CanvasScene } from './scene.ts'

type JumpFocus = 'terminal' | 'button' | undefined
const FOCUS_ATTEMPTS = 30

/** Going to a particular window: from a notification, the sidebar, or a card's canvas jump. */
export function useWindowReveal(scene: CanvasScene) {
  const { workspace, shell, flow } = scene
  const { nodes, getViewport, getNodesInitialized } = flow
  /** A window to bring into view on a canvas, once that canvas and its nodes are there. */
  const reveal = shallowRef<{ canvasId: string; target: WindowTarget; pending: boolean }>()
  /** A desktop terminal that takes keyboard focus as soon as it is connected and visible. */
  const focus = shallowRef<{
    canvasId: string
    runtimeId: string
    spaceId: string
    windowId: string
  }>()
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
    runtimeId: string
    windowId: string
    assetId: string
    seq: number
  }>()
  let assetRevealSeq = 0
  let intent = 0

  function cancel() {
    intent++
    reveal.value = undefined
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
  const online = (target: WindowFocus) =>
    workspace.resources.some(
      (connection) =>
        connection.id === target.runtimeId &&
        connection.status === 'online' &&
        !connection.error &&
        connection.spaces.some((space) =>
          space.windows.some((window) => window.id === target.windowId),
        ),
    )
  /** Whether the canvas shows the window: Overview every one, the Working set the recent ones it lists. */
  const holds = (canvasId: string, target: WindowFocus) =>
    canvasId === 'overview' ||
    (canvasId === 'working-set' &&
      workspace.workingSetEntries.some(
        (entry) => entry.runtimeId === target.runtimeId && entry.windowId === target.windowId,
      )) ||
    !!workspace.canvases
      .find((canvas) => canvas.id === canvasId)
      ?.nodes.some(
        (node) =>
          isTerminalNode(node) &&
          node.runtimeId === target.runtimeId &&
          node.windowId === target.windowId,
      )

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
    if (canvasId !== scene.route.canvasId.value) return scene.visit(canvasId)
    scene.morph.cancel()
    shell.featurePage = null
    scene.graph.rebuild()
    await nextTick()
    if (isCurrentApi(context) && started === intent) void show()
  }
  /** The canvas where this browser last used the window; Overview if it never has. */
  async function goToWindow(target: WindowFocus) {
    const runtime = workspace.runtimes.find((item) => item.id === target.runtimeId)
    const connection = workspace.connections.find((item) => item.id === runtime?.connectionId)
    if (!connection || !workspace.state) return
    await goTo(
      lastWindowCanvas(
        terminalIdentityKey(activeInstance.value.id, connection, target.runtimeId, target.windowId),
        target.runtimeId,
        target.windowId,
        workspace.canvases,
      ),
      target,
    )
  }
  /** Centre the revealed window (maximize it on touch) once its card is measured. */
  async function show() {
    const request = reveal.value
    if (
      !request?.pending ||
      request.canvasId !== scene.route.canvasId.value ||
      scene.camera.restoring() ||
      scene.route.request.value ||
      scene.focus.maximized.value
    )
      return
    const card = windowNode(nodes.value, request.target)
    if (!card) {
      cancel()
      return
    }
    if (!getNodesInitialized.value.some((node) => node.id === card.id)) return
    const settled = (reveal.value = { ...request, pending: false })
    // Touch cards stay read-only: frame the card, then let the maximized view own interaction.
    if (shell.mobile) await scene.camera.centre(card)
    else await scene.camera.show(card)
    if (reveal.value !== settled) return
    const { paneId, ...window } = request.target
    scene.focus.selected.value = window
    // A pane named by the place the user came from (an agent in a list) becomes the window's
    // focused pane first, as a press on it would: reading follows the focused pane.
    if (paneId) await focusPane({ ...window, spaceId: card.data.spaceId }, paneId)
    if (reveal.value !== settled) return
    // A touch terminal is used maximized, and takes focus itself when that view opens.
    if (shell.mobile) scene.cards.terminalAction('focus', card.id)
    else focus.value = { canvasId: request.canvasId, ...window, spaceId: card.data.spaceId }
  }
  /** Open the notification's window maximized where the user is, without changing canvas. */
  async function open(event: CanvasNotification) {
    if (!(await scene.layout.leave()) || !prepare()) return
    cancel()
    const found = notificationTarget(event, workspace.resources)
    if (!found) return
    const context = apiContext(),
      started = intent
    await scene.focus.close()
    if (!isCurrentApi(context) || started !== intent) return
    const window = {
      runtimeId: found.runtime.id,
      windowId: found.window.id,
    }
    const placed = scene.canvas.value?.nodes.find(
      (node): node is TerminalCanvasNode =>
        isTerminalNode(node) &&
        node.runtimeId === window.runtimeId &&
        node.windowId === window.windowId,
    )
    const node: TerminalCanvasNode = placed || {
      type: 'terminal',
      id: found.window.terminalId!,
      ...window,
      spaceId: found.space.id,
      x: 0,
      y: 0,
      ...workspace.windowSize(window),
    }
    scene.focus.maximizeTerminal(node)
    focus.value = { canvasId: scene.route.canvasId.value, ...window, spaceId: node.spaceId }
  }
  async function goToNotification(event: CanvasNotification) {
    const found = notificationTarget(event, workspace.resources)
    if (found)
      await goToWindow({
        runtimeId: found.runtime.id,
        windowId: found.window.id,
      })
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
  /** VueFlow never resolves an interrupted glide; bound the wait so opening cannot stall. */
  function settleCamera(move: Promise<unknown> | undefined, ms: number) {
    if (!move) return Promise.resolve()
    if (ms <= 0) return move.then(() => undefined)
    return Promise.race([
      move.then(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, ms + 30)),
    ])
  }
  async function bringCardIntoView(card: Node, target: WindowFocus) {
    if (scene.paging.active.value) {
      if (scene.paging.current.value?.id !== `${target.runtimeId}/${target.windowId}`) {
        scene.paging.showWindow(card.data)
        await settleCamera(scene.paging.fit(true), scene.reducedMotion.value ? 0 : 200)
      }
      return
    }
    if (!cardInView(card.id)) {
      scene.camera.resetGesture()
      const ms = scene.reducedMotion.value ? 0 : 200
      await settleCamera(scene.camera.centre(card, ms), ms)
    }
  }
  /** Opens a global Feature page cleanly: leaves layout editing, drops hidden focus and closes any overlay. */
  async function openFeaturePage(
    feature: FeaturePage['feature'],
    focusId?: string,
    options?: { fromNotice?: boolean },
  ) {
    if (!scene.view.features.includes(feature)) return
    if (options?.fromNotice && !available.value) return
    const context = apiContext()
    if (!(await scene.layout.leave()) || !isCurrentApi(context)) return
    if (options?.fromNotice && !available.value) return
    if (options?.fromNotice) scene.dialogs.closeSettings()
    cancel()
    const started = intent
    scene.focus.clearContent()
    if (scene.focus.maximized.value) await scene.focus.close()
    if (!isCurrentApi(context) || started !== intent) return
    shell.closePanels()
    shell.featurePage = {
      feature,
      ...(focusId ? { focus: focusId, seq: ++assetRevealSeq } : {}),
    }
  }
  /** Opens the global Assets page on `assetId`, closing any maximized overlay first. */
  async function openAssetPage(assetId: string) {
    await openFeaturePage('assets', assetId)
  }
  /** Opens an Asset push notice in its focused/maximized terminal, or in the global Assets page. */
  async function openAssetNotice(notice: CanvasNotification) {
    if (!available.value) return
    const context = apiContext()
    const runtime = notice.runtimeId
      ? workspace.runtimes.find((item) => item.id === notice.runtimeId)
      : undefined
    const target =
      runtime && notice.windowId ? { runtimeId: runtime.id, windowId: notice.windowId } : undefined
    const maximizedTerminal = scene.focus.terminal.value
    const canvasCard =
      !scene.focus.maximized.value && target ? windowNode(nodes.value, target) : undefined
    const terminalClosed = maximizedTerminal
      ? !!scene.graph.terminalData(maximizedTerminal).closed
      : !!canvasCard?.data.closed
    const terminalCanShowAssets =
      !!target && !terminalClosed && !capturedApp(target.runtimeId, target.windowId)?.visible
    const action = resolveAssetPushAction({
      assetsEnabled: scene.view.features.includes('assets'),
      notice: { runtimeId: notice.runtimeId, windowId: notice.windowId, assetId: notice.assetId },
      maximizedTerminal: maximizedTerminal
        ? { runtimeId: maximizedTerminal.runtimeId, windowId: maximizedTerminal.windowId }
        : maximizedTerminal,
      maximizedCard: !!scene.focus.cardId.value,
      selectedTerminal: scene.focus.selected.value
        ? {
            runtimeId: scene.focus.selected.value.runtimeId,
            windowId: scene.focus.selected.value.windowId,
          }
        : undefined,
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
        await bringCardIntoView(canvasCard, {
          runtimeId: target!.runtimeId,
          windowId: action.windowId,
        })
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
        runtimeId: target?.runtimeId || '',
        windowId: action.windowId,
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
  // Logical focus already accounts for connection and visibility. Reuse its
  // readiness for delayed mounts; automatic reads still wait for painted output.
  watch(
    [focus, terminalReadFocus],
    ([target, ready]) => {
      if (
        target &&
        target.canvasId === scene.route.canvasId.value &&
        ready?.runtimeId === target.runtimeId &&
        ready.windowId === target.windowId &&
        focusWindow(target.runtimeId, target.spaceId, target.windowId)
      )
        focus.value = undefined
    },
    { flush: 'post' },
  )

  /** Follow a window to the previous or next canvas that also shows it. */
  function jump(nodeId: string, direction: CanvasDirection, focusAfter: JumpFocus) {
    const node = scene.graph.terminalOf(nodeId),
      card = nodes.value.find((item) => item.id === nodeId)
    if (!node || !card || scene.focus.maximized.value) return
    const next = adjacentCanvas(
      workspace.windowCanvases(node.runtimeId, node.windowId),
      scene.route.canvasId.value,
      direction,
    )
    if (!next) return
    const anchor = canvasAnchor(node, card.position, getViewport())
    jumping.value = { canvasId: next.id, anchor, focus: focusAfter, direction }
    void scene.visit(next.id, { anchor })
  }
  function finishJump(card: Node) {
    const done = jumping.value
    jumping.value = undefined
    if (!done || done.canvasId !== scene.route.canvasId.value) return
    scene.presence.activity(card.id)
    const { runtimeId, windowId } = done.anchor
    scene.focus.selected.value = { runtimeId, windowId }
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
          ? focusWindow(runtimeId, card.data.spaceId, windowId)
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
        runtimeId = card?.dataset.runtimeId,
        windowId = card?.dataset.windowId
      const runtime = workspace.runtimes.find((item) => item.id === runtimeId)
      const connection = workspace.connections.find((item) => item.id === runtime?.connectionId)
      if (!connection || !runtimeId || !windowId || !workspace.state) return
      // A notification may maximize a window on a canvas that has no card for it.
      if (
        scene.kind.value === 'working-set' ||
        !holds(scene.route.canvasId.value, { runtimeId, windowId })
      )
        return
      return terminalIdentityKey(activeInstance.value.id, connection, runtimeId, windowId)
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
    show,
    jump,
    finishJump,
    cancelJump() {
      jumping.value = undefined
    },
    /** The window a canvas is asked to keep visible: a pending reveal or an arriving jump. */
    target(canvasId: string, includeJump = true): WindowFocus | undefined {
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
      if (
        !target ||
        card?.dataset.runtimeId !== target.runtimeId ||
        card?.dataset.windowId !== target.windowId
      )
        cancel()
    },
  }
}
export type WindowReveal = ReturnType<typeof useWindowReveal>
