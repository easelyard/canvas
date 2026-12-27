import type { GraphNode } from '../../composables/canvas/scene/nodes.ts'

/** What a card is called; an untitled note has no name. */
export const cardName = (node: GraphNode): string | undefined =>
  (node.type === 'asset'
    ? node.data.asset.name
    : node.type === 'note'
      ? node.data.title
      : node.type === 'terminal'
        ? node.data.name
        : '') || undefined
