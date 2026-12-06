// The display facts Canvas tells a terminal: at start, so its first paint already has them, and
// again when a client attaches. One value for both, so a program asking for its colours sees the
// same ones whichever moment it asks.
import { cssColour, terminalTheme } from '../../shared/terminal-theme.ts'
import { CORE_CELL } from './input.ts'

export function coreDisplay() {
  return {
    fg: cssColour(terminalTheme.foreground),
    bg: cssColour(terminalTheme.background),
    cursor: cssColour(terminalTheme.cursor),
    cell: [CORE_CELL.width, CORE_CELL.height],
  }
}
