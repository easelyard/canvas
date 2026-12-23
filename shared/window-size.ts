import { defaultTerminalCell, type TerminalCell } from './settings.ts'

/** A card's header, in canvas pixels; the page's --card-header-height is set from it. */
export const cardHeaderHeight = 36
/** What a card takes around its terminal: the header and a border of one pixel. */
const chrome = { width: 2, height: cardHeaderHeight + 2 }
const cell = defaultTerminalCell()
export const defaultWindowSize = {
  width: Math.ceil(150 * cell.width) + chrome.width,
  height: 40 * cell.height + chrome.height,
} as const

/** The most `each`-long cells that fit `length`; float division must not lose a whole cell. */
export const cells = (length: number, each: number) => Math.floor(length / each + 1e-6)

/**
 * The grid of a window shown in a card of `size`, less `reserved` pixels above the terminal. The
 * server sizes the window by it and every browser expects it, so a card knows the grid of its new
 * size before the window has taken it.
 */
export function normalTerminalGrid(
  size: { width: number; height: number },
  cell: TerminalCell,
  reserved = 0,
) {
  return {
    cols: Math.max(2, Math.min(500, cells(size.width - chrome.width, cell.width))),
    rows: Math.max(1, Math.min(200, cells(size.height - chrome.height - reserved, cell.height))),
  }
}
