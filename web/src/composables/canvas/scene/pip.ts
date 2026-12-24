import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { notify } from '../../notify.ts'
import type { CanvasNode } from '../../../api/types.ts'
import type { CanvasScene } from './scene.ts'
import { windowAutomation } from '../../terminal/window-automation.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'

interface PictureInPicture {
  requestWindow(size: { width: number; height: number }): Promise<Window>
}

// Only the host is new. The scene keeps the card, drafts, API and terminal session.
export function usePictureInPicture(scene: CanvasScene) {
  const api = (window as Window & { documentPictureInPicture?: PictureInPicture })
    .documentPictureInPicture
  const focused = shallowRef(false)
  const current = shallowRef<{ target: Window; source: string; node: CanvasNode }>()
  const card = computed(() => {
    const shown = current.value
    if (!shown) return
    const { source, node } = shown
    if (
      node.type === 'terminal' &&
      (windowAutomation(node.id)?.takeover ||
        liveTerminalMetadata.value.get(node.id) === null ||
        (scene.workspace.discovered && !scene.workspace.terminalFor(node.id)))
    )
      return
    if (!source) return node
    return scene.workspace.canvases
      .find((c) => c.id === source)
      ?.nodes.find((n) => n.id === node.id)
  })
  function holds(kind: string, id: string) {
    return current.value?.node.type === kind && current.value.node.id === id
  }
  let generation = 0
  function close() {
    generation++
    const shown = current.value
    if (!shown) return
    focused.value = false
    current.value = undefined
    if (shown.node.type === 'note') void scene.edits.flushNotes(shown.source)
    shown.target.close()
  }
  watch(card, (value) => {
    if (!value) close()
  })
  onScopeDispose(close)
  async function open(id: string) {
    if (!api || scene.layout.editing.value) return
    const placed = scene.canvas.value?.nodes.find((n) => n.id === id)
    const node = placed ?? scene.graph.terminalOf(id) ?? scene.focus.terminal.value
    if (!node || node.id !== id || (node.type === 'terminal' && windowAutomation(id)?.takeover))
      return
    const source = placed ? scene.route.canvasId.value : ''
    const request = ++generation
    try {
      const target =
        current.value?.target ??
        (await api.requestWindow({
          width: Math.min(node.width, 900),
          height: Math.min(node.height, 650),
        }))
      if (generation !== request) {
        if (target !== current.value?.target) target.close()
        return
      }
      if (!current.value) {
        target.addEventListener('focus', () => {
          if (current.value?.target === target) focused.value = true
        })
        target.addEventListener('blur', () => {
          if (current.value?.target === target) focused.value = false
        })
        target.addEventListener(
          'pagehide',
          () => {
            if (current.value?.target === target) close()
          },
          { once: true },
        )
      } else if (current.value.node.type === 'note')
        void scene.edits.flushNotes(current.value.source)
      if (scene.focus.terminal.value?.id === id || scene.focus.cardId.value === id)
        void scene.focus.dismiss()
      current.value = { target, node, source }
      focused.value = target.document.hasFocus()
      if (!card.value) {
        close()
        return
      }
      scene.focus.requestFocus({ kind: node.type, id }, 'pip')
    } catch (error) {
      notify.error(error)
    }
  }
  return { focused, supported: !!api, current, card, holds, open, close }
}
