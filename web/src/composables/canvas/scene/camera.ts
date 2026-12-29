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
import { emptyGraphRestoreAction } from './camera-restore.ts'
import type { CanvasScene } from './scene.ts'

type FrameArea = { width: number; height: number }

interface CameraState {
  pending?: { animate: boolean; waiting: boolean }
  frame?: CanvasFrame
  resizeFrame: number
}

/** Two viewports that would put the camera in the same place, within a hundredth of a pixel. */
function sameView(a: Viewport, b: Viewport) {
  return (
    Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.zoom - b.zoom) < 0.00001
  )
}

/**
 * Where the canvas is looking: restoring a view, following the user, and fitting cards.
 *
 * The interface scale enlarges everything, the canvas with it: a canvas at 100 % shows its cards at
 * the size the rest of the interface has. The camera and every address therefore count in interface
 * pixels, while Vue Flow draws and reports pointers in screen pixels. The two meet in `view` and
 * `setView` alone.
 */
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
type CameraCore = ReturnType<typeof cameraCore>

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
type FitControl = ReturnType<typeof useFitControl>

function useCameraPersistence(scene: CanvasScene, core: CameraCore, onResume: () => void) {
  const { workspace, shell, session, flow } = scene
  const state: CameraState = { resizeFrame: 0 }

  function location(): CanvasLocation {
    const instance = activeInstance.value.id,
      canvas = scene.route.canvasId.value
    // An empty canvas has no framing to restore when its first cards arrive.
    if (scene.custom.value && !scene.canvas.value?.nodes.length) return { instance, canvas }
    const area = scene.paging.frame(),
      page = scene.paging.current.value
    const viewport =
      area && scene.paging.active.value && page ? pageViewport(page, area) : core.view()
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

  function save(remember?: boolean) {
    if (state.pending || core.animating() || !session.authenticated || !workspace.topologyLoaded)
      return
    if (scene.focus.maximized.value) return scene.route.save(location(), remember)
    const next = canvasFrame(scene.surface.value)
    // A phone's layout width changed (rotation, keyboard): re-centre before saving.
    if (
      shell.mobile &&
      (!next || (state.frame && Math.abs(state.frame.layoutWidth - next.layoutWidth) >= 1))
    ) {
      queueResize()
      return
    }
    if (next) state.frame = next
    return scene.route.save(location(), remember)
  }

  function settled(request: CanvasRequest | undefined) {
    state.pending = undefined
    state.frame = canvasFrame(scene.surface.value)
    scene.route.restored(request, location())
  }

  function queueResize() {
    cancelAnimationFrame(state.resizeFrame)
    state.resizeFrame = requestAnimationFrame(() => {
      if (state.pending) return onResume()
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
      const centred = preserveCanvasCenter(viewport, previous, next)
      if (centred === viewport) return
      const id = scene.route.canvasId.value
      void core.setScreenView(centred).then(() => {
        if (id === scene.route.canvasId.value && !scene.focus.maximized.value) save()
      })
    })
  }

  useResizeObserver(scene.surface, queueResize)
  useEventListener(window, 'resize', queueResize)
  useEventListener(window, 'beforeunload', () => save())
  // The view at the moment the tab is hidden is the one to come back to.
  useEventListener(document, 'visibilitychange', () => save(document.hidden || undefined))
  watch(
    () => shell.viewport,
    () => void nextTick(queueResize),
  )
  // An address means the same view at every interface scale, so it says what to show at a new one.
  watch(uiZoom, async () => {
    const camera = scene.route.current()?.camera
    await nextTick()
    if (scene.paging.active.value) return queueResize()
    const area = scene.paging.frame()
    const viewport = camera && area && viewportFromCamera(camera, area)
    if (viewport) void core.panTo(viewport, false)
  })
  watchDebounced(flow.getViewport, () => save(), { debounce: 160 })
  watch(
    () => shell.fullscreen,
    async () => {
      shell.sidebarOpen = false
      await nextTick()
      state.frame = canvasFrame(scene.surface.value)
    },
  )

  return { state, location, save, settled, queueResize, restoring: () => !!state.pending }
}
type CameraPersistence = ReturnType<typeof useCameraPersistence>

function watchCameraTargets(scene: CanvasScene, core: CameraCore, fitControl: FitControl) {
  const { find } = scene.nodes
  // Keep the focused card under the user's eyes during an agent layout commit.
  watch(
    () => {
      const target = fitControl.fitTarget.value
      if (!target || !scene.custom.value || scene.paging.active.value) return
      const id = scene.route.canvasId.value
      if (!scene.workspace.state?.automation.edits?.some((e) => e.kind === 'canvas' && e.id === id))
        return
      return nodeBounds(target)
    },
    (current, prior) => {
      const target = fitControl.fitTarget.value
      if (!current || !target || !prior || prior.id !== current.id || scene.layout.gesturing())
        return
      if (current.width !== prior.width || current.height !== prior.height) {
        void core.centre(target)
      } else if (current.x !== prior.x || current.y !== prior.y) {
        const { x, y, zoom } = core.view()
        void core.panTo(
          { x: x + (prior.x - current.x) * zoom, y: y + (prior.y - current.y) * zoom, zoom },
          false,
        )
      }
    },
    { flush: 'post' },
  )
  // Keep a fitted card aligned when the terminal's first native grid settles.
  watch(
    () => {
      const node = find(fitControl.navigationFit.value)
      return node && nodeBounds(node)
    },
    (rect, old) => {
      if (!rect || !old || scene.focus.maximized.value || scene.paging.active.value) return
      if (dequal(rect, old)) return
      const area = scene.paging.frame()
      if (area) void core.panTo(pageViewport(rect, area), false)
    },
    { flush: 'post' },
  )
}

function useCameraActions(
  scene: CanvasScene,
  core: CameraCore,
  fitControl: FitControl,
  save: (remember?: boolean) => void,
  resetGesture: () => void,
) {
  const { t } = useI18n()
  const { all: nodes, find } = scene.nodes
  const { zoomIn, zoomOut } = scene.flow

  function manipulate() {
    core.halt()
    fitControl.clearFit()
    scene.presence.navigate()
  }
  function landed(id = '') {
    void save()
    scene.presence.activity(id, true)
  }
  async function zoom(step: typeof zoomIn) {
    fitControl.clearFit()
    if (await core.move(step, 150)) landed()
  }
  async function fit() {
    if (!nodes.value.length) return
    fitControl.navigationFit.value = undefined
    const target = fitControl.fitsCard.value && fitControl.fitTarget.value
    fitControl.fittedCard.value = !!target
    if (target ? await core.centre(target, true) : await core.fitAll())
      landed(target ? target.id : '')
  }
  /** Return to 100 % around the point at the centre of the view. */
  async function actualSize() {
    if (!nodes.value.length) return
    fitControl.clearFit()
    const area = scene.paging.frame()
    if (!area) return
    const viewport = core.view()
    const x = (area.width / 2 - viewport.x) / viewport.zoom
    const y = (area.height / 2 - viewport.y) / viewport.zoom
    if (await core.panTo({ x: area.width / 2 - x, y: area.height / 2 - y, zoom: 1 }, true)) landed()
  }
  // A page targets a terminal, a free camera targets a node or a world-space region.
  // Only an explicit device handoff may focus the frame. Never activate its contents.
  async function moveCamera(
    target: CanvasTarget,
    node: GraphNode | undefined,
    area: FrameArea,
    animate: boolean,
  ): Promise<boolean> {
    if (target.page && node) {
      scene.paging.showWindow(node)
      return (await scene.paging.fit(animate, false)) ?? false
    }
    if (node) {
      if (scene.paging.active.value) scene.paging.reset()
      if (!(await core.centre(node, animate))) return false
      fitControl.navigationFit.value = node.id
      return true
    }
    return target.region ? core.panTo(pageViewport(target.region, area, 0), animate) : false
  }
  async function locate(target: CanvasTarget, animate = true) {
    fitControl.clearFit()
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
    const { x, y, zoom: scale } = core.view()
    const seen = {
      x: -x / scale,
      y: -y / scale,
      width: area.width / scale,
      height: area.height / scale,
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
  /** Whether the camera already places a card exactly where showing it would: centred at 100 % or at fit zoom, on its page. */
  function inPlace(id: string) {
    const node = find(id)
    if (!node || !isCard(node) || scene.focus.maximized.value) return false
    const area = scene.paging.frame()
    if (!area) return false
    if (scene.paging.active.value) {
      const page = scene.paging.pages.value.find((candidate) => candidate.id === id)
      return (
        !!page &&
        scene.paging.current.value?.id === id &&
        sameView(core.view(), pageViewport(page, area))
      )
    }
    return sameView(core.view(), pageViewport(nodeBounds(node), area))
  }
  async function show(node: GraphNode, animate = true) {
    if (!isCard(node) || scene.focus.maximized.value) return false
    // Already where showing it would put it: keep the camera and any typing focus.
    if (inPlace(node.id)) {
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

  return {
    manipulate,
    landed,
    fit,
    actualSize,
    locate,
    zoomIn: () => zoom(zoomIn),
    zoomOut: () => zoom(zoomOut),
    show,
    inPlace,
  }
}

function useCameraRestore(
  scene: CanvasScene,
  core: CameraCore,
  fitControl: FitControl,
  persist: CameraPersistence,
  locate: (target: CanvasTarget, animate?: boolean) => Promise<boolean>,
) {
  const { workspace, session, flow } = scene
  const { find } = scene.nodes
  const { state, settled } = persist

  async function restoreView(
    request: CanvasRequest | undefined,
    instance: string,
    id: string,
    area: FrameArea,
    animate: boolean,
  ) {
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
      if (viewport) await core.panTo(viewport, animate)
      else await core.fitAll(animate)
    }
  }

  async function restoreTarget(
    request: CanvasRequest | undefined,
    id: string,
    animate: boolean,
    current: () => boolean,
  ) {
    if (request && !!(request.fitNodeId || request.region || request.page)) {
      await locate(request, animate)
      if (current()) settled(request)
      return true
    }
    const revealed = scene.reveal.target(id, false)
    if (revealed && find(revealed.terminalId)) {
      settled(request)
      void scene.reveal.show(animate)
      return true
    }
    return false
  }

  async function alignAnchor(
    request: CanvasRequest | undefined,
    area: FrameArea | undefined,
    current: () => boolean,
  ) {
    const anchor = request?.anchor
    const anchored = anchor && find(anchor.terminalId)
    // A shared terminal already has a position. Align it before the first paint.
    if (anchor && anchored && area && flow.viewportInitialized.value) {
      await flow.setViewport(anchoredViewport(anchor, anchored.position))
      if (!current()) return 'aborted' as const
    }
    if (anchor && !anchored) scene.reveal.cancelJump()
    return anchored
  }

  /** Apply the open request, or this canvas's remembered view, once it can be drawn. */
  async function restore(animate = false) {
    fitControl.clearFit()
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
    if (!scene.nodes.all.value.length) {
      if (emptyGraphRestoreAction(workspace.discovered) === 'defer') {
        state.pending = undefined
        return
      }
      if (request?.anchor) scene.reveal.cancelJump()
      return settled(request)
    }
    const anchored = await alignAnchor(request, area, current)
    if (anchored === 'aborted') return
    if (!area || !core.ready.value) {
      attempt.waiting = true
      return
    }
    if (anchored) {
      settled(request)
      scene.reveal.finishJump(anchored)
      return
    }
    if (await restoreTarget(request, id, animate, current)) return
    await restoreView(request, instance, id, area, animate)
    if (!current()) return
    settled(request)
    if (animate && !core.animating()) scene.presence.activity('', true)
    void scene.reveal.show()
  }

  // Both a newly measurable surface and an empty graph can end the wait.
  function resume() {
    if (state.pending?.waiting && core.ready.value) void restore(state.pending.animate)
  }
  watch(core.ready, resume, { flush: 'post' })
  /** The first card mounts the graph even when the route has not changed. */
  function mounted() {
    if (!state.pending) void restore()
  }

  return { restore, resume, mounted }
}

export function useCanvasCamera(scene: CanvasScene) {
  const core = cameraCore(scene)
  onScopeDispose(core.halt)
  const fitControl = useFitControl(scene)
  const navigation = useCanvasNavigation(scene)
  const resetGesture = navigation.resetPagingFeedback
  const persist = useCameraPersistence(scene, core, () => restoration.resume())
  const actions = useCameraActions(scene, core, fitControl, persist.save, resetGesture)
  watchCameraTargets(scene, core, fitControl)
  const restoration = useCameraRestore(scene, core, fitControl, persist, actions.locate)

  return {
    view: core.view,
    setScreenView: core.setScreenView,
    zoomLimits: core.zoomLimits,
    navigation,
    toolbar: fitControl.toolbar,
    fitsCard: fitControl.fitsCard,
    preserveFitTarget: fitControl.preserveFitTarget,
    clearFit: fitControl.clearFit,
    fitAll: core.fitAll,
    panTo: core.panTo,
    ...actions,
    /** Any user input ends a navigation fit; the camera is theirs again. */
    release() {
      fitControl.navigationFit.value = undefined
    },
    resetGesture,
    location: persist.location,
    save: persist.save,
    restore: restoration.restore,
    mounted: restoration.mounted,
    queueResize: persist.queueResize,
    /** Whether the first camera of this canvas is still being applied. */
    restoring: persist.restoring,
    /** Stop a camera animation before its graph is replaced. */
    halt: core.halt,
  }
}
export type CanvasCamera = ReturnType<typeof useCanvasCamera>
