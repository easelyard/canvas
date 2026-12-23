import type { ViewportTransform } from '@vue-flow/core'
import {
  pageDragOffset,
  PageWheelGesture,
  PAGE_GESTURE_IDLE_MS,
  type PageDirection,
} from '../../../utils/canvas/overview-paging.ts'
import type { CanvasScene } from '../scene/scene.ts'
import { gesturesBlocked } from './blocked.ts'

/** Browsing window by window: a stroke pulls the page along, then turns it or lets it go back. */
export function usePageGesture(scene: CanvasScene) {
  const stroke = new PageWheelGesture()
  /** How far the page is pulled from where it rests. */
  let pull: { base: ViewportTransform; x: number; y: number } | undefined
  let frame = 0
  let settle: ReturnType<typeof setTimeout> | undefined

  /**
   * Forget the pull before the camera moves for another reason. A wheel stroke stays consumed, so
   * its momentum cannot turn another page. Returns whether the page was pulled.
   */
  function reset() {
    const pulled = !!pull
    clearTimeout(settle)
    cancelAnimationFrame(frame)
    frame = 0
    pull = undefined
    if (stroke.pending) stroke.block()
    return pulled
  }
  /** Let a pulled page go back. */
  function cancel(animate = true) {
    if (reset() && scene.paging.active.value) void scene.paging.fit(animate, false)
  }
  /** End the stroke as well: the next wheel event starts another. */
  function end() {
    cancel()
    stroke.reset()
  }

  function draw() {
    cancelAnimationFrame(frame)
    frame = 0
    if (!pull || !scene.paging.active.value || gesturesBlocked(scene)) return
    const { base, x, y } = pull
    void scene.camera.setScreenView({ ...base, x: base.x + x, y: base.y + y })
  }
  /** Stop a page that is still returning, and hold it where it is. */
  function hold() {
    const base = { ...scene.flow.getViewport() }
    reset()
    void scene.camera.setScreenView(base)
    pull = { base, x: 0, y: 0 }
  }
  function drag(x: number, y: number) {
    const surface = scene.surface.value
    if (!surface || !scene.paging.active.value) return
    const horizontal = Math.abs(x) > Math.abs(y)
    const direction = horizontal ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up'
    pull = {
      base: pull?.base ?? { ...scene.flow.getViewport() },
      ...pageDragOffset(
        x,
        y,
        horizontal ? surface.clientWidth : surface.clientHeight,
        !scene.paging.neighbor(direction),
      ),
    }
    frame ||= requestAnimationFrame(draw)
  }
  /** Turn the page in a direction that has one; otherwise let it go back. */
  function release(direction?: PageDirection) {
    draw()
    reset()
    if (direction && scene.paging.neighbor(direction)) scene.paging.move(direction)
    else if (scene.paging.active.value) void scene.paging.fit(true, false)
  }

  function wheel(dx: number, dy: number, pinch: boolean) {
    const now = performance.now()
    // A pinch does nothing here, and neither does its wheel tail.
    if (pinch) {
      cancel()
      stroke.block(now)
      return
    }
    if (stroke.isIdle(now)) {
      draw()
      stroke.reset()
      reset()
    }
    const direction = stroke.consume(dx, dy, now)
    if (!direction && !stroke.pending) return
    drag(stroke.displacement.x, stroke.displacement.y)
    if (direction) {
      release(direction)
      return
    }
    clearTimeout(settle)
    settle = setTimeout(end, PAGE_GESTURE_IDLE_MS)
  }

  return { held: () => !!pull, reset, cancel, end, hold, drag, release, wheel }
}
export type PageGesture = ReturnType<typeof usePageGesture>
