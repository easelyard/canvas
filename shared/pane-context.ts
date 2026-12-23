/**
 * A runtime's own name for the pane layout it painted, minted afresh whenever the panes move. It
 * is opaque, not a record id: only the runtime that minted it can tell whether it is still the
 * painted one, so everything between only carries it, bounded to this length.
 */
export const LAYOUT_TOKEN_MAX = 100
export const isLayoutToken = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= LAYOUT_TOKEN_MAX

export interface PanePoint {
  column: number
  row: number
  cols: number
  rows: number
  layout: string
}
export interface PaneRef {
  bootId: string
  paneId: string
}
export interface PaneContext extends PaneRef {
  name: string
}
/**
 * What a person can do to a pane: the menu's commands, and `focus`, which makes it the window's
 * focused pane as a press on it does, for going to one pane of a window from elsewhere.
 */
export type PaneAction =
  | { action: 'rename'; name: string }
  | { action: 'split-right' | 'split-down' }
  | { action: 'close' }
  | { action: 'zoom' }
  | { action: 'focus' }
