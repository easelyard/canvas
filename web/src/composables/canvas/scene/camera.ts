import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { dequal } from 'dequal/lite'
import {
  getNodesInside,
  useNodesInitialized,
  type Node,
  type TransitionOptions,
  type ViewportTransform,
} from '@vue-flow/core'
import { useEventListener, useResizeObserver, watchDebounced } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiRevision } from '../../../api/api.ts'
import { activeInstance, activeInstanceId } from '../../instances/instances.ts'
import { notify } from '../../notify.ts'
import { canvasZoomLimits } from '../../../../../shared/canvas-zoom.ts'
import { uiZoom } from '../../ui-scale.ts'
import { canvasFrame, preserveCanvasCenter, type CanvasFrame } from '../../viewport.ts'
import { useCanvasNavigation } from '../canvas-navigation.ts'
import { anchoredViewport, type CanvasTarget } from '../../../utils/canvas/canvas-jump.ts'
import {
  cameraFromViewport,
  recallCanvasLocation,
  recallFreeCanvasLocation,
  resolveCanvasLocation,
  restoreCanvasPage,
  viewportFromCamera,
  type CanvasLocation,
} from '../../../utils/canvas/canvas-location.ts'
import { pageViewport } from '../../../utils/canvas/overview-paging.ts'
import { isCard } from './graph.ts'
import type { CanvasScene } from './scene.ts'

/**
 * Where the canvas is looking: restoring a view, following the user, and fitting cards.
 *
 * The interface scale enlarges everything, the canvas with it: a canvas at 100 % shows its cards at
 * the size the rest of the interface has. The camera and every address therefore count in interface
 * pixels, while Vue Flow draws and reports pointers in screen pixels. The two meet in `view` and
 * `setView` alone.
 */
export function useCanvasCamera(scene: CanvasScene) {
  const { workspace, shell, session, flow } = scene
  const { t } = useI18n()
  const { nodes, fitView, zoomIn, zoomOut, setViewport, getViewport, findNode } = flow
  const scaled = ({ x, y, zoom }: ViewportTransform, by: number) => ({
    x: x * by,
    y: y * by,
    zoom: zoom * by,
  })
  const view = () => scaled(getViewport(), 1 / uiZoom.value)
  const setView = (value: ViewportTransform, options?: TransitionOptions) =>
    setViewport(scaled(value, uiZoom.value), options)
  /** What Vue Flow may zoom between, in its screen pixels. */
  const zoomLimits = computed(() => ({
    min: canvasZoomLimits.min * uiZoom.value,
    max: canvasZoomLimits.max * uiZoom.value,
  }))
  const bounds = (node: Node) => ({
    ...node.position,
    width: node.data.width,
    height: node.data.height,
  })
  const measured = useNodesInitialized()
  const ready = computed(
    () => !nodes.value.length || (flow.viewportHelper.value.viewportInitialized && measured.value),
  )
  let pending: { animate: boolean; waiting: boolean } | undefined
  let frame: CanvasFrame | undefined
  let resizeFrame = 0

  // --- Fit control: alternates between the focused card and the whole canvas. ---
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
    const node = findNode(id)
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
      !(event.relatedTarget instanceof Node) ||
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
      (!scene.focus.windowFocused.value && !(active instanceof HTMLIFrameElement))
    )
      return
    return toolbar.value?.contains(active) ? findNode(toolbarTarget.value) : cardWithFocus(active)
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

  // Vue Flow resolves a completed transition, but not an interrupted one. Every
  // new move and every direct manipulation releases the previous caller.
  let interrupt: (() => void) | undefined
  function halt() {
    if (!interrupt) return
    interrupt()
    interrupt = undefined
    void setViewport(getViewport())
  }
  onScopeDispose(halt)
  function manipulate() {
    halt()
    clearFit()
    scene.presence.navigate()
  }
  async function move(apply: (options: TransitionOptions) => Promise<boolean>, ms: number) {
    halt()
    if (!ms || scene.reducedMotion.value || !workspace.pageVisible) return apply({})
    const cancelled = Promise.withResolvers<boolean>()
    const stop = (interrupt = () => cancelled.resolve(false))
    const done = await Promise.race([
      apply({ duration: ms, interpolate: 'linear', ease: (t) => 1 - (1 - t) ** 3 }),
      cancelled.promise,
    ])
    if (interrupt !== stop) return false
    interrupt = undefined
    return done
  }
  function panTo(viewport: ViewportTransform, animate = true) {
    const { x, y, zoom } = view()
    const same =
      Math.abs(x - viewport.x) < 0.01 &&
      Math.abs(y - viewport.y) < 0.01 &&
      Math.abs(zoom - viewport.zoom) < 0.00001
    return move((options) => setView(viewport, options), animate && !same ? 200 : 0)
  }
  /** A gesture's own view, already in the screen pixels of its events. */
  const setScreenView = (viewport: ViewportTransform) => move(() => setViewport(viewport), 0)
  const fitAll = (ms = 200) =>
    move((options) => fitView({ padding: 0.14, maxZoom: uiZoom.value, ...options }), ms)
  async function centre(node: Node, animate = false) {
    const area = scene.paging.frame()
    const rect = bounds(node)
    if (!area || !(await panTo(pageViewport(rect, area), animate))) return false
    // The native grid may resize during a glide. Correct the destination before recording it.
    const latest = flow.findNode(node.id)
    if (!latest) return false
    const actual = bounds(latest)
    return dequal(rect, actual) || panTo(pageViewport(actual, area), false)
  }
  // Keep the focused card under the user's eyes during an agent layout commit.
  watch(
    () => {
      const target = fitTarget.value
      if (!target || !scene.custom.value || scene.paging.active.value) return
      const id = scene.route.canvasId.value
      if (!workspace.state?.automation.edits?.some((e) => e.kind === 'canvas' && e.id === id))
        return
      return { id: target.id, ...bounds(target) }
    },
    (current, prior) => {
      const target = fitTarget.value
      if (
        !current ||
        !target ||
        !prior ||
        prior.id !== current.id ||
        scene.layout.gesturing() ||
        target.dragging ||
        target.resizing
      )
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
  function landed(id = '') {
    void save()
    scene.presence.activity(id, true)
  }
  async function fit() {
    if (!nodes.value.length) return
    navigationFit.value = undefined
    const target = fitsCard.value && fitTarget.value
    fittedCard.value = !!target
    if (target ? await centre(target, true) : await fitAll()) landed(target ? target.id : '')
  }
  /** Return to 100 % around the point at the centre of the view. */
  async function actualSize() {
    if (!nodes.value.length) return
    clearFit()
    const area = scene.paging.frame()
    if (!area) return
    const viewport = view()
    const x = (area.width / 2 - viewport.x) / viewport.zoom
    const y = (area.height / 2 - viewport.y) / viewport.zoom
    if (await panTo({ x: area.width / 2 - x, y: area.height / 2 - y, zoom: 1 }, true)) landed()
  }
  async function zoom(step: typeof zoomIn) {
    clearFit()
    if (await move(step, 150)) landed()
  }

  // A page targets a terminal, a free camera targets a node or a world-space region.
  // Only an explicit device handoff may focus the frame. Never activate its contents.
  async function locate(target: CanvasTarget, animate = true) {
    clearFit()
    resetGesture()
    const area = scene.paging.frame()
    if (!area || scene.focus.maximized.value) return false
    const id = target.fitNodeId ?? target.page
    const node = id && flow.findNode(id)
    if (id && !node) {
      notify.info(t(id.startsWith('runtime:') ? 'app.runtimeNotVisible' : 'app.cardNotVisible'))
      return false
    }
    if (target.page && node) {
      scene.paging.showWindow(node)
      if (!(await scene.paging.fit(animate, false))) return false
    } else if (node) {
      if (scene.paging.active.value) scene.paging.reset()
      if (!(await centre(node, animate))) return false
      navigationFit.value = node.id
    } else if (target.region) {
      if (!(await panTo(pageViewport(target.region, area, 0), animate))) return false
    } else return false
    const card = target.frameId && flow.findNode(target.frameId)
    const visible = card && getNodesInside([card], { x: 0, y: 0, ...area }, view(), true)[0]
    landed(visible ? visible.id : node && isCard(node) ? node.id : '')
    if (visible && !shell.mobile)
      scene.surface.value
        ?.querySelector<HTMLElement>(`.vue-flow__node[data-id="${CSS.escape(visible.id)}"]`)
        // Marked as keyboard focus is, however the user asked to follow the device here.
        ?.focus({ preventScroll: true, focusVisible: true })
    return true
  }
  async function show(node: Node, animate = true) {
    if (!isCard(node) || scene.focus.maximized.value) return false
    scene.focus.clearContent()
    scene.windows.cancelReveal()
    // Blurring can remove a focus-exempt terminal from a filtered overview.
    const canvas = scene.route.canvasId.value
    await nextTick()
    if (canvas !== scene.route.canvasId.value) return false
    return locate(scene.paging.active.value ? { page: node.id } : { fitNodeId: node.id }, animate)
  }
  // Keep a fitted card aligned when the terminal's first native grid settles.
  watch(
    () => {
      const node = navigationFit.value && flow.findNode(navigationFit.value)
      return node && bounds(node)
    },
    (rect, old) => {
      if (!rect || !old || scene.focus.maximized.value || scene.paging.active.value) return
      if (dequal(rect, old)) return
      const area = scene.paging.frame()
      if (area) void panTo(pageViewport(rect, area), false)
    },
    { flush: 'post' },
  )

  // --- The address: what is saved, and how a request becomes a camera. ---
  function location(): CanvasLocation {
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
  /** `remember` forces the view into browser storage, as when the tab is being hidden. */
  function save(remember?: boolean) {
    if (pending || interrupt || !session.authenticated || !workspace.topologyLoaded) return
    if (scene.focus.maximized.value) {
      return scene.route.save(location(), remember)
    }
    const next = canvasFrame(scene.surface.value)
    // A phone's layout width changed (rotation, keyboard): re-centre before saving.
    if (shell.mobile && (!next || (frame && Math.abs(frame.layoutWidth - next.layoutWidth) >= 1))) {
      queueResize()
      return
    }
    if (next) frame = next
    return scene.route.save(location(), remember)
  }
  function settled(request: typeof scene.route.request.value) {
    pending = undefined
    frame = canvasFrame(scene.surface.value)
    scene.route.restored(request, location())
  }
  /** Apply the open request, or this canvas's remembered view, once its nodes are measured. */
  async function restore(animate = false) {
    clearFit()
    const request = scene.route.request.value
    if (!session.authenticated || !workspace.topologyLoaded) return
    const id = scene.route.canvasId.value,
      instance = activeInstance.value.id
    const attempt = { animate, waiting: false }
    pending = attempt
    const current = () =>
      pending === attempt &&
      request === scene.route.request.value &&
      id === scene.route.canvasId.value &&
      instance === activeInstance.value.id
    await nextTick()
    if (!current()) return
    const area = scene.paging.frame()
    const anchor = request?.anchor
    const anchored = anchor && findNode(anchor.terminalId)
    // A shared terminal already has a position. Align it before the first paint.
    if (anchored && area && flow.viewportHelper.value.viewportInitialized) {
      await setViewport(anchoredViewport(anchor, anchored.position))
      if (!current()) return
    } else if (anchor && !anchored) scene.reveal.cancelJump()
    if (!nodes.value.length) return settled(request)
    if (!area || !ready.value) {
      attempt.waiting = true
      return
    }
    if (anchored) {
      settled(request)
      scene.reveal.finishJump(anchored)
      return
    }
    const revealed = scene.reveal.target(id, false)
    if (request?.fitNodeId || request?.region || request?.page) {
      await locate(request, animate)
      if (current()) settled(request)
      return
    }
    if (revealed && findNode(revealed.terminalId)) {
      settled(request)
      void scene.reveal.show(animate)
      return
    }
    const own = scene.route.current()
    const saved = request
      ? resolveCanvasLocation(
          request.location,
          workspace.canvases.map((canvas) => canvas.id),
        )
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
      else await fitAll(animate ? 200 : 0)
    }
    if (!current()) return
    settled(request)
    if (animate && !interrupt) scene.presence.activity('', true)
    void scene.reveal.show()
  }
  // Both a newly measurable surface and an empty graph can end the wait.
  function resume() {
    if (pending?.waiting && ready.value) void restore(pending.animate)
  }
  watch(ready, resume, { flush: 'post' })
  // The first card mounts the viewport even when the route has not changed.
  watch(
    flow.vueFlowRef,
    (element) => {
      if (element && !pending) void restore()
    },
    { flush: 'post' },
  )
  function nodesInitialized() {
    // VueFlow mounts new node components after its own node-store update.
    void nextTick().then(() => {
      void scene.reveal.show()
    })
  }

  // --- Following the frame: resize, rotation, keyboard and fullscreen. ---
  function queueResize() {
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => {
      if (pending) return resume()
      if (scene.paging.active.value) {
        void scene.paging.fit()
        return
      }
      if (!shell.mobile || scene.focus.maximized.value) return
      const next = canvasFrame(scene.surface.value)
      if (!next) return
      const previous = frame
      frame = next
      const viewport = getViewport()
      const centred = preserveCanvasCenter(viewport, previous, next)
      if (centred === viewport) return
      const id = scene.route.canvasId.value
      void setScreenView(centred).then(() => {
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
    if (viewport) void panTo(viewport, false)
  })
  watchDebounced(getViewport, () => save(), { debounce: 160 })

  const navigation = useCanvasNavigation({
    surface: scene.surface,
    getCanvasId: () => `${activeInstance.value.id}/${scene.route.canvasId.value}`,
    getViewport,
    setViewport: setScreenView,
    zoomLimits: () => zoomLimits.value,
    panBy: flow.panBy,
    press: scene.focus.press,
    panModifier: () => scene.view.panModifier,
    saveViewport: () => save(),
    onError: notify.error,
    blocked: () =>
      workspace.pending ||
      scene.menus.display.value ||
      scene.menus.minimap.value ||
      shell.modalOpen ||
      scene.focus.maximized.value ||
      shell.sidebarOpen ||
      (shell.mobile && shell.connectionsOpen),
    mobile: () => shell.mobile,
    editing: () => scene.layout.editing.value,
    gestureCancelled: () => scene.layout.cancelGesture(),
    onContentWheel: (event) => scene.presence.interact(event),
    onNavigate: manipulate,
    paging: {
      enabled: () => scene.paging.active.value,
      canMove: (direction) => !!scene.paging.neighbor(direction),
      move: (direction) => scene.paging.move(direction),
      recenter: (animate) => scene.paging.fit(animate, false),
    },
    beforeFullscreen: () => {
      clearFit()
      shell.closePanels()
      scene.menus.canvas.value = false
    },
  })
  const resetGesture = navigation.resetPagingFeedback
  watch(
    navigation.fullscreen,
    async (value) => {
      shell.fullscreen = value
      shell.sidebarOpen = false
      await nextTick()
      frame = canvasFrame(scene.surface.value)
    },
    { immediate: true },
  )
  watch(
    () => shell.mobile,
    () => {
      if (!scene.layout.editing.value) navigation.touchCancel()
    },
  )

  return {
    view,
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
    /** Any user input ends a navigation fit; the camera is theirs again. */
    release() {
      navigationFit.value = undefined
    },
    resetGesture,
    location,
    save,
    restore,
    nodesInitialized,
    queueResize,
    /** Window-by-window browsing has no free pan, including with the middle button. */
    guardMiddleDrag(event: MouseEvent) {
      if (
        scene.paging.active.value &&
        event.button === 1 &&
        !(event.target as Element)?.closest('.terminal-host')
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    /** Whether the first camera of this canvas is still being applied. */
    restoring: () => !!pending,
    /** Stop a camera animation before its graph is replaced. */
    halt,
  }
}
export type CanvasCamera = ReturnType<typeof useCanvasCamera>
