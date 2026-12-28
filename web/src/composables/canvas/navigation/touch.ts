import type { Viewport } from '@xyflow/vue'
import { swipePage } from '../../../utils/canvas/overview-paging.ts'
import { touchViewport, type TouchPosition } from '../../mobile-layout.ts'
import type { CanvasScene } from '../scene/scene.ts'
import { gesturesBlocked } from './blocked.ts'
import type { PageGesture } from './page-gesture.ts'

/** Fingers this close to where they started still tap. */
const TAP_SLOP = 6
const AXIS_SLOP = 8
/** The click a browser makes up after a touch arrives within this time and distance of it. */
const CLICK_MS = 500
const CLICK_DISTANCE = 24

const distance = (from: TouchPosition, to: TouchPosition) =>
  Math.hypot(to.x - from.x, to.y - from.y)
const at = (touch: Touch): TouchPosition => ({ x: touch.clientX, y: touch.clientY })
/** Cards open on a tap, so a gesture may start on one; other controls keep their touches. */
const keepsTouch = (target: Element | undefined, controls: string) =>
  !target?.closest('.card-preview-button, .overview-create') && !!target?.closest(controls)

interface Gesture {
  fingers: number
  spread: number
  start: TouchPosition
  latest: TouchPosition
  viewport: Viewport
  paged: boolean
  axis?: 'x' | 'y'
}
/** A finger on a card whose layout is edited. The card follows it; the canvas only watches. */
interface CardTouch {
  id: number
  start: TouchPosition
  moved: boolean
  ended?: boolean
}

function measure(touches: TouchList, surface: HTMLElement, flow: CanvasScene['flow']) {
  const box = surface.getBoundingClientRect()
  const first = at(touches[0]!),
    second = touches[1] ? at(touches[1]) : first
  const point = {
    x: (first.x + second.x) / 2 - box.left,
    y: (first.y + second.y) / 2 - box.top,
  }
  return {
    fingers: Math.min(2, touches.length),
    spread: distance(first, second),
    start: point,
    latest: point,
    viewport: { ...flow.getViewport() },
  }
}

/** How far a finger went, along the axis it first took. */
function swipe(touch: Gesture) {
  const x = touch.latest.x - touch.start.x,
    y = touch.latest.y - touch.start.y
  if (Math.max(Math.abs(x), Math.abs(y)) >= AXIS_SLOP)
    touch.axis ??= Math.abs(x) > Math.abs(y) ? 'x' : 'y'
  return { x: touch.axis === 'y' ? 0 : x, y: touch.axis === 'x' ? 0 : y }
}

function moveCard(event: TouchEvent, touches: TouchList, card: CardTouch) {
  const finger = [...touches].find((touch) => touch.identifier === card.id)
  if (card.ended || !finger || touches.length > 1) {
    event.preventDefault()
    event.stopPropagation()
  } else card.moved ||= distance(card.start, at(finger)) >= TAP_SLOP
}

/** Drop the click that follows a gesture. */
function swallowClick(
  event: MouseEvent,
  mobile: boolean,
  lastTouch: TouchPosition | undefined,
  noClickUntil: number,
) {
  const target = event.target instanceof Element ? event.target : undefined
  if (
    !keepsTouch(target, 'button, a, input, select') &&
    mobile &&
    event.detail > 0 &&
    lastTouch &&
    performance.now() < noClickUntil &&
    distance(lastTouch, { x: event.clientX, y: event.clientY }) < CLICK_DISTANCE
  ) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}

/** One finger pans or turns the page; two pan and zoom. */
export function useTouchNavigation(scene: CanvasScene, page: PageGesture) {
  const { shell, surface } = scene
  let gesture: Gesture | undefined
  let moved = false
  let noClickUntil = 0
  let lastTouch: TouchPosition | undefined
  let onCard: CardTouch | undefined

  function claim() {
    moved = true
    noClickUntil = performance.now() + CLICK_MS
  }
  function releaseCard() {
    if (!onCard) return
    scene.layout.cancelGesture()
    onCard = undefined
  }

  function startOnCard(event: TouchEvent, target: Element | undefined) {
    const { touches } = event
    if (
      !scene.layout.editing.value ||
      gesture ||
      !target?.closest('.card-layout-mask, .layout-resize-control')
    )
      return false
    if (!onCard && touches.length === 1) {
      onCard = { id: touches[0]!.identifier, start: at(touches[0]!), moved: false }
      return true
    }
    if (onCard?.moved) {
      event.stopPropagation()
      return true
    }
    // A second finger takes an unmoved card's touch over for the canvas.
    if (touches.length > 1) {
      releaseCard()
      event.stopPropagation()
    }
    return false
  }
  function beginTouch(touches: TouchList, target: Element | undefined) {
    // A fresh touch is an independent tap, even immediately after panning.
    if (touches.length === 1) noClickUntil = 0
    if (keepsTouch(target, 'button, a, input, select, .file-preview-host')) return false
    moved = false
    if (scene.paging.active.value) page.hold()
    else scene.camera.manipulate()
    return true
  }
  function start(event: TouchEvent) {
    const { touches } = event
    if (!shell.mobile || gesturesBlocked(scene) || !surface.value || !touches.length) return
    const target = event.target instanceof Element ? event.target : undefined
    if (startOnCard(event, target)) return
    if (!gesture && !beginTouch(touches, target)) return
    if (!gesture?.paged)
      gesture = {
        ...measure(touches, surface.value!, scene.flow),
        paged: scene.paging.active.value,
      }
    if (touches.length > 1) {
      claim()
      if (gesture.paged) page.cancel()
    }
  }

  function move(event: TouchEvent) {
    const { touches } = event
    if (onCard) {
      moveCard(event, touches, onCard)
      return
    }
    if (!gesture || !shell.mobile || gesturesBlocked(scene) || !surface.value || !touches.length)
      return
    const current = measure(touches, surface.value!, scene.flow)
    const travelled = distance(gesture.start, current.latest) >= TAP_SLOP
    if (gesture.paged) {
      gesture.latest = current.latest
      if (current.fingers > 1) page.cancel()
      if (page.held()) {
        const { x, y } = swipe(gesture)
        page.drag(-x, -y)
        if (!travelled) return
      }
    } else if (current.fingers !== gesture.fingers) {
      gesture = { ...current, paged: false }
      return
    } else {
      if (!moved && !travelled) return
      scene.camera.manipulate()
      void scene.camera.setScreenView(
        touchViewport(
          gesture.viewport,
          gesture.start,
          current.latest,
          gesture.spread,
          current.spread,
          scene.camera.zoomLimits.value,
        ),
      )
    }
    claim()
    event.preventDefault()
    event.stopPropagation()
  }
  function end(event: TouchEvent) {
    const { touches } = event
    if (onCard) {
      if (onCard.moved) noClickUntil = performance.now() + CLICK_MS
      onCard.ended ||= ![...touches].some((touch) => touch.identifier === onCard!.id)
      if (!touches.length) onCard = undefined
      return
    }
    if (!gesture || (gesture.paged && touches.length)) return
    if (moved) {
      claim()
      if (event.changedTouches[0]) lastTouch = at(event.changedTouches[0])
    }
    if (gesture.paged) {
      const { x, y } = swipe(gesture)
      gesture = undefined
      if (page.held() && scene.paging.active.value && !gesturesBlocked(scene))
        page.release(swipePage(x, y))
      return
    }
    gesture =
      touches.length && surface.value
        ? { ...measure(touches, surface.value, scene.flow), paged: false }
        : undefined
  }
  function cancel() {
    releaseCard()
    if (gesture && moved && !gesture.paged) void scene.camera.save()
    gesture = undefined
    page.cancel()
  }
  function click(event: MouseEvent) {
    swallowClick(event, shell.mobile, lastTouch, noClickUntil)
  }
  /** What the canvas is changed under the fingers. */
  function reset() {
    releaseCard()
    if (!scene.paging.active.value) gesture = undefined
  }

  return { start, move, end, cancel, click, reset }
}
