import type { TerminalRef } from '../../../../shared/ids.ts'

/**
 * Where to go: a window, and the pane in it when the place naming it does (an agent in a list). A
 * pane given is made the window's focused pane, as a press on it would, so reading follows it.
 */
export interface WindowTarget extends TerminalRef {
  paneId?: string
}
export interface PaneFocus extends TerminalRef {
  paneId: string
}

export function samePane(a?: PaneFocus, b?: PaneFocus): boolean {
  return !!a && !!b && a.terminalId === b.terminalId && a.paneId === b.paneId
}
