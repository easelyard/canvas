import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useWindowFocus } from '@vueuse/core'
import { notify } from '../../notify.ts'
import { expandable, type ExpandedCard } from './expand.ts'
import type { CanvasScene } from './scene.ts'

interface PictureInPicture {
  requestWindow(size: { width: number; height: number }): Promise<Window>
}

interface DetachedWindow {
  target: Window
  focused: Readonly<Ref<boolean>>
}
type DetachedCard = DetachedWindow & ExpandedCard

/** One card at a time in a document picture-in-picture window, beside any maximized card. */
export function usePictureInPicture(scene: CanvasScene) {
  const api = (window as Window & { documentPictureInPicture?: PictureInPicture })
    .documentPictureInPicture
  const current = shallowRef<DetachedCard>()
  const card = computed(() => current.value && expandable(scene, current.value))
  const holds = (id: string) => current.value?.node.id === id

  /** The latest request for a window; closing withdraws it. */
  let request = 0
  function release(shown: DetachedCard) {
    if (shown.node.type === 'note') void scene.edits.flushNotes(shown.source)
  }
  /** Give the card back to its canvas. The main window stays as it is, its focus included. */
  function close() {
    request++
    const shown = current.value
    if (!shown) return
    current.value = undefined
    release(shown)
    // Focus asked for while the card was away is not due when it returns by itself.
    const { request: waiting } = scene.focus
    if (waiting.value?.card.id === shown.node.id) waiting.value = undefined
    shown.target.close()
  }
  watch(card, (value) => {
    if (current.value && !value) close()
  })
  onScopeDispose(close)

  async function open(source: string, id: string) {
    const maximized = scene.focus.node.value
    const node = maximized?.id === id ? maximized : scene.graph.nodeOf(id)
    if (!api || !node || scene.layout.editing.value) return
    if (!expandable(scene, { node, source })) return
    const started = ++request
    try {
      let host: DetachedWindow | undefined = current.value
      if (!host) {
        const target = await api.requestWindow({
          width: Math.min(node.width, 900),
          height: Math.min(node.height, 650),
        })
        if (started !== request) return target.close()
        target.addEventListener('pagehide', () => {
          // The last window's event can arrive after the next one opened.
          if (current.value?.target === target) close()
        })
        host = { target, focused: useWindowFocus({ window: target }) }
      } else release(current.value!)
      if (maximized?.id === id) void scene.focus.dismiss()
      current.value = { target: host.target, focused: host.focused, node, source }
      if (!card.value) return close()
      scene.focus.requestFocus({ kind: node.type, id }, 'pip')
    } catch (error) {
      notify.error(error)
    }
  }

  /** The card's own command: unlike closing the window, it leads back to where the card came from. */
  async function returnToCanvas() {
    const shown = current.value
    if (!shown) return
    window.focus()
    if (!(await scene.layout.leave()) || current.value !== shown || !scene.reveal.prepare()) return
    const {
      node: { id, type },
      source,
    } = shown
    const inView =
      !scene.shell.featurePage &&
      !scene.focus.maximized.value &&
      scene.route.canvasId.value === source &&
      scene.reveal.cardInView(id)
    close()
    if (!inView) {
      if (type === 'terminal') {
        const left = source === 'working-set' && !scene.workspace.workingSetIds.has(id)
        return scene.reveal.goTo(left ? 'overview' : source, { terminalId: id })
      }
      await scene.visit(source, { fitNodeId: id })
      if (current.value || scene.route.canvasId.value !== source || scene.shell.featurePage) return
    }
    scene.focus.requestFocus({ kind: type, id }, 'canvas')
  }

  return {
    supported: !!api,
    current,
    card,
    focused: computed(() => !!current.value?.focused.value),
    holds,
    open,
    close,
    returnToCanvas,
  }
}
