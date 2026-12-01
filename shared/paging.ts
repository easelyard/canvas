// A Feature's list a page at a time, as the Assets timeline and the Automation page's sessions are.

/** How many rows a page holds; the first is too small to need a pager for most lists. */
export const pageSizes = [15, 50, 100] as const
export const maxPageSize = pageSizes.at(-1)!
export const defaultPageSize = 50

/** One page of a list. */
export interface Page<T> {
  items: T[]
  total: number
  /** From 1; the page holding the focused row when one was asked for. */
  page: number
}
