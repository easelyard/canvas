// Core answers queries from these same colours on launch, attach and live theme changes.
import { cssColour } from '../../shared/terminal-theme.ts'
import { CORE_CELL } from '../../shared/terminal-graphics.ts'
import { terminalTheme } from '../transport.ts'

export function coreDisplay() {
  const theme = terminalTheme()
  return {
    fg: cssColour(theme.foreground),
    bg: cssColour(theme.background),
    cursor: cssColour(theme.cursor),
    cell: [CORE_CELL.width, CORE_CELL.height],
  }
}
