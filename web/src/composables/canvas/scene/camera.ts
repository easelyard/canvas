import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { dequal } from 'dequal/lite'
import {
  getBoundsOfRects,
  getViewportForBounds,
  type Rect,
  type Viewport,
  type ViewportHelperFunctionOptions,
} from '@xyflow/vue'
import { useEventListener, useResizeObserver, watchDebounced } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiRevision } from '../../../api/api.ts'
import { activeInstance, activeInstanceId } from '../../instances/instances.ts'
import { notify } from '../../notify.ts'
import { canvasZoomLimits } from '../../../../../shared/canvas-zoom.ts'
import { uiZoom } from '../../ui-scale.ts'
import { canvasFrame, preserveCanvasCenter, type CanvasFrame } from '../../viewport.ts'
import { useCanvasNavigation } from '../navigation/index.ts'
import { anchoredViewport, type CanvasTarget } from '../../../utils/canvas/canvas-jump.ts'
import type { CanvasRequest } from './route.ts'
import {
  cameraFromViewport,
  recallCanvasLocation,
  recallFreeCanvasLocation,
  restoreCanvasPage,
  viewportFromCamera,
  type CanvasLocation,
} from '../../../utils/canvas/canvas-location.ts'
import { pageViewport } from '../../../utils/canvas/overview-paging.ts'
import { isCard, nodeBounds, type GraphNode } from './nodes.ts'
import type { CanvasScene } from './scene.ts'

type FrameArea = { width: number; height: number }

/** Two viewports that would put the camera in the same place, within a hundredth of a pixel. */
function sameView(a: Viewport, b: Viewport) {
  return (
    Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.zoom - b.zoom) < 0.00001
  )
}

function cameraCore(scene: CanvasScene) {
  const { workspace, flow } = scene
  const { setViewport, getViewport } = flow
  const { all: nodes } = scene.nodes
  const scaled = ({ x, y, zoom }: Viewport, by: number) => ({
    x: x * by,
    y: y * by,
    zoom: zoom * by,
  })
  const view = () => scaled(getViewport(), 1 / uiZoom.value)
  const setView = (value: Viewport, options?: ViewportHelperFunctionOptions) =>
    setViewport(scaled(value, uiZoom.value), options)
  /** What Vue Flow may zoom between, in its screen pixels. */
  const zoomLimits = computed(() => ({
    min: canvasZoomLimits.min * uiZoom.value,
    max: canvasZoomLimits.max * uiZoom.value,
  }))
  const ready = computed(() => !nodes.value.length || flow.viewportInitialized.value)
  /** The animation in progress. Every new move and every direct manipulation ends it. */
  let animation: symbol | undefined
  function halt() {
    if (!animation) return
    animation = undefined
    void setViewport(getViewport())
  }
  const animating = () => !!animation
  async function move(
    apply: (options: ViewportHelperFunctionOptions) => Promise<boolean>,
    ms: number,
  ) {
    halt()
    if (!ms || scene.reducedMotion.value || !workspace.pageVisible) return apply({})
    const current = (animation = Symbol())
    const done = await apply({
      duration: ms,
      interpolate: 'linear',
      ease: (t) => 1 - (1 - t) ** 3,
    })
    if (animation !== current) return false
    animation = undefined
    return done
  }
  function panTo(viewport: Viewport, animate = true) {
    return move(
      (options) => setView(viewport, options),
      animate && !sameView(view(), viewport) ? 200 : 0,
    )
  }
  /** A gesture's own view, already in the screen pixels of its events. */
  const setScreenView = (viewport: Viewport) => move(() => setViewport(viewport), 0)
  async function fitAll(animate = true) {
    const area = scene.paging.frame()
    if (!area || !nodes.value.length) return false
    const all = nodes.value.map<Rect>(nodeBounds).reduce((a, b) => getBoundsOfRects(a, b))
    return panTo(
      getViewportForBounds(all, area.width, area.height, canvasZoomLimits.min, 1, '6.14%'),
      animate,
    )
  }
  async function centre(node: GraphNode, animate = false) {
    const area = scene.paging.frame()
    const rect = nodeBounds(node)
    if (!area || !(await panTo(pageViewport(rect, area), animate))) return false
    // The native grid may resize during a glide. Correct the destination before recording it.
    const latest = scene.nodes.find(node.id)
    if (!latest) return false
    const actual = nodeBounds(latest)
    return dequal(rect, actual) || panTo(pageViewport(actual, area), false)
  }
  return {
    view,
    zoomLimits,
    ready,
    halt,
    move,
    animating,
    panTo,
    setScreenView,
    fitAll,
    centre,
  }
}

function useFitControl(scene: CanvasScene) {
  const { find } = scene.nodes
  const toolbar = shallowRef<HTMLElement>()
  const toolbarTarget = ref<string>()
  const fittedCard = ref(false)
  /** Keeps a navigation fit aligned while the terminal's first native grid settles.
   * Explicit user interaction releases it; ordinary output never moves the camera. */
  const navigationFit = ref<string>()
  function cardWithFocus(active?: Element | null) {
    if (!active) return
    const body = active.closest('.card-content')
    if (!body || body.closest('[inert]') || active.closest('.card-content-activate')) return
    const id = body.closest<HTMLElement>('.vue-flow__node')?.dataset.id
    const node = find(id)
    return node && isCard(node) ? node : undefined
  }
  function clearFit() {
    fittedCard.value = false
    toolbarTarget.value = undefined
    navigationFit.value = undefined
  }
  /** Focus moving into the toolbar keeps the card it came from as the Fit target. */
  function preserveFitTarget(event: FocusEvent) {
    const element = toolbar.value
    if (
      !element ||
      !(event.relatedTarget instanceof Element) ||
      !element.contains(event.relatedTarget)
    ) {
      clearFit()
      return
    }
    if (event.target instanceof Element && !element.contains(event.target))
      toolbarTarget.value = cardWithFocus(event.target)?.id
  }
  const fitTarget = computed(() => {
    const active = scene.focus.activeElement.value
    if (
      scene.focus.maximized.value ||
      !active ||
      (!scene.focus.windowFocused.value && active.localName !== 'iframe')
    )
      return
    return toolbar.value?.contains(active) ? find(toolbarTarget.value) : cardWithFocus(active)
  })
  const fitsCard = computed(
    () => !scene.paging.active.value && !!fitTarget.value && !fittedCard.value,
  )
  watch(
    [() => fitTarget.value?.id, scene.route.canvasId, scene.paging.active],
    () => {
      fittedCard.value = false
    },
    { flush: 'sync' },
  )
  watch([scene.route.canvasId, activeInstanceId, scene.paging.active, apiRevision], clearFit, {
    flush: 'sync',
  })
  return { toolbar, fittedCard, navigationFit, fitTarget, fitsCard, clearFit, preserveFitTarget }
}

async function moveCameraOn(
  scene: CanvasScene,
  camera: {
    centre: (node: GraphNode, animate?: boolean) => Promise<boolean>
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
    navigationFit: { value: string | undefined }
  },
  target: CanvasTarget,
  node: GraphNode | undefined,
  area: FrameArea,
  animate: boolean,
): Promise<boolean> {
  const { centre, panTo, navigationFit } = camera
  if (target.page && node) {
    scene.paging.showWindow(node)
    return (await scene.paging.fit(animate, false)) ?? false
  }
  if (node) {
    if (scene.paging.active.value) scene.paging.reset()
    if (!(await centre(node, animate))) return false
    navigationFit.value = node.id
    return true
  }
  if (target.region) return panTo(pageViewport(target.region, area, 0), animate)
  return false
}

async function locateOn(
  scene: CanvasScene,
  locate: {
    find: CanvasScene['nodes']['find']
    t: ReturnType<typeof useI18n>['t']
    clearFit: () => void
    resetGesture: () => void
    moveCamera: (
      target: CanvasTarget,
      node: GraphNode | undefined,
      area: FrameArea,
      animate: boolean,
    ) => Promise<boolean>
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
    landed: (id?: string) => void
    view: () => Viewport
  },
  target: CanvasTarget,
  animate: boolean,
) {
  const { find, t, clearFit, resetGesture, moveCamera, landed, view } = locate
  clearFit()
  resetGesture()
  const area = scene.paging.frame()
  if (!area || scene.focus.maximized.value) return false
  const id = target.fitNodeId ?? target.page
  const node = find(id)
  if (id && !node) {
    notify.info(t(id.startsWith('runtime:') ? 'app.runtimeNotVisible' : 'app.cardNotVisible'))
    return false
  }
  if (!(await moveCamera(target, node, area, animate))) return false
  const { x, y, zoom } = view()
  const seen = {
    x: -x / zoom,
    y: -y / zoom,
    width: area.width / zoom,
    height: area.height / zoom,
  }
  const card = find(target.frameId)
  const visible = card && scene.flow.isNodeIntersecting(nodeBounds(card), seen) ? card : undefined
  landed(visible ? visible.id : node && isCard(node) ? node.id : '')
  if (visible && !scene.shell.mobile)
    scene.surface.value
      ?.querySelector<HTMLElement>(`.vue-flow__node[data-id="${CSS.escape(visible.id)}"]`)
      // Marked as keyboard focus is, however the user asked to follow the device here.
      ?.focus({ preventScroll: true, focusVisible: true })
  return true
}

function locationOf(scene: CanvasScene, view: () => Viewport): CanvasLocation {
  const instance = activeInstance.value.id,
    canvas = scene.route.canvasId.value
  // An empty canvas has no framing to restore when its first cards arrive.
  if (scene.custom.value && !scene.canvas.value?.nodes.length) return { instance, canvas }
  const area = scene.paging.frame(),
    page = scene.paging.current.value
  const viewport = area && scene.paging.active.value && page ? pageViewport(page, area) : view()
  // A maximized card hides the canvas; the address keeps the camera it had.
  const camera =
    area && !scene.focus.maximized.value
      ? cameraFromViewport(viewport, area)
      : scene.route.current()?.camera
  return {
    instance,
    canvas,
    ...(camera ? { camera } : {}),
    ...(scene.kind.value === 'overview' && scene.paging.active.value
      ? { view: 'paged' as const }
      : {}),
    ...(scene.paging.active.value && page ? { page: page.id } : {}),
  }
}

async function restoreCanvasView(
  scene: CanvasScene,
  input: {
    request: CanvasRequest | undefined
    instance: string
    id: string
    area: FrameArea
    animate: boolean
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
    fitAll: (animate?: boolean) => Promise<boolean>
  },
) {
  const { request, instance, id, area, animate, panTo, fitAll } = input
  const own = scene.route.current()
  const saved = request
    ? request.location
    : own && !!own.view === scene.paging.overviewPaged.value
      ? own
      : scene.paging.active.value
        ? recallCanvasLocation(localStorage, instance, id)
        : recallFreeCanvasLocation(localStorage, instance, id)
  if (request && saved) scene.paging.overviewPaged.value = saved.view === 'paged'
  if (scene.paging.active.value) {
    if (request && saved)
      scene.paging.select(restoreCanvasPage(saved, scene.paging.pages.value, area))
    await scene.paging.fit(animate, false)
  } else {
    const viewport = saved?.camera && viewportFromCamera(saved.camera, area)
    if (viewport) await panTo(viewport, animate)
    else await fitAll(animate)
  }
}

async function restoreTargetOn(
  scene: CanvasScene,
  input: {
    find: CanvasScene['nodes']['find']
    locate: (target: CanvasTarget, animate?: boolean) => Promise<boolean>
    settled: (request: CanvasRequest | undefined) => void
    request: CanvasRequest | undefined
    id: string
    animate: boolean
    current: () => boolean
  },
): Promise<boolean> {
  const { find, locate, settled, request, id, animate, current } = input
  const revealed = scene.reveal.target(id, false)
  if (request && !!(request.fitNodeId || request.region || request.page)) {
    await locate(request, animate)
    if (current()) settled(request)
    return true
  }
  if (revealed && find(revealed.terminalId)) {
    settled(request)
    void scene.reveal.show(animate)
    return true
  }
  return false
}

async function restoreSavedOn(
  scene: CanvasScene,
  input: {
    restoreView: (
      request: CanvasRequest | undefined,
      instance: string,
      id: string,
      area: FrameArea,
      animate: boolean,
    ) => Promise<void>
    settled: (request: CanvasRequest | undefined) => void
    animating: () => boolean
    request: CanvasRequest | undefined
    instance: string
    id: string
    area: FrameArea
    animate: boolean
    current: () => boolean
  },
) {
  const { restoreView, settled, animating, request, instance, id, area, animate, current } = input
  await restoreView(request, instance, id, area, animate)
  if (!current()) return
  settled(request)
  if (animate && !animating()) scene.presence.activity('', true)
  void scene.reveal.show()
}

/**
 * Where the canvas is looking: restoring a view, following the user, and fitting cards.
 *
 * The interface scale enlarges everything, the canvas with it: a canvas at 100 % shows its cards at
 * the size the rest of the interface has. The camera and every address therefore count in interface
 * pixels, while Vue Flow draws and reports pointers in screen pixels. The two meet in `view` and
 * `setView` alone.
 */
interface CameraState {
  pending?: { animate: boolean; waiting: boolean }
  frame?: CanvasFrame
  resizeFrame: number
}

function watchAgentLayout(
  scene: CanvasScene,
  deps: {
    fitTarget: { readonly value: GraphNode | undefined }
    view: () => Viewport
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
    centre: (node: GraphNode) => Promise<boolean>
  },
) {
  const { fitTarget, view, panTo, centre } = deps
  // Keep the focused card under the user's eyes during an agent layout commit.
  watch(
    () => {
      const target = fitTarget.value
      if (!target || !scene.custom.value || scene.paging.active.value) return
      const id = scene.route.canvasId.value
      if (!scene.workspace.state?.automation.edits?.some((e) => e.kind === 'canvas' && e.id === id))
        return
      return nodeBounds(target)
    },
    (current, prior) => {
      const target = fitTarget.value
      if (!current || !target || !prior || prior.id !== current.id || scene.layout.gesturing())
        return
      if (current.width !== prior.width || current.height !== prior.height) {
        void centre(target)
      } else if (current.x !== prior.x || current.y !== prior.y) {
        const { x, y, zoom } = view()
        void panTo(
          {
            x: x + (prior.x - current.x) * zoom,
            y: y + (prior.y - current.y) * zoom,
            zoom,
          },
          false,
        )
      }
    },
    { flush: 'post' },
  )
}

function watchFitted(
  scene: CanvasScene,
  deps: {
    find: CanvasScene['nodes']['find']
    navigationFit: { value: string | undefined }
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
  },
) {
  const { find, navigationFit, panTo } = deps
  // Keep a fitted card aligned when the terminal's first native grid settles.
  watch(
    () => {
      const node = find(navigationFit.value)
      return node && nodeBounds(node)
    },
    (rect, old) => {
      if (!rect || !old || scene.focus.maximized.value || scene.paging.active.value) return
      if (dequal(rect, old)) return
      const area = scene.paging.frame()
      if (area) void panTo(pageViewport(rect, area), false)
    },
    { flush: 'post' },
  )
}

function saveCamera(
  scene: CanvasScene,
  state: CameraState,
  deps: { animating: () => boolean; location: () => CanvasLocation; queueResize: () => void },
  remember?: boolean,
) {
  const { workspace, shell, session } = scene
  if (state.pending || deps.animating() || !session.authenticated || !workspace.topologyLoaded)
    return
  if (scene.focus.maximized.value) {
    return scene.route.save(deps.location(), remember)
  }
  const next = canvasFrame(scene.surface.value)
  // A phone's layout width changed (rotation, keyboard): re-centre before saving.
  if (
    shell.mobile &&
    (!next || (state.frame && Math.abs(state.frame.layoutWidth - next.layoutWidth) >= 1))
  ) {
    deps.queueResize()
    return
  }
  if (next) state.frame = next
  return scene.route.save(deps.location(), remember)
}

function settledCamera(
  scene: CanvasScene,
  state: CameraState,
  location: () => CanvasLocation,
  request: CanvasRequest | undefined,
) {
  state.pending = undefined
  state.frame = canvasFrame(scene.surface.value)
  scene.route.restored(request, location())
}

async function restoreCamera(
  scene: CanvasScene,
  state: CameraState,
  deps: {
    find: CanvasScene['nodes']['find']
    ready: { readonly value: boolean }
    clearFit: () => void
    settled: (request: CanvasRequest | undefined) => void
    restoreTarget: (
      request: CanvasRequest | undefined,
      id: string,
      animate: boolean,
      current: () => boolean,
    ) => Promise<boolean>
    restoreSaved: (
      request: CanvasRequest | undefined,
      instance: string,
      id: string,
      area: FrameArea,
      animate: boolean,
      current: () => boolean,
    ) => Promise<void>
  },
  animate: boolean,
) {
  const { workspace, session, flow } = scene
  const { find, ready, clearFit, settled, restoreTarget, restoreSaved } = deps
  clearFit()
  const request = scene.route.request.value
  if (!session.authenticated || !workspace.topologyLoaded) return
  const id = scene.route.canvasId.value,
    instance = activeInstance.value.id
  const attempt = { animate, waiting: false }
  state.pending = attempt
  const current = () =>
    state.pending === attempt &&
    request === scene.route.request.value &&
    id === scene.route.canvasId.value &&
    instance === activeInstance.value.id
  await nextTick()
  if (!current()) return
  const area = scene.paging.frame()
  const anchor = request?.anchor
  const anchored = anchor && find(anchor.terminalId)
  // A shared terminal already has a position. Align it before the first paint.
  if (anchor && anchored && area && flow.viewportInitialized.value) {
    await flow.setViewport(anchoredViewport(anchor, anchored.position))
    if (!current()) return
  }
  if (anchor && !anchored) scene.reveal.cancelJump()
  if (!scene.nodes.all.value.length) return settled(request)
  if (!area || !ready.value) {
    attempt.waiting = true
    return
  }
  if (anchored) {
    settled(request)
    scene.reveal.finishJump(anchored)
    return
  }
  if (await restoreTarget(request, id, animate, current)) return
  await restoreSaved(request, instance, id, area, animate, current)
}

function queueResizeCamera(
  scene: CanvasScene,
  state: CameraState,
  deps: {
    resume: () => void
    preserve: typeof preserveCanvasCenter
    setScreenView: (viewport: Viewport) => Promise<boolean>
    save: () => void
  },
) {
  const { shell, flow } = scene
  cancelAnimationFrame(state.resizeFrame)
  state.resizeFrame = requestAnimationFrame(() => {
    if (state.pending) return deps.resume()
    if (scene.paging.active.value) {
      void scene.paging.fit()
      return
    }
    if (!shell.mobile || scene.focus.maximized.value) return
    const next = canvasFrame(scene.surface.value)
    if (!next) return
    const previous = state.frame
    state.frame = next
    const viewport = flow.getViewport()
    const centred = deps.preserve(viewport, previous, next)
    if (centred === viewport) return
    const id = scene.route.canvasId.value
    void deps.setScreenView(centred).then(() => {
      if (id === scene.route.canvasId.value && !scene.focus.maximized.value) deps.save()
    })
  })
}

function watchCameraFrame(
  scene: CanvasScene,
  deps: {
    queueResize: () => void
    save: (remember?: boolean) => void
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
    onFullscreen: (next: CanvasFrame | undefined) => void
  },
) {
  const { shell, flow } = scene
  useResizeObserver(scene.surface, deps.queueResize)
  useEventListener(window, 'resize', deps.queueResize)
  useEventListener(window, 'beforeunload', () => deps.save())
  // The view at the moment the tab is hidden is the one to come back to.
  useEventListener(document, 'visibilitychange', () => deps.save(document.hidden || undefined))
  watch(
    () => shell.viewport,
    () => void nextTick(deps.queueResize),
  )
  // An address means the same view at every interface scale, so it says what to show at a new one.
  watch(uiZoom, async () => {
    const camera = scene.route.current()?.camera
    await nextTick()
    if (scene.paging.active.value) return deps.queueResize()
    const area = scene.paging.frame()
    const viewport = camera && area && viewportFromCamera(camera, area)
    if (viewport) void deps.panTo(viewport, false)
  })
  watchDebounced(flow.getViewport, () => deps.save(), { debounce: 160 })
  watch(
    () => shell.fullscreen,
    async () => {
      shell.sidebarOpen = false
      await nextTick()
      deps.onFullscreen(canvasFrame(scene.surface.value))
    },
  )
}

function manipulateCamera(scene: CanvasScene, halt: () => void, clearFit: () => void) {
  halt()
  clearFit()
  scene.presence.navigate()
}

function landedOn(scene: CanvasScene, save: () => void, id: string) {
  void save()
  scene.presence.activity(id, true)
}

async function zoomBy(
  clearFit: () => void,
  move: (
    apply: (options: ViewportHelperFunctionOptions) => Promise<boolean>,
    ms: number,
  ) => Promise<boolean>,
  landed: (id?: string) => void,
  step: (options: ViewportHelperFunctionOptions) => Promise<boolean>,
) {
  clearFit()
  if (await move(step, 150)) landed()
}

async function fitCard(
  scene: CanvasScene,
  deps: {
    navigationFit: { value: string | undefined }
    fitsCard: { readonly value: boolean }
    fitTarget: { readonly value: GraphNode | undefined }
    fittedCard: { value: boolean }
    centre: (node: GraphNode, animate?: boolean) => Promise<boolean>
    fitAll: (animate?: boolean) => Promise<boolean>
    landed: (id?: string) => void
  },
) {
  const { navigationFit, fitsCard, fitTarget, fittedCard, centre, fitAll, landed } = deps
  if (!scene.nodes.all.value.length) return
  navigationFit.value = undefined
  const target = fitsCard.value && fitTarget.value
  fittedCard.value = !!target
  if (target ? await centre(target, true) : await fitAll()) landed(target ? target.id : '')
}

async function resetZoom(
  scene: CanvasScene,
  deps: {
    nodes: CanvasScene['nodes']['all']
    view: () => Viewport
    clearFit: () => void
    panTo: (viewport: Viewport, animate?: boolean) => Promise<boolean>
    landed: (id?: string) => void
  },
) {
  const { nodes, view, clearFit, panTo, landed } = deps
  if (!nodes.value.length) return
  clearFit()
  const area = scene.paging.frame()
  if (!area) return
  const viewport = view()
  const x = (area.width / 2 - viewport.x) / viewport.zoom
  const y = (area.height / 2 - viewport.y) / viewport.zoom
  if (await panTo({ x: area.width / 2 - x, y: area.height / 2 - y, zoom: 1 }, true)) landed()
}

/** Whether the camera already places a card exactly where showing it would: centred at 100 % or at fit zoom, on its page. */
function cardInPlace(scene: CanvasScene, view: () => Viewport, id: string) {
  const node = scene.nodes.find(id)
  if (!node || !isCard(node) || scene.focus.maximized.value) return false
  const area = scene.paging.frame()
  if (!area) return false
  if (scene.paging.active.value) {
    const page = scene.paging.pages.value.find((candidate) => candidate.id === id)
    return (
      !!page && scene.paging.current.value?.id === id && sameView(view(), pageViewport(page, area))
    )
  }
  return sameView(view(), pageViewport(nodeBounds(node), area))
}

async function showCard(
  scene: CanvasScene,
  locate: (target: CanvasTarget, animate?: boolean) => Promise<boolean>,
  view: () => Viewport,
  node: GraphNode,
  animate: boolean,
) {
  if (!isCard(node) || scene.focus.maximized.value) return false
  // Already where showing it would put it: keep the camera and any typing focus.
  if (cardInPlace(scene, view, node.id)) {
    scene.windows.cancelReveal()
    return true
  }
  scene.focus.clearContent()
  scene.windows.cancelReveal()
  // Blurring can remove a focus-exempt terminal from a filtered overview.
  const canvas = scene.route.canvasId.value
  await nextTick()
  if (canvas !== scene.route.canvasId.value) return false
  return locate(scene.paging.active.value ? { page: node.id } : { fitNodeId: node.id }, animate)
}

export function useCanvasCamera(scene: CanvasScene) {
  const { flow } = scene
  const { t } = useI18n()
  const { zoomIn, zoomOut } = flow
  const { all: nodes, find } = scene.nodes
  const state: CameraState = { resizeFrame: 0 }
  const { view, zoomLimits, ready, halt, move, animating, panTo, setScreenView, fitAll, centre } =
    cameraCore(scene)
  onScopeDispose(halt)
  const { toolbar, fittedCard, navigationFit, fitTarget, fitsCard, clearFit, preserveFitTarget } =
    useFitControl(scene)

  const manipulate = () => manipulateCamera(scene, halt, clearFit)
  watchAgentLayout(scene, { fitTarget, view, panTo, centre })
  const location = (): CanvasLocation => locationOf(scene, view)
  function save(remember?: boolean) {
    return saveCamera(scene, state, { animating, location, queueResize }, remember)
  }
  function settled(request: CanvasRequest | undefined) {
    settledCamera(scene, state, location, request)
  }
  const landed = (id = '') => landedOn(scene, save, id)
  function fit() {
    return fitCard(scene, {
      navigationFit,
      fitsCard,
      fitTarget,
      fittedCard,
      centre,
      fitAll,
      landed,
    })
  }
  /** Return to 100 % around the point at the centre of the view. */
  function actualSize() {
    return resetZoom(scene, { nodes, view, clearFit, panTo, landed })
  }
  const zoom = (step: typeof zoomIn) => zoomBy(clearFit, move, landed, step)
  // A page targets a terminal, a free camera targets a node or a world-space region.
  // Only an explicit device handoff may focus the frame. Never activate its contents.
  function moveCamera(
    target: CanvasTarget,
    node: GraphNode | undefined,
    area: FrameArea,
    animate: boolean,
  ) {
    return moveCameraOn(scene, { centre, panTo, navigationFit }, target, node, area, animate)
  }
  async function locate(target: CanvasTarget, animate = true) {
    return locateOn(
      scene,
      { find, t, clearFit, resetGesture, moveCamera, panTo, landed, view },
      target,
      animate,
    )
  }
  function show(node: GraphNode, animate = true) {
    return showCard(scene, locate, view, node, animate)
  }
  const inPlace = (id: string) => cardInPlace(scene, view, id)
  watchFitted(scene, { find, navigationFit, panTo })
  const restoreView = (
    request: CanvasRequest | undefined,
    instance: string,
    id: string,
    area: FrameArea,
    animate: boolean,
  ) => restoreCanvasView(scene, { request, instance, id, area, animate, panTo, fitAll })
  /** Place the camera where the request or the revealed terminal says; false when neither does. */
  const restoreTarget = (
    request: CanvasRequest | undefined,
    id: string,
    animate: boolean,
    current: () => boolean,
  ) => restoreTargetOn(scene, { find, locate, settled, request, id, animate, current })
  const restoreSaved = (
    request: CanvasRequest | undefined,
    instance: string,
    id: string,
    area: FrameArea,
    animate: boolean,
    current: () => boolean,
  ) =>
    restoreSavedOn(scene, {
      restoreView,
      settled,
      animating,
      request,
      instance,
      id,
      area,
      animate,
      current,
    })
  /** Apply the open request, or this canvas's remembered view, once it can be drawn. */
  function restore(animate = false) {
    return restoreCamera(
      scene,
      state,
      { find, ready, clearFit, settled, restoreTarget, restoreSaved },
      animate,
    )
  }
  // Both a newly measurable surface and an empty graph can end the wait.
  function resume() {
    if (state.pending?.waiting && ready.value) void restore(state.pending.animate)
  }
  watch(ready, resume, { flush: 'post' })
  /** The first card mounts the graph even when the route has not changed. */
  function mounted() {
    if (!state.pending) void restore()
  }
  function queueResize() {
    queueResizeCamera(scene, state, { resume, preserve: preserveCanvasCenter, setScreenView, save })
  }
  const navigation = useCanvasNavigation(scene)
  const resetGesture = navigation.resetPagingFeedback
  watchCameraFrame(scene, {
    queueResize,
    save,
    panTo,
    onFullscreen: (next) => {
      state.frame = next
    },
  })

  return {
    view,
    setScreenView,
    zoomLimits,
    navigation,
    toolbar,
    fitsCard,
    preserveFitTarget,
    clearFit,
    fit,
    actualSize,
    fitAll,
    panTo,
    manipulate,
    landed,
    locate,
    zoomIn: () => zoom(zoomIn),
    zoomOut: () => zoom(zoomOut),
    show,
    inPlace,
    /** Any user input ends a navigation fit; the camera is theirs again. */
    release() {
      navigationFit.value = undefined
    },
    resetGesture,
    location,
    save,
    restore,
    mounted,
    queueResize,
    /** Whether the first camera of this canvas is still being applied. */
    restoring: () => !!state.pending,
    /** Stop a camera animation before its graph is replaced. */
    halt,
  }
}
export type CanvasCamera = ReturnType<typeof useCanvasCamera>
