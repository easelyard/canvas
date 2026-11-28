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

/** What one pane shows: its logical lines, coloured runs and OSC 8 links. */
export interface ContentPane {
  id: string
  name: string
  cwd?: string
  columns?: number
  lines: string[]
  coloredText?: string[]
  links: Array<{ label: string; url: string }>
}

export type WindowContentItem =
  | { id: string; kind: 'file'; label: string; path: string | null }
  | { id: string; kind: 'link'; label: string; url: string }

export interface WindowContentPane {
  id: string
  name: string
  cwd?: string
  items: WindowContentItem[]
}

export interface WindowContentScan {
  panes: WindowContentPane[]
  truncated: boolean
  incomplete?: boolean
}

export interface WindowContentOpen {
  id: string
  filename: string
  size: number
  mime: string
  url: string
  temporary: boolean
  sourcePreview?: boolean
}

/** At most this many paths are checked on the source for one scan. */
export const MAX_CHECKED_PATHS = 200

/** An absolute directory path without control characters, as a window's working directory. */
export const validCwd = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith('/') &&
  value.length <= 8192 &&
  !/[\x00-\x1f\x7f-\x9f]/u.test(value)
