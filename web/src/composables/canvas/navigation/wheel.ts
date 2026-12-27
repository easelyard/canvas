import { WheelOwner } from '../../../utils/canvas/wheel-owner.ts'
import { clampZoom } from '../../../utils/zoom-steps.ts'
import type { CanvasScene } from '../scene/scene.ts'
import { gesturesBlocked } from './blocked.ts'
import type { PageGesture } from './page-gesture.ts'
import type { ModifierPan } from './pan.ts'

/** Whether a card's content scrolls by itself. While paging, only the active card's does. */
function contentTakesWheel(body: HTMLElement, event: WheelEvent, paged: boolean) {
  if (event.ctrlKey || !document.hasFocus() || body.closest('[inert]')) return false
  if (
    body.matches('.terminal-host') &&
    (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))
  )
    return false
  if (
    body.matches('.terminal-host, .terminal-drop-down, .note-content, [data-preview-kind="text"]')
  )
    return !paged || !!body.closest('.card-active')
  return body.dataset.contentActive === 'true'
}

/** The wheel scrolls a card's content, pans or zooms the canvas, or turns its pages. */
export function useWheelNavigation(scene: CanvasScene, page: PageGesture, pan: ModifierPan) {
  const { surface } = scene
  const owner = new WheelOwner<HTMLElement>()

  function wheel(event: WheelEvent) {
    if (gesturesBlocked(scene) || !surface.value) {
      page.cancel(false)
      return
    }
    const paged = scene.paging.active.value
    const panning = pan.held(event)
    const zooming = event.ctrlKey && !panning
    const target = event.target instanceof Element ? event.target : undefined
    const content = target?.closest<HTMLElement>('.card-content')
    const body = !panning && content && contentTakesWheel(content, event, paged) ? content : null
    const owned = owner.resolve(body, performance.now(), zooming)
    if (owned) page.cancel()
    // Keep native scrolling within this content; never transfer its tail elsewhere.
    if (owned && owned === body) {
      scene.presence.interact(event)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (owned) return

    const box = surface.value.getBoundingClientRect()
    const unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? box.height : 1
    const sideways = event.shiftKey && !event.deltaX
    const dx = (sideways ? event.deltaY : event.deltaX) * unit
    const dy = (sideways ? 0 : event.deltaY) * unit
    if (paged) {
      page.wheel(dx, dy, event.ctrlKey)
      return
    }
    scene.camera.manipulate()
    if (!zooming) {
      void scene.flow.panBy({ x: -dx, y: -dy })
      return
    }
    const view = scene.flow.getViewport()
    const zoom = clampZoom(
      view.zoom * 2 ** (-event.deltaY * unit * 0.002),
      scene.camera.zoomLimits.value,
    )
    const scale = zoom / view.zoom
    const x = event.clientX - box.left,
      y = event.clientY - box.top
    void scene.camera.setScreenView({
      zoom,
      x: x - (x - view.x) * scale,
      y: y - (y - view.y) * scale,
    })
  }

  return { wheel, reset: () => owner.reset() }
}
