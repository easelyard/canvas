// Which canvases a card is on, and where a terminal lands on one it joins. Shared by every card
// type and by the canvas picker, so adding a card and listing its canvases cannot disagree.
import type { Canvas, CanvasNode, TerminalCanvasNode, WindowSize } from '../../api/types'

export interface WindowRef {
  sourceId: string
  spaceId: string
  windowId: string
}

/** The terminal node a canvas shows for a window, if it shows it. */
export function nodeForWindow(
  canvas: Pick<Canvas, 'nodes'>,
  sourceId: string,
  windowId: string,
): TerminalCanvasNode | undefined {
  return canvas.nodes.find(
    (node): node is TerminalCanvasNode =>
      node.type === 'terminal' && node.sourceId === sourceId && node.windowId === windowId,
  )
}

/** The node a canvas shows of a card: the same node, or another reference to the same Asset. */
export function nodeForCard(
  canvas: Pick<Canvas, 'nodes'>,
  nodeId: string,
  assetId?: string,
): CanvasNode | undefined {
  return canvas.nodes.find(
    (node) =>
      node.id === nodeId || (!!assetId && node.type === 'asset' && node.assetId === assetId),
  )
}

/** Every canvas that shows a window, in the order given (the sidebar's). */
export function canvasesWithWindow(
  canvases: readonly Canvas[],
  sourceId: string,
  windowId: string,
): Canvas[] {
  return canvases.filter((canvas) => !!nodeForWindow(canvas, sourceId, windowId))
}

/** Every canvas that shows a card, in the order given. */
export function canvasesWithCard(
  canvases: readonly Canvas[],
  nodeId: string,
  assetId?: string,
): Canvas[] {
  return canvases.filter((canvas) => !!nodeForCard(canvas, nodeId, assetId))
}

/**
 * The nodes new terminals take on a canvas: below what it holds, three to a row, each sized as the
 * workspace shows that window. The canvas picker and a card joining a canvas place them alike.
 */
export function placeTerminalNodes(
  canvas: Pick<Canvas, 'nodes'>,
  items: readonly WindowRef[],
  sizeOf: (item: WindowRef) => WindowSize,
  nextId: () => string,
): TerminalCanvasNode[] {
  let x = 0,
    y = canvas.nodes.length
      ? Math.max(...canvas.nodes.map((node) => node.y + node.height)) + 24
      : 0,
    rowHeight = 0
  return items.map((item, index) => {
    if (index && index % 3 === 0) {
      x = 0
      y += rowHeight + 24
      rowHeight = 0
    }
    const size = sizeOf(item)
    const node: TerminalCanvasNode = {
      type: 'terminal',
      id: nextId(),
      sourceId: item.sourceId,
      spaceId: item.spaceId,
      windowId: item.windowId,
      x,
      y,
      ...size,
    }
    x += size.width + 24
    rowHeight = Math.max(rowHeight, size.height)
    return node
  })
}
