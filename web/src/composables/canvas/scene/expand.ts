import { isSystemCanvas } from '../../../../../shared/system-canvases.ts'
import type { CanvasNode } from '../../../api/types.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'
import { windowAutomation } from '../../terminal/window-automation.ts'
import type { CanvasScene } from './scene.ts'

/** A card shown outside its canvas, maximized or detached, and the canvas it was opened from. */
export interface ExpandedCard {
  node: CanvasNode
  source: string
}

/** A terminal cannot be expanded once it closed, disappeared or was taken over. */
export function canExpandTerminal(scene: CanvasScene, id: string) {
  const { workspace } = scene
  return (
    !windowAutomation(id)?.takeover &&
    liveTerminalMetadata.value.get(id) !== null &&
    (!workspace.discovered || !!workspace.terminalFor(id))
  )
}

/** The card as it is now while it may stay expanded; both hosts close without one. */
export function expandable(
  scene: CanvasScene,
  { node, source }: ExpandedCard,
): CanvasNode | undefined {
  if (node.type === 'terminal' && !canExpandTerminal(scene, node.id)) return
  if (node.type === 'asset' && !scene.view.features.includes('assets')) return
  if (isSystemCanvas(source)) return node
  return scene.workspace.canvases
    .find((canvas) => canvas.id === source)
    ?.nodes.find((item) => item.id === node.id)
}
