import { nextTick, shallowRef, watch } from 'vue'
import type { Node } from '@vue-flow/core'
import type { CanvasScene } from './scene.ts'

interface Morph {
  phase: 'leave' | 'enter'
  /** Vertical travel in pixels; its sign follows the canvases' sidebar order. */
  shift: number
  /** A window that jumps between canvases stays still while the rest moves. */
  anchor?: { terminalId: string }
}

/** Canvas switches move content along sidebar order: the old cards leave, the new enter. */
export function useCanvasMorph(scene: CanvasScene) {
  const state = shallowRef<Morph>()
  let animations: Animation[] = []

  function cancel() {
    state.value = undefined
  }
  /** Native animation completion follows reduced motion and cancellation. There
   * is no independent timer racing node initialization or a newer navigation. */
  async function finished() {
    await nextTick()
    const roots = [scene.surface.value, scene.focus.overlay.value].filter(
      (root): root is HTMLElement => !!root,
    )
    const running = roots
      .flatMap((root) => root.getAnimations({ subtree: true }))
      .filter((animation) => {
        // An anchored window may be the only card. Its jump buttons still fade out.
        if (animation instanceof CSSAnimation)
          return ['canvas-morph-in', 'canvas-morph-fade-out'].includes(animation.animationName)
        if (!(animation instanceof CSSTransition) || !(animation.effect instanceof KeyframeEffect))
          return false
        const target = animation.effect.target
        if (target?.matches('.canvas-background')) return state.value?.phase === 'leave'
        return (
          animation.transitionProperty === 'translate' &&
          target?.matches('.vue-flow__node, .empty-state, .focus-overlay > article')
        )
      })
    animations = running
    await Promise.allSettled(running.map((animation) => animation.finished))
    if (animations === running) animations = []
  }
  const presentable = () =>
    !scene.shell.featurePage &&
    !scene.route.request.value &&
    scene.workspace.topologyLoaded &&
    scene.workspace.pageVisible &&
    !scene.reducedMotion.value

  /** Play the current canvas out before the route moves on. Resolves false if superseded. */
  async function leave(to: string, anchor?: Morph['anchor']) {
    if (!presentable()) {
      cancel()
      return true
    }
    const order = [
      'overview',
      'working-set',
      ...scene.workspace.orderedCanvases.map((canvas) => canvas.id),
    ]
    const morph: Morph = {
      phase: 'leave',
      shift: order.indexOf(to) < order.indexOf(scene.route.canvasId.value) ? -48 : 48,
      anchor,
    }
    state.value = morph
    await finished()
    return state.value === morph
  }
  /** Reveal the destination as soon as the route changes, independently of measurement. */
  function enter() {
    const morph = state.value
    if (morph?.phase !== 'leave') return
    if (scene.reducedMotion.value || !scene.workspace.pageVisible) {
      cancel()
      return
    }
    const entering = (state.value = { ...morph, phase: 'enter' })
    void finished().then(() => {
      if (state.value === entering) state.value = undefined
    })
  }
  watch([scene.reducedMotion, () => scene.workspace.pageVisible], ([reduced, visible]) => {
    if (reduced || !visible) {
      for (const animation of animations) animation.finish()
    }
  })

  return {
    state,
    cancel,
    leave,
    enter,
    nodeClass(node: Node) {
      if (node.id === state.value?.anchor?.terminalId) return 'canvas-morph-anchor'
    },
  }
}
export type CanvasMorph = ReturnType<typeof useCanvasMorph>
