import type { Node } from '@vue-flow/core'

/** What a card is called; an untitled note has no name. */
export const cardName = ({ data }: Pick<Node, 'data'>): string | undefined =>
  data.asset?.name || data.title || data.name || undefined
