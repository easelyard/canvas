import { ref, shallowRef } from 'vue'
import type { CanvasScene } from '../scene/scene.ts'
import { gesturesBlocked } from './blocked.ts'

/** With the chosen modifier held, the mouse pans from anywhere, cards included. */
export function useModifierPan(scene: CanvasScene) {
  const { shell, surface } = scene
  /** The modifier is held, so the pointer can grab the canvas. */
  const ready = ref(false)
  const panning = shallowRef<{ pointerId: number; x: number; y: number }>()

  const held = (event: KeyboardEvent | MouseEvent) =>
    event.altKey &&
    !event.metaKey &&
    scene.view.panModifier === (event.ctrlKey ? 'ctrl-alt' : 'alt') &&
    !shell.mobile &&
    !scene.paging.active.value &&
    !gesturesBlocked(scene)

  /** Take a press for panning; false leaves it to the card or the canvas below. */
  function start(event: PointerEvent) {
    const host = surface.value
    const target = event.target instanceof Element ? event.target : undefined
    if (
      event.button !== 0 ||
      event.pointerType !== 'mouse' ||
      !held(event) ||
      !target?.closest('.vue-flow') ||
      !host?.contains(target)
    )
      return false
    // Capture on the stage before the card can claim focus, mark a pane read or start a drag.
    event.preventDefault()
    event.stopPropagation()
    host.setPointerCapture(event.pointerId)
    panning.value = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    scene.camera.manipulate()
    return true
  }
  function move(event: PointerEvent) {
    const drag = panning.value
    if (!drag || event.pointerId !== drag.pointerId) return
    void scene.flow.panBy({ x: event.clientX - drag.x, y: event.clientY - drag.y })
    drag.x = event.clientX
    drag.y = event.clientY
  }
  function end() {
    const id = panning.value?.pointerId
    if (id !== undefined && surface.value?.hasPointerCapture(id))
      surface.value.releasePointerCapture(id)
    panning.value = undefined
  }
  function cancel() {
    end()
    ready.value = false
  }

  return { ready, panning, held, start, move, end, cancel }
}
export type ModifierPan = ReturnType<typeof useModifierPan>
