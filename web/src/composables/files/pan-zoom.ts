import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import {
  clampPan,
  maximumScale,
  presetScales,
  zoomPan,
  type Point,
  type Size,
} from '../../utils/files/image-zoom.ts'

type Preset = keyof ReturnType<typeof presetScales>
const centre: Point = { x: 0, y: 0 }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * Zooms and pans a picture inside `viewport`: the wheel and a pinch zoom about the pointer, a drag
 * pans, and a double click or a double tap goes between fitted and twice as large. Points are
 * measured from the viewport's centre in its own pixels, whatever the canvas is zoomed to.
 */
export function usePanZoom(
  viewport: Readonly<Ref<HTMLElement | null | undefined>>,
  /** The picture's own size, once it is known. */
  picture: Ref<Size | undefined>,
  readOnly: () => boolean,
) {
  const frame = shallowRef<Size>()
  const pan = shallowRef(centre)
  const chosen = ref<Preset | number>('auto')
  const dragging = ref(false)
  const ready = computed(() => !!picture.value && !!frame.value)
  const presets = computed(() =>
    picture.value && frame.value
      ? presetScales(picture.value, frame.value)
      : { auto: 1, fit: 1, cover: 1, actual: 1 },
  )
  const scale = computed(() =>
    typeof chosen.value === 'number' ? chosen.value : presets.value[chosen.value],
  )
  const minimumScale = computed(() => Math.min(0.05, presets.value.fit))
  const fitted = computed(() => chosen.value === 'auto' || chosen.value === 'fit')
  const canPan = computed(
    () =>
      !!picture.value &&
      !!frame.value &&
      (picture.value.width * scale.value > frame.value.width + 1 ||
        picture.value.height * scale.value > frame.value.height + 1),
  )
  const style = computed(() => ({
    width: `${(picture.value?.width ?? 0) * scale.value}px`,
    height: `${(picture.value?.height ?? 0) * scale.value}px`,
    transform: `translate(${pan.value.x}px, ${pan.value.y}px) translate(-50%, -50%)`,
    visibility: ready.value ? ('visible' as const) : ('hidden' as const),
  }))

  /** The pointers down, and the gesture they make: a drag with one, a pinch with two. */ const gestures =
    panZoomGestures({
      viewport,
      readOnly,
      picture,
      pan,
      chosen,
      dragging,
      frame,
      ready,
      canPan,
      fitted,
      scale,
      minimumScale,
    })
  onScopeDispose(gestures.stop)

  return {
    ready,
    presets,
    scale,
    minimumScale,
    fitted,
    canPan,
    dragging,
    pan,
    style,
    show: gestures.show,
    zoomBy: gestures.zoomBy,
  }
}

interface PanZoomCore {
  viewport: Readonly<Ref<HTMLElement | null | undefined>>
  readOnly: () => boolean
  picture: Ref<Size | undefined>
  pan: ShallowRef<Point>
  chosen: Ref<Preset | number>
  dragging: Ref<boolean>
  frame: ShallowRef<Size | undefined>
  ready: ComputedRef<boolean>
  canPan: ComputedRef<boolean>
  fitted: ComputedRef<boolean>
  scale: ComputedRef<number>
  minimumScale: ComputedRef<number>
}

function panZoomGestures(core: PanZoomCore) {
  const {
    viewport,
    readOnly,
    picture,
    pan,
    chosen,
    dragging,
    frame,
    ready,
    canPan,
    fitted,
    scale,
    minimumScale,
  } = core
  /** The pointers down, and the gesture they make: a drag with one, a pinch with two. */
  const pointers = new Map<number, Point>()
  let gesture:
    { center: Point; distance: number; scale: number; pan: Point; count: number } | undefined
  let touch: { id: number; at: number; point: Point; moved: boolean } | undefined
  let lastTap: { at: number; point: Point } | undefined
  let ignoreDoubleClickUntil = 0

  function localPoint(event: MouseEvent): Point {
    const element = viewport.value!,
      box = element.getBoundingClientRect()
    return {
      x: ((event.clientX - box.left) * element.clientWidth) / box.width - element.clientWidth / 2,
      y: ((event.clientY - box.top) * element.clientHeight) / box.height - element.clientHeight / 2,
    }
  }
  function moveTo(next: Point) {
    if (picture.value && frame.value)
      pan.value = clampPan(next, picture.value, frame.value, scale.value)
  }
  function scaleTo(next: number) {
    chosen.value = Math.min(maximumScale, Math.max(minimumScale.value, next))
  }
  function measure() {
    const [a, b] = [...pointers.values()] as [Point, Point?]
    return {
      center: b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a,
      distance: b ? Math.max(1, distance(a, b)) : 1,
      count: pointers.size,
    }
  }
  /** The gesture goes on from here: a pointer came or went, or the scale changed under it. */
  function restart() {
    gesture = pointers.size ? { ...measure(), scale: scale.value, pan: pan.value } : undefined
    dragging.value = !!gesture && (canPan.value || pointers.size > 1)
  }
  function release(id: number) {
    pointers.delete(id)
    if (viewport.value?.hasPointerCapture(id)) viewport.value.releasePointerCapture(id)
  }
  function stop() {
    for (const id of [...pointers.keys()]) release(id)
    touch = lastTap = undefined
    restart()
  }

  function show(preset: Preset) {
    stop()
    chosen.value = preset
    pan.value = centre
  }
  function zoomBy(factor: number, about = centre) {
    if (!ready.value) return
    const before = scale.value
    scaleTo(before * factor)
    moveTo(zoomPan(pan.value, scale.value / before, about))
    restart()
  }
  function toggle(point: Point) {
    if (fitted.value) zoomBy(Math.max(1 / scale.value, 2), point)
    else show('auto')
  }

  useEventListener(viewport, 'wheel', (event) => {
    if (readOnly()) return
    event.preventDefault()
    event.stopPropagation()
    const unit =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.value!.clientHeight : 1
    const steps = Math.max(-1, Math.min(1, event.deltaY * unit * -0.002))
    if (steps) zoomBy(Math.exp(steps), localPoint(event))
  })
  useEventListener(viewport, 'pointerdown', (event) => {
    if (readOnly() || !ready.value || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const point = localPoint(event)
    pointers.set(event.pointerId, point)
    viewport.value!.setPointerCapture(event.pointerId)
    if (event.pointerType === 'touch' && pointers.size === 1)
      touch = { id: event.pointerId, at: performance.now(), point, moved: false }
    else touch = lastTap = undefined
    restart()
  })
  useEventListener(viewport, 'pointermove', (event) => {
    if (!pointers.has(event.pointerId) || !gesture) return
    event.preventDefault()
    event.stopPropagation()
    const point = localPoint(event)
    pointers.set(event.pointerId, point)
    if (touch && distance(point, touch.point) > 6) {
      touch.moved = true
      lastTap = undefined
    }
    const current = measure()
    if (distance(current.center, gesture.center) > 3 || current.count > 1)
      ignoreDoubleClickUntil = performance.now() + 350
    if (current.count > 1) scaleTo((gesture.scale * current.distance) / gesture.distance)
    else if (!canPan.value) return
    moveTo(zoomPan(gesture.pan, scale.value / gesture.scale, gesture.center, current.center))
  })
  function pointerEnd(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return
    event.preventDefault()
    event.stopPropagation()
    const ended = touch?.id === event.pointerId ? touch : undefined
    touch = undefined
    release(event.pointerId)
    restart()
    const now = performance.now()
    if (event.type !== 'pointerup') lastTap = undefined
    else if (ended && !ended.moved && now - ended.at < 300) {
      if (lastTap && now - lastTap.at < 320 && distance(ended.point, lastTap.point) < 24) {
        toggle(ended.point)
        lastTap = undefined
        ignoreDoubleClickUntil = now + 500
      } else lastTap = { at: now, point: ended.point }
    }
  }
  useEventListener(viewport, ['pointerup', 'pointercancel', 'lostpointercapture'], pointerEnd)
  useEventListener(viewport, 'dblclick', (event) => {
    if (readOnly()) return
    event.preventDefault()
    event.stopPropagation()
    if (performance.now() >= ignoreDoubleClickUntil) toggle(localPoint(event))
  })
  useResizeObserver(viewport, () => {
    const { clientWidth: width, clientHeight: height } = viewport.value!
    if (!width || !height) return
    stop()
    frame.value = { width, height }
    moveTo(pan.value)
  })
  useEventListener(window, 'blur', stop)
  useEventListener(document, 'visibilitychange', () => {
    if (document.hidden) stop()
  })
  return { show, zoomBy, stop }
}
