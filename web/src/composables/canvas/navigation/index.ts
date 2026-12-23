import { onBeforeUnmount, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { activeInstanceId } from '../../instances/instances.ts'
import type { CanvasScene } from '../scene/scene.ts'
import { gesturesBlocked } from './blocked.ts'
import { useCanvasFullscreen } from './fullscreen.ts'
import { usePageGesture } from './page-gesture.ts'
import { useModifierPan } from './pan.ts'
import { useTouchNavigation } from './touch.ts'
import { useWheelNavigation } from './wheel.ts'

/** How a wheel, a mouse and fingers move the view. The camera decides where it may go. */
export function useCanvasNavigation(scene: CanvasScene) {
  const { shell } = scene
  const page = usePageGesture(scene)
  const pan = useModifierPan(scene)
  useEventListener(
    window,
    ['keydown', 'keyup'],
    (event) => {
      pan.ready.value = pan.held(event)
    },
    { capture: true },
  )
  const wheel = useWheelNavigation(scene, page, pan)
  const touch = useTouchNavigation(scene, page)
  const fullscreen = useCanvasFullscreen(scene, page)

  // What a gesture under way acts on is gone or covered: end it before anything moves the camera.
  watch(
    [
      activeInstanceId,
      scene.route.canvasId,
      () => scene.paging.active.value,
      () => gesturesBlocked(scene),
      () => shell.mobile,
      () => scene.view.panModifier,
    ],
    () => {
      pan.cancel()
      wheel.reset()
      touch.reset()
      if (scene.paging.active.value) page.cancel(false)
      else page.end()
    },
    { flush: 'sync' },
  )
  watch(
    () => shell.mobile,
    () => {
      if (!scene.layout.editing.value) touch.cancel()
    },
  )

  function interacted() {
    wheel.reset()
    page.end()
  }
  useEventListener(
    document,
    'pointerdown',
    (event) => {
      interacted()
      if (!pan.start(event)) scene.focus.press(event)
    },
    true,
  )
  useEventListener(document, ['focusin', 'keydown'], interacted, true)
  useEventListener(window, 'blur', () => {
    pan.cancel()
    wheel.reset()
    page.cancel(false)
  })
  onBeforeUnmount(page.reset)

  return {
    panReady: pan.ready,
    panning: pan.panning,
    panMove: pan.move,
    endPan: pan.end,
    resetPagingFeedback: page.reset,
    wheel: wheel.wheel,
    touchStart: touch.start,
    touchMove: touch.move,
    touchEnd: touch.end,
    touchCancel: touch.cancel,
    click: touch.click,
    toggleFullscreen: fullscreen.toggle,
    exitFullscreen: fullscreen.exit,
  }
}
