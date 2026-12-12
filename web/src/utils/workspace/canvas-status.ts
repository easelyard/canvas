import { aggregateStatus, type ProgramStatus } from '../../../../shared/status'
import {
  isTerminalNode,
  type Canvas,
  type CanvasNode,
  type RuntimeResource,
  type WindowResource,
} from '../../api/types'

export interface WindowVisualState {
  status: ProgramStatus
  fresh: boolean
}
export interface CanvasIndicator {
  count: number
  status: ProgramStatus | null
}
export const needsAttention = (status: ProgramStatus) => status === 'attention' || status === 'done'

/** What a quieted terminal or canvas reports: nothing, wherever its status is summarized. */
export interface StatusMask {
  window?: (connectionId: string, windowId: string) => boolean
  canvas?: (canvasId: string) => boolean
}

/** Freshness gates attention animation; a background tab keeps its known status. */
export function windowVisualState(
  connection: RuntimeResource | undefined,
  window: WindowResource | undefined,
  fresh: boolean,
  masked = false,
): WindowVisualState {
  const available = !!window && connection?.status === 'online' && !connection.error
  const current = fresh && available && !masked
  const status = available && !masked && window.status !== 'error' ? window.status : 'unknown'
  return { status, fresh: current }
}

const indicator = (states: ProgramStatus[], count = states.length): CanvasIndicator => ({
  count,
  status: states.length ? aggregateStatus(states) : null,
})

/**
 * Summaries are independent of the active canvas, filters and mounted terminals; a canvas counts
 * the cards it shows, so a switched-off feature's cards are left out.
 */
export function canvasIndicators(
  canvases: readonly Canvas[],
  resources: readonly RuntimeResource[],
  shown: (node: CanvasNode) => boolean = () => true,
  mask: StatusMask = {},
): Record<string, CanvasIndicator> {
  const windows = new Map<string, ProgramStatus>()
  for (const connection of resources)
    for (const space of connection.spaces)
      for (const window of space.windows) {
        windows.set(
          `${connection.id}/${window.id}`,
          windowVisualState(connection, window, true, mask.window?.(connection.id, window.id))
            .status,
        )
      }
  /** A quieted canvas keeps its count but reports nothing of its own. */
  const quiet = (id: string, count: number) =>
    mask.canvas?.(id) ? indicator(count ? ['unknown'] : [], count) : undefined
  const result: Record<string, CanvasIndicator> = {
    overview: quiet('overview', windows.size) ?? indicator([...windows.values()]),
  }
  for (const canvas of canvases) {
    const states = canvas.nodes
      .filter(isTerminalNode)
      .map((node) => windows.get(`${node.runtimeId}/${node.windowId}`) || 'unknown')
    const count = canvas.nodes.filter(shown).length
    result[canvas.id] = quiet(canvas.id, count) ?? indicator(states, count)
  }
  return result
}

/** An online connection summarizes its windows; otherwise only its failure, or the connecting label, remains. */
export function connectionIndicator(
  connection: RuntimeResource | undefined,
  connecting: string,
  mask?: (connectionId: string, windowId: string) => boolean,
): { indicator: CanvasIndicator } | { unavailable: string } {
  if (connection?.status !== 'online' || connection.error)
    return { unavailable: connection?.error || connecting }
  return {
    indicator: indicator(
      connection.spaces.flatMap((space) =>
        space.windows.map(
          (window) =>
            windowVisualState(connection, window, true, mask?.(connection.id, window.id)).status,
        ),
      ),
    ),
  }
}

/** Agents, like canvas cards, report their highest-priority status; nothing is shown without agents. */
export function agentIndicator(
  agents: readonly { status: ProgramStatus }[],
  muted = false,
): CanvasIndicator | undefined {
  return agents.length
    ? indicator(agents.map((agent) => (muted ? 'unknown' : agent.status)))
    : undefined
}
