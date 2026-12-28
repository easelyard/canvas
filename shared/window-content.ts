/** A rectangle of the window grid, in cells. */
export interface GridRect {
  x: number
  y: number
  width: number
  height: number
}

/** Where one pane's text sits in the window grid the browser mirrors. */
export interface PaneMapPane {
  id: string
  name: string
  cwd?: string
  rect: GridRect
  /** Pane rows, counted from the top of `rect`, that continue the row above them (soft wraps). */
  wrapped?: number[]
  /** Cells of `rect` this pane does not show, as `[row, from, to)` runs in pane coordinates. */
  covered?: Array<[number, number, number]>
}

/** The panes of the screen a window last painted, top pane first. */
export interface PaneMap {
  /** The painted layout token; a browser reads its mirror only while it shows this layout. */
  layout: string
  cols: number
  rows: number
  panes: PaneMapPane[]
}

export interface WindowContentOpen {
  id: string
  filename: string
  size: number
  mime: string
  url: string
  originPreview?: boolean
}

/** At most this many paths are checked on the connection for one scan. */
export const MAX_CHECKED_PATHS = 1000
