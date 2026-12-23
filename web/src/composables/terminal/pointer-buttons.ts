import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener, useRafFn } from '@vueuse/core'
import type { TouchpadControl } from '../../utils/terminal/touchpad-gesture.ts'

type HoldableButton = 'left' | 'middle'

// A press that stays this close to where it started does not scroll.
const deadZone = 6
// Pixels past the dead zone at which scrolling is fastest.
const fullDeflection = 74

/** The touchpad's buttons: the left one holds, the middle one clicks or, moved, scrolls. */
export function usePointerButtons(
  send: (action: TouchpadControl) => void,
  disabled: () => boolean,
) {
  const press = shallowRef<{
    button: HoldableButton
    target: HTMLElement
    pointer: number
    x: number
    y: number
    moved: boolean
  }>()
  let deflection = { x: 0, y: 0 }
  // The distance sets the speed, not how far it scrolls. A late frame does not catch up.
  const scroll = useRafFn(
    ({ delta }) => {
      const { x, y } = deflection
      const distance = Math.hypot(x, y)
      const speed = 4 * Math.min(distance - deadZone, fullDeflection)
      const scale = ((speed / distance) * Math.min(delta, 100)) / 1000
      send({ type: 'scroll', x: x * scale, y: y * scale })
    },
    { immediate: false },
  )
  function release(cancelled: boolean) {
    scroll.pause()
    if (!press.value) return
    const { button, target, pointer, moved } = press.value
    press.value = undefined
    if (button === 'left') send({ type: 'left', pressed: false, cancelled })
    else if (!cancelled && !moved) send({ type: 'click', button })
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer)
  }
  function pointerdown(event: PointerEvent, button: HoldableButton) {
    if (event.button !== 0) return
    event.preventDefault()
    if (disabled() || press.value) return
    const target = event.currentTarget as HTMLElement
    press.value = {
      button,
      target,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    }
    target.setPointerCapture(event.pointerId)
    if (button === 'left') send({ type: 'left', pressed: true })
  }
  function pointermove(event: PointerEvent) {
    if (press.value?.pointer !== event.pointerId || press.value.button !== 'middle') return
    deflection = { x: event.clientX - press.value.x, y: event.clientY - press.value.y }
    if (Math.hypot(deflection.x, deflection.y) <= deadZone) {
      scroll.pause()
      return
    }
    press.value.moved = true
    scroll.resume()
  }
  const end = (cancelled: boolean) => (event: PointerEvent) => {
    if (press.value?.pointer === event.pointerId) release(cancelled)
  }
  const cancel = () => release(true)

  watch(disabled, cancel)
  useEventListener(window, 'blur', cancel)
  useEventListener(document, 'visibilitychange', cancel)
  onScopeDispose(cancel)

  return {
    held: computed(() => press.value?.button),
    cancel,
    /** The listeners of a button that can be held. */
    on: (button: HoldableButton) => ({
      pointerdown: (event: PointerEvent) => pointerdown(event, button),
      pointermove,
      pointerup: end(false),
      pointercancel: end(true),
      lostpointercapture: end(true),
      // A press by keyboard or assistive technology has no pointer.
      click: (event: MouseEvent) => {
        if (event.detail === 0) send({ type: 'click', button })
      },
    }),
  }
}
