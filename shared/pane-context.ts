export interface PanePoint {
  column: number
  row: number
  cols: number
  rows: number
  layout: string
}
export interface PaneContext {
  bootId: string
  paneId: string
  name: string
}
/**
 * What a person can do to a pane: the menu's commands, and `focus`, which makes it the window's
 * focused pane as a press on it does, for going to one pane of a window from elsewhere.
 */
export type PaneAction =
  | { action: 'rename'; name: string }
  | { action: 'split-right' | 'split-down' | 'zoom' | 'close' | 'focus' }
