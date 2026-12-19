// Which canvases a card is on, and where a terminal lands on one it joins. Shared by every card
// type and by the canvas picker, so adding a card and listing its canvases cannot disagree.
import type { Canvas, CanvasNode, TerminalCanvasNode, WindowSize } from '../../api/types.ts'

export interface WindowRef {
  terminalId: string
}
export function nodeForCard(canvas: Pick<Canvas, 'nodes'>, nodeId: string): CanvasNode | undefined {
  return canvas.nodes.find((node) => node.id === nodeId)
}

/** Every canvas that shows a card, in the order given. */
export function canvasesWithCard(canvases: readonly Canvas[], nodeId: string): Canvas[] {
  return canvases.filter((canvas) => !!nodeForCard(canvas, nodeId))
}

/** The gap between cards that join a canvas, and between their rows. */
const GAP = 24

/**
 * Where cards that join a canvas go: below everything it holds, left to right, three to a row,
 * each at its own size. Every way a card joins a canvas — the window picker, a card's Canvases, an
 * Asset added from its list — places it by this one rule, so a card never lands on another.
 */
export function placeBelow(
  canvas: Pick<Canvas, 'nodes'>,
  sizes: readonly WindowSize[],
): Array<{ x: number; y: number }> {
  let x = 0,
    y = canvas.nodes.length
      ? Math.max(...canvas.nodes.map((node) => node.y + node.height)) + GAP
      : 0,
    rowHeight = 0
  return sizes.map((size, index) => {
    if (index && index % 3 === 0) {
      x = 0
      y += rowHeight + GAP
      rowHeight = 0
    }
    const at = { x, y }
    x += size.width + GAP
    rowHeight = Math.max(rowHeight, size.height)
    return at
  })
}

/** New terminal nodes for windows joining a canvas, each sized as the workspace shows it. */
export function placeTerminalNodes(
  canvas: Pick<Canvas, 'nodes'>,
  terminalIds: readonly string[],
  sizeOf: (id: string) => WindowSize,
): TerminalCanvasNode[] {
  const sizes = terminalIds.map(sizeOf)
  return placeBelow(canvas, sizes).map((at, index) => ({
    type: 'terminal',
    id: terminalIds[index]!,
    ...at,
    ...sizes[index]!,
  }))
}
