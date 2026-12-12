export interface TerminalGrid {
  cols: number
  rows: number
}
export function sameTerminalGrid(
  a: TerminalGrid | undefined,
  b: TerminalGrid | undefined,
): boolean {
  return !!a && !!b && a.cols === b.cols && a.rows === b.rows
}

/**
 * The largest grid of `cell`-sized cells that fits, within what a window may be. A box that is
 * a whole number of cells keeps them all, whatever the division rounds to.
 */
export function fitTerminalGrid(
  available: { width: number; height: number },
  cell: { width: number; height: number },
): TerminalGrid {
  const count = (length: number, each: number) => Math.floor(length / each + 1e-6)
  return {
    cols: Math.max(2, Math.min(500, count(available.width, cell.width))),
    rows: Math.max(1, Math.min(200, count(available.height, cell.height))),
  }
}

export function containTerminalScale(
  available: { width: number; height: number },
  content: { width: number; height: number },
  upscale = false,
): number {
  return Math.min(
    upscale ? Infinity : 1,
    available.width / content.width,
    available.height / content.height,
  )
}

/**
 * Where a frame goes in its host, from its top left corner.
 *
 * When a view expects a target grid (a maximized view's own size, or a card's shared normal
 * grid), the frame's bottom row sits where the target's bottom row will be — extra top rows clip
 * above the top edge — and any scaling fits the target grid rather than the taller frame. A view
 * asking for its own size stays at 1:1 in its own font; every other view scales to fit.
 */
export function placeFrame(view: {
  frame: { width: number; height: number }
  available: { width: number; height: number }
  /** The grid this view expects, in the frame's own pixels; none for an unowned projection. */
  target?: { width: number; height: number }
  /** Whether the view asks for its own size and stays unscaled at its own font. */
  direct?: boolean
  /** A projection may grow to fill a maximized view; a card shows it at most at its size. */
  upscale: boolean
}): { scale: number; top: number } {
  const scale = view.direct
    ? 1
    : containTerminalScale(view.available, view.target ?? view.frame, view.upscale)
  const top = view.target ? view.target.height - view.frame.height : 0
  return { scale, top }
}
