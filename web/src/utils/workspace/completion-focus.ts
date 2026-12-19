import { aggregateStatus, type ProgramStatus } from '../../../../shared/status.ts'
import { sameCompletion, type CompletionToken } from '../../../../shared/completion.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'

export interface WindowFocus {
  terminalId: string
}
/**
 * Where to go: a window, and the pane in it when the place naming it does (an agent in a list). A
 * pane given is made the window's focused pane, as a press on it would, so reading follows it.
 */
export interface WindowTarget extends WindowFocus {
  paneId?: string
}
export interface PaneFocus extends WindowFocus {
  paneId: string
  painted?: CompletionToken
}
export interface FocusedStatus extends PaneFocus {
  status: ProgramStatus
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
  const pane = topology
    .filter((runtime) => runtime.status === 'online' && !runtime.error)
    .flatMap((runtime) => runtime.spaces)
    .flatMap((space) => space.terminals)
    .find((terminal) => terminal.id === focus.terminalId)
    ?.panes.find((pane) => pane.id === focus.paneId)
  if (!pane) return
  let status = pane.status
  if (status === 'done' && pane.completion) {
    if (sameCompletion(pane.completion, focus.painted)) status = 'idle'
    else if (samePane(focus, previous) && previous?.status !== 'done') status = previous!.status
  }
  return { ...focus, status }
}

/** Only the attended pane is projected; siblings retain their own unread state. */
export function projectFocusedTopology(
  topology: readonly RuntimeSnapshot[],
  focus?: FocusedStatus,
): RuntimeSnapshot[] {
  if (!focus) return topology as RuntimeSnapshot[]
  return topology.map((runtime) =>
    !runtime.spaces.some((space) => space.terminals.some((t) => t.id === focus.terminalId))
      ? runtime
      : {
          ...runtime,
          spaces: runtime.spaces.map((space) => ({
            ...space,
            terminals: space.terminals.map((window) =>
              window.id !== focus.terminalId || !window.panes.length
                ? window
                : {
                    ...window,
                    panes: window.panes.map((pane) =>
                      pane.id === focus.paneId ? { ...pane, status: focus.status } : pane,
                    ),
                    status: aggregateStatus(
                      window.panes.map((pane) =>
                        pane.id === focus.paneId ? focus.status : pane.status,
                      ),
                    ),
                  },
            ),
          })),
        },
  )
}
