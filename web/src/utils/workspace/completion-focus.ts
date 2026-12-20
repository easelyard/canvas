import type { TerminalRef } from '../../../../shared/ids.ts'
import { aggregateStatus, type ProgramStatus } from '../../../../shared/status.ts'
import { sameCompletion, type CompletionToken } from '../../../../shared/completion.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'

/**
 * Where to go: a window, and the pane in it when the place naming it does (an agent in a list). A
 * pane given is made the window's focused pane, as a press on it would, so reading follows it.
 */
export interface WindowTarget extends TerminalRef {
  paneId?: string
}
export interface PaneFocus extends TerminalRef {
  paneId: string
  painted?: CompletionToken
}
export interface FocusedStatus extends PaneFocus {
  status: ProgramStatus
  original: ProgramStatus
}

export function samePane(a?: PaneFocus, b?: PaneFocus): boolean {
  return !!a && !!b && a.terminalId === b.terminalId && a.paneId === b.paneId
}

/** Retain the prior displayed state until the matching result has painted. */
export function focusedCompletionStatus(
  topology: readonly RuntimeSnapshot[],
  focus: PaneFocus | undefined,
  previous?: FocusedStatus,
): FocusedStatus | undefined {
  if (!focus) return
  for (const runtime of topology) {
    if (runtime.status !== 'online' || runtime.error) continue
    for (const space of runtime.spaces) {
      const pane = space.terminals
        .find((t) => t.id === focus.terminalId)
        ?.panes.find((pane) => pane.id === focus.paneId)
      if (!pane) continue
      let status = pane.status
      if (status === 'done' && pane.completion) {
        if (sameCompletion(pane.completion, focus.painted)) status = 'idle'
        else if (previous && samePane(focus, previous)) status = previous.status
      }
      return { ...focus, status, original: pane.status }
    }
  }
}

/** Only the attended pane is projected; siblings retain their own unread state. */
export function projectFocusedTopology(
  topology: RuntimeSnapshot[],
  focus?: FocusedStatus,
): RuntimeSnapshot[] {
  if (!focus || focus.status === focus.original) return topology
  for (const [r, runtime] of topology.entries())
    for (const [s, space] of runtime.spaces.entries()) {
      const index = space.terminals.findIndex((t) => t.id === focus.terminalId)
      if (index < 0) continue
      const window = space.terminals[index]!
      const panes = window.panes.map((pane) =>
        pane.id === focus.paneId ? { ...pane, status: focus.status } : pane,
      )
      const status = aggregateStatus(panes.map((pane) => pane.status))
      const terminals = space.terminals.with(index, { ...window, panes, status })
      const spaces = runtime.spaces.with(s, { ...space, terminals })
      return topology.with(r, { ...runtime, spaces })
    }
  return topology
}
