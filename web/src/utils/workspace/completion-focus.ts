import { aggregateStatus, type ProgramStatus } from '../../../../shared/status'
import { sameCompletion, type CompletionToken } from '../../../../shared/completion'
import type { RuntimeResource } from '../../api/types'

export interface WindowFocus {
  runtimeId: string
  windowId: string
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
  return (
    !!a && !!b && a.runtimeId === b.runtimeId && a.windowId === b.windowId && a.paneId === b.paneId
  )
}

/** Retain the prior displayed state until the matching result has painted. */
export function focusedCompletionStatus(
  resources: readonly RuntimeResource[],
  focus: PaneFocus | undefined,
  previous?: FocusedStatus,
): FocusedStatus | undefined {
  if (!focus) return
  const connection = resources.find(
    (connection) =>
      connection.id === focus.runtimeId && connection.status === 'online' && !connection.error,
  )
  const pane = connection?.spaces
    .flatMap((space) => space.windows)
    .find((window) => window.id === focus.windowId)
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
export function projectFocusedResources(
  resources: readonly RuntimeResource[],
  focus?: FocusedStatus,
): RuntimeResource[] {
  if (!focus) return resources as RuntimeResource[]
  return resources.map((connection) =>
    connection.id !== focus.runtimeId
      ? connection
      : {
          ...connection,
          spaces: connection.spaces.map((space) => ({
            ...space,
            windows: space.windows.map((window) =>
              window.id !== focus.windowId || !window.panes.length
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
