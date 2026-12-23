import { nextTick, onBeforeUnmount } from 'vue'
import type { ViewportTransform } from '@vue-flow/core'
import { useEventListener } from '@vueuse/core'
import { t } from '../../../plugins/i18n.ts'
import { activeInstanceId } from '../../instances/instances.ts'
import { notify } from '../../notify.ts'
import { canvasFrame, preserveCanvasCenter, type CanvasFrame } from '../../viewport.ts'
import type { CanvasScene } from '../scene/scene.ts'
import { gesturesBlocked } from './blocked.ts'
import type { PageGesture } from './page-gesture.ts'

async function laidOut() {
  await nextTick()
  await new Promise(requestAnimationFrame)
}

/** The canvas alone on the screen, looking at the same place before, during and after. */
export function useCanvasFullscreen(scene: CanvasScene, page: PageGesture) {
  const { shell, surface } = scene
  const shown = () => `${activeInstanceId.value}/${scene.route.canvasId.value}`
  /** The view to come back to. */
  let previous: { canvas: string; viewport: ViewportTransform; frame?: CanvasFrame } | undefined
  let changing = false

  async function enter() {
    if (!surface.value) return
    page.cancel(false)
    scene.camera.clearFit()
    shell.closePanels()
    const viewport = { ...scene.flow.getViewport() },
      { clientWidth: width, clientHeight: height } = surface.value
    previous = { canvas: shown(), viewport, frame: canvasFrame(surface.value) }
    shell.fullscreen = true
    // Fullscreen the document so the app can still follow the visual viewport:
    // browsers force non-root fullscreen elements to fill the layout viewport.
    // Invoke before yielding to retain the original tap's user activation.
    try {
      await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })
      if (document.fullscreenElement !== document.documentElement)
        throw new Error('Fullscreen unavailable')
    } catch {
      notify.error(t('app.fullscreenDenied'))
    }
    // It may have been left while the browser was answering.
    if (!shell.fullscreen) return exit()
    await laidOut()
    if (!shell.fullscreen) return
    if (scene.paging.active.value) await scene.paging.fit()
    else
      await scene.camera.setScreenView({
        ...viewport,
        x: viewport.x + (surface.value.clientWidth - width) / 2,
        y: viewport.y + (surface.value.clientHeight - height) / 2,
      })
  }
  async function restore() {
    if (!shell.fullscreen) return
    scene.camera.manipulate()
    const saved = previous
    previous = undefined
    page.reset()
    shell.fullscreen = false
    await laidOut()
    if (scene.paging.active.value) await scene.paging.fit()
    else if (saved?.canvas === shown()) {
      const frame = canvasFrame(surface.value)
      await scene.camera.setScreenView(
        shell.mobile && frame
          ? preserveCanvasCenter(saved.viewport, saved.frame, frame)
          : saved.viewport,
      )
    }
    void scene.camera.save()
  }
  async function exit() {
    try {
      if (document.fullscreenElement === document.documentElement) await document.exitFullscreen()
    } catch {
      /* The browser may already have left fullscreen. */
    }
    await restore()
  }
  async function toggle() {
    if (changing) return
    changing = true
    try {
      await (shell.fullscreen ? exit() : enter())
    } finally {
      changing = false
    }
  }

  useEventListener(document, 'fullscreenchange', () => {
    if (!document.fullscreenElement) void restore()
  })
  useEventListener(
    window,
    'keydown',
    (event) => {
      // Where the browser is not in fullscreen itself, Escape does what it would do there.
      if (
        event.key !== 'Escape' ||
        !shell.fullscreen ||
        document.fullscreenElement ||
        gesturesBlocked(scene)
      )
        return
      event.preventDefault()
      event.stopImmediatePropagation()
      void restore()
    },
    true,
  )
  onBeforeUnmount(() => void exit())

  return { toggle, exit }
}
