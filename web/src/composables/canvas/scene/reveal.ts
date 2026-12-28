import type { TerminalRef } from '../../../../../shared/ids.ts'
import { computed, nextTick, shallowRef, watch, type ShallowRef } from 'vue'
import { apiContext, isCurrentApi } from '../../../api/api.ts'
import { activeInstance } from '../../instances/instances.ts'
import { notificationSurface } from '../../notifications/notification-surface.ts'
import { notificationTarget } from '../../../utils/notifications/notification-model.ts'
import { windowAutomation } from '../../terminal/window-automation.ts'
import { capturedApp } from '../../terminal/capture.ts'
import { terminalIdentityKey } from '../../../utils/terminal/terminal-identity.ts'
import {
  resolveAssetPushAction,
  type AssetPushAction,
} from '../../../utils/files/asset-push-target.ts'
import { lastWindowCanvas, useWindowCanvasHistory } from '../../workspace/window-canvas.ts'
import type { WindowTarget } from '../../../utils/workspace/completion-focus.ts'
import type { CanvasNotification } from '../../../../../shared/notification.ts'
import {
  adjacentCanvas,
  canvasAnchor,
  type CanvasAnchor,
  type CanvasDirection,
} from '../../../utils/canvas/canvas-jump.ts'
import { isTerminalNode } from '../../../api/types.ts'
import type { FeaturePage } from '../../../stores/shell.ts'
import { canExpandTerminal } from './expand.ts'
import type { GraphNode } from './nodes.ts'
import type { CanvasScene } from './scene.ts'

/** What takes focus after a jump: a pointer's returns to the card, a keyboard's stays on the button. */
type JumpFocus = 'content' | 'button'

type Reveal = { canvasId: string; target: WindowTarget; pending: boolean }
type Jumping = {
  canvasId: string
  anchor: CanvasAnchor
  focus: JumpFocus
  direction: CanvasDirection
}
type TerminalAssets = { mode: 'maximized' | 'canvas'; terminalId: string; assetId: string }

function cancelReveal(
  scene: CanvasScene,
  reveal: ShallowRef<Reveal | undefined>,
  terminalAssets: ShallowRef<TerminalAssets | undefined>,
) {
  if (reveal.value) scene.camera.halt()
  reveal.value = undefined
  terminalAssets.value = undefined
}

/** The terminal an Asset push notice belongs to, maximized or on a canvas card. */
function assetTarget(scene: CanvasScene, notice: CanvasNotification) {
  const target = notice.terminalId ? { terminalId: notice.terminalId } : undefined
  const maximizedTerminal = scene.focus.terminal.value
  const canvasCard =
    !scene.focus.maximized.value && target && !scene.pip.holds(target.terminalId)
      ? scene.nodes.find(target.terminalId)
      : undefined
  const terminalClosed = maximizedTerminal
    ? !!scene.graph.terminalData(maximizedTerminal).closed
    : canvasCard?.type === 'terminal' && canvasCard.data.closed
  const terminalCanShowAssets =
    !!target && !terminalClosed && !capturedApp(target.terminalId)?.visible
  return { target, maximizedTerminal, canvasCard, terminalCanShowAssets }
}
async function showTerminalAssets(
  scene: CanvasScene,
  terminalAssets: ShallowRef<TerminalAssets | undefined>,
  intent: { value: number },
  action: Extract<AssetPushAction, { kind: 'terminal-dropdown' }>,
  canvasCard: GraphNode | undefined,
  context: ReturnType<typeof apiContext>,
) {
  const shell = scene.shell
  shell.settingsOpen = false
  shell.closePanels()
  if (action.mode === 'canvas' && canvasCard) {
    const started = ++intent.value
    if (!cardVisible(scene, canvasCard.id) && !(await scene.camera.show(canvasCard))) return
    if (
      !isCurrentApi(context) ||
      started !== intent.value ||
      scene.focus.maximized.value ||
      shell.featurePage
    )
      return
  }
  terminalAssets.value = action
}
/** Opens an Asset push notice in its focused/maximized terminal, or in the global Assets page. */
async function askAssetNotice(
  scene: CanvasScene,
  terminalAssets: ShallowRef<TerminalAssets | undefined>,
  assetFocus: ShallowRef<{ assetId: string } | undefined>,
  available: { readonly value: boolean },
  intent: { value: number },
  notice: CanvasNotification,
) {
  if (!available.value) return
  const shell = scene.shell
  const context = apiContext()
  const { maximizedTerminal, canvasCard, terminalCanShowAssets } = assetTarget(scene, notice)
  const action = resolveAssetPushAction({
    assetsEnabled: scene.view.features.includes('assets'),
    notice,
    maximizedTerminal: maximizedTerminal?.id,
    maximizedCard: !!scene.focus.card.value,
    selectedTerminal: scene.focus.selected.value?.terminalId,
    featurePageOpen: !!shell.featurePage,
    mobile: shell.mobile,
    layoutEditing: scene.layout.editing.value,
    panelOpen: shell.sidebarOpen || shell.connectionsOpen,
    canvasHasTerminal: !!canvasCard,
    terminalCanShowAssets,
  })
  if (action.kind === 'ignore') return
  if (action.kind === 'terminal-dropdown')
    return showTerminalAssets(scene, terminalAssets, intent, action, canvasCard, context)
  await openFeaturePageOn(scene, assetFocus, available, 'assets', action.assetId, {
    fromNotice: true,
  })
}
/** Follow a window to the previous or next canvas that also shows it. */
function jumpToCanvas(
  scene: CanvasScene,
  jumping: ShallowRef<Jumping | undefined>,
  nodeId: string,
  direction: CanvasDirection,
  focusAfter: JumpFocus,
) {
  const workspace = scene.workspace
  const node = scene.graph.terminalOf(nodeId),
    card = scene.nodes.find(nodeId)
  if (!node || !card || scene.focus.maximized.value) return
  const next = adjacentCanvas(
    workspace.windowCanvases(node.id),
    scene.route.canvasId.value,
    direction,
  )
  if (!next) return
  const anchor = canvasAnchor({ terminalId: node.id }, card.position, scene.flow.getViewport())
  jumping.value = { canvasId: next.id, anchor, focus: focusAfter, direction }
  void scene.visit(next.id, { anchor })
}
/** The identity key of the window in the focused input, so it is remembered on this canvas. */
function windowCanvasKey(
  scene: CanvasScene,
  holds: (canvasId: string, target: TerminalRef) => boolean,
) {
  const { workspace } = scene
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
}

/** Going to a particular window: from a notification, the sidebar, or a card's canvas jump. */
function notificationsAvailable(scene: CanvasScene) {
  const { shell } = scene
  return computed(
    () =>
      !scene.layout.busy.value &&
      (!notificationSurface.value ||
        (!!notificationSurface.value.closest('.overlay-root') &&
          shell.settingsOpen &&
          !shell.dialogOpen)),
  )
}

function canvasHolds(workspace: CanvasScene['workspace'], canvasId: string, target: TerminalRef) {
  return (
    canvasId === 'overview' ||
    (canvasId === 'working-set' && workspace.workingSetIds.has(target.terminalId)) ||
    !!workspace.canvases
      .find((canvas) => canvas.id === canvasId)
      ?.nodes.some((node) => isTerminalNode(node) && node.id === target.terminalId)
  )
}

async function showReveal(
  scene: CanvasScene,
  reveal: ShallowRef<Reveal | undefined>,
  cancel: () => void,
  animate: boolean,
) {
  const { shell } = scene
  const request = reveal.value
  if (
    !request?.pending ||
    request.canvasId !== scene.route.canvasId.value ||
    scene.camera.restoring() ||
    scene.route.request.value ||
    scene.focus.maximized.value
  )
    return
  const card = scene.nodes.find(request.target.terminalId)
  if (!card) {
    cancel()
    return
  }
  const settled = (reveal.value = { ...request, pending: false })
  // Touch cards stay read-only: frame the card, then let the maximized view own interaction.
  const shown = await scene.camera.show(card, animate)
  if (reveal.value !== settled) return
  reveal.value = undefined
  if (!shown) return
  if (windowAutomation(card.id)?.takeover || capturedApp(card.id)?.visible) return
  const { terminalId, paneId } = request.target
  if (shell.mobile) scene.cards.maximize(terminalId, paneId)
  else scene.focus.requestFocus({ kind: 'terminal', id: terminalId }, 'canvas', { paneId })
}

function cardVisible(scene: CanvasScene, nodeId: string) {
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

async function openFeaturePageOn(
  scene: CanvasScene,
  assetFocus: ShallowRef<{ assetId: string } | undefined>,
  available: { readonly value: boolean },
  feature: FeaturePage,
  focusId: string | undefined,
  options: { fromNotice?: boolean } | undefined,
) {
  const { shell } = scene
  if (!scene.view.features.includes(feature)) return
  if (options?.fromNotice && !available.value) return
  const context = apiContext()
  if (options?.fromNotice) shell.settingsOpen = false
  shell.closePanels()
  await scene.camera.save()
  if (!isCurrentApi(context)) return
  await scene.route.feature(feature, feature === 'assets' ? undefined : focusId)
  if (feature === 'assets' && shell.featurePage === 'assets' && isCurrentApi(context))
    assetFocus.value = focusId ? { assetId: focusId } : undefined
}

function finishJumpOn(
  scene: CanvasScene,
  jumping: ShallowRef<Jumping | undefined>,
  card: GraphNode,
) {
  const done = jumping.value
  jumping.value = undefined
  if (!done || done.canvasId !== scene.route.canvasId.value) return
  scene.presence.activity(card.id)
  if (scene.focus.maximized.value) return
  // The cached terminal moves into the destination card; keep keyboard context there.
  scene.focus.requestFocus({ kind: 'terminal', id: card.id }, 'canvas', {
    control: done.focus === 'button' ? `.card-${done.direction}-canvas` : undefined,
  })
}

export function useWindowReveal(scene: CanvasScene) {
  const { workspace, shell } = scene
  /** A window to bring into view on a canvas, once that canvas and its nodes are there. */
  const reveal = shallowRef<Reveal>()
  /** A card's jump to its neighbouring canvas keeps that window fixed on screen. */
  const jumping = shallowRef<Jumping>()
  /** An Asset push opened directly inside its focused or maximized terminal's drop-down. */
  const terminalAssets = shallowRef<TerminalAssets>()
  const assetFocus = shallowRef<{ assetId: string }>()
  watch(
    () => shell.featurePage,
    () => {
      assetFocus.value = undefined
    },
  )
  const intent = { value: 0 }

  function cancel() {
    intent.value++
    cancelReveal(scene, reveal, terminalAssets)
  }
  /** Whether a notification may take the user elsewhere right now. */
  const available = notificationsAvailable(scene)
  function prepare() {
    if (!available.value) return false
    scene.focus.clearContent()
    shell.settingsOpen = false
    return true
  }
  /** Whether the canvas shows the window: Overview every one, the Working set the recent ones it lists. */
  const holds = (canvasId: string, target: TerminalRef) => canvasHolds(workspace, canvasId, target)

  /** Open a window's card on a canvas that holds it, then focus its terminal. */
  async function goTo(canvasId: string, target: WindowTarget) {
    const context = apiContext()
    if (!(await scene.layout.leave()) || !isCurrentApi(context) || !prepare()) return
    cancel()
    const started = intent.value
    if (canvasId === scene.route.canvasId.value) await scene.focus.dismiss()
    if (!isCurrentApi(context) || started !== intent.value) return
    if (!holds(canvasId, target)) return
    reveal.value = { canvasId, target, pending: true }
    shell.closePanels()
    if (shell.featurePage || canvasId !== scene.route.canvasId.value) return scene.visit(canvasId)
    scene.morph.cancel()
    scene.graph.rebuild()
    await nextTick()
    if (isCurrentApi(context) && started === intent.value) void show()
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
  /** Centre the revealed window (maximize it on touch). */
  function show(animate = true) {
    return showReveal(scene, reveal, cancel, animate)
  }
  /**
   * Open the notification's window maximized where the user is, without changing canvas. A window
   * that automation controls cannot be maximized: its card is shown, with how to take it back.
   */
  async function open(event: CanvasNotification) {
    const found = notificationTarget(event, workspace.topology)
    if (!found) return
    if (!canExpandTerminal(scene, found.window.id)) return goToNotification(event)
    if (!(await scene.layout.leave()) || !prepare()) return
    cancel()
    const context = apiContext(),
      started = intent.value
    await scene.focus.dismiss()
    if (!isCurrentApi(context) || started !== intent.value) return
    const { id } = found.window
    scene.focus.maximize(
      scene.graph.nodeOf(id) ?? { type: 'terminal', id, x: 0, y: 0, ...workspace.windowSize(id) },
      found.pane?.id,
    )
  }
  async function goToNotification(event: CanvasNotification) {
    const found = notificationTarget(event, workspace.topology)
    if (found) await goToWindow({ terminalId: found.window.id, paneId: found.pane?.id })
  }
  /** Whether a canvas card sits wholly inside the visible stage, so it needs no camera move. */
  function cardInView(nodeId: string) {
    return cardVisible(scene, nodeId)
  }
  /** Opens a Feature page over the canvas. The route guard ends layout editing and hidden focus. */
  async function openFeaturePage(
    feature: FeaturePage,
    focusId?: string,
    options?: { fromNotice?: boolean },
  ) {
    await openFeaturePageOn(scene, assetFocus, available, feature, focusId, options)
  }
  /** Opens the global Assets page on `assetId`, closing any maximized overlay first. */
  async function openAssetPage(assetId: string) {
    await openFeaturePage('assets', assetId)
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
  /** Opens an Asset push notice in its focused/maximized terminal, or in the global Assets page. */
  async function openAssetNotice(notice: CanvasNotification) {
    if (available.value)
      await askAssetNotice(scene, terminalAssets, assetFocus, available, intent, notice)
  }
  function finishJump(card: GraphNode) {
    finishJumpOn(scene, jumping, card)
  }

  // Remember which canvas each native window was last used on.
  useWindowCanvasHistory(
    () => windowCanvasKey(scene, holds),
    () => scene.route.canvasId.value,
    scene.focus.activeElement,
  )

  return {
    available,
    prepare,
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
    cardInView,
    show,
    jump(nodeId: string, direction: CanvasDirection, focusAfter: JumpFocus) {
      jumpToCanvas(scene, jumping, nodeId, direction, focusAfter)
    },
    finishJump,
    cancelJump() {
      jumping.value = undefined
    },
    /** The window a canvas is asked to keep visible: a pending reveal or an arriving jump. */
    target(canvasId: string, includeJump = true): TerminalRef | undefined {
      if (reveal.value?.pending && reveal.value.canvasId === canvasId) return reveal.value.target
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
