import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { adjacentCanvas, type CanvasDirection } from '../../utils/canvas/canvas-jump.ts'
import { useCanvasScene } from './scene/scene.ts'

/** The canvases before and after the current one that also hold a window; none where not `offered`. */
export function useCanvasJumps(terminalId: string, offered: () => boolean) {
  const { t } = useI18n()
  const { workspace, route, reveal } = useCanvasScene()
  const jumps = computed(() => {
    if (!offered()) return []
    const entries = workspace.windowCanvases(terminalId)
    return (['previous', 'next'] as const).map((direction) => {
      const target = adjacentCanvas(entries, route.canvasId.value, direction)
      const action = t(`terminal.action.${direction}Canvas`)
      return {
        direction,
        possible: !!target,
        label: target ? t('terminal.action.canvasNamed', { action, name: target.name }) : action,
      }
    })
  })
  // A press has made the card active, so the jump keeps it so; keyboard use keeps button focus.
  function jump(direction: CanvasDirection, event: MouseEvent) {
    reveal.jump(terminalId, direction, event.detail === 0 ? 'button' : 'content')
  }
  return { jumps, jump }
}
