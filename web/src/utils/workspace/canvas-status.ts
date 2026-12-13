import { aggregateStatus, type ProgramStatus } from '../../../../shared/status'
import {
  isTerminalNode,
  type Canvas,
  type CanvasNode,
  type Runtime,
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
  window?: (runtimeId: string, windowId: string) => boolean
  canvas?: (canvasId: string) => boolean
}

/** Freshness gates attention animation; a background tab keeps its known status. */
export function windowVisualState(
  runtime: RuntimeResource | undefined,
  window: WindowResource | undefined,
  fresh: boolean,
  masked = false,
): WindowVisualState {
  const available = !!window && runtime?.status === 'online' && !runtime.error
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
  for (const runtime of resources)
    for (const space of runtime.spaces)
      for (const window of space.windows) {
        windows.set(
          `${runtime.id}/${window.id}`,
          windowVisualState(runtime, window, true, mask.window?.(runtime.id, window.id)).status,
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

/** The listings of one connection's runtimes, in the order its runtimes are shown. */
export function connectionResources(
  connectionId: string,
  runtimes: readonly Runtime[],
  resources: readonly RuntimeResource[],
): RuntimeResource[] {
  return runtimes
    .filter((runtime) => runtime.connectionId === connectionId)
    .flatMap((runtime) => resources.find((resource) => resource.id === runtime.id) ?? [])
}

export type ConnectionHealthState =
  'online' | 'partial' | 'failed' | 'offline' | 'connecting' | 'unconfigured'

/** One connection's health, shared by every surface that names it. */
export interface ConnectionSummary {
  state: ConnectionHealthState
  /** Runtimes configured for this connection. */
  total: number
  /** Listings with status 'online' and no error. */
  online: number
  /** Listings with an error. */
  failed: number
  /** Every window across all listings, including live windows kept on offline listings. */
  windows: number
  /** The online listings' windows through windowVisualState: 'unknown' if online without windows. */
  status: ProgramStatus | null
  /** The first listing error, for the native title only. */
  reason?: string
}

/**
 * A connection summarizes every runtime it has. The mask quiets windows only; whether a machine
 * answers never depends on it. Health precedes: no runtimes, all online, some online, a failure,
 * every runtime listed, or still being discovered.
 */
export function connectionSummary(
  connectionId: string,
  runtimes: readonly Runtime[],
  resources: readonly RuntimeResource[],
  masked: (runtimeId: string, windowId: string) => boolean,
): ConnectionSummary {
  const configured = runtimes.filter((runtime) => runtime.connectionId === connectionId)
  const listings = connectionResources(connectionId, runtimes, resources)
  const online = listings.filter((listing) => listing.status === 'online' && !listing.error)
  const failed = listings.filter((listing) => listing.error)
  const windows = listings.reduce(
    (count, listing) =>
      count + listing.spaces.reduce((all, space) => all + space.windows.length, 0),
    0,
  )
  const states = online.flatMap((listing) =>
    listing.spaces.flatMap((space) =>
      space.windows.map(
        (window) => windowVisualState(listing, window, true, masked(listing.id, window.id)).status,
      ),
    ),
  )
  const state: ConnectionHealthState = !configured.length
    ? 'unconfigured'
    : online.length === configured.length
      ? 'online'
      : online.length
        ? 'partial'
        : failed.length
          ? 'failed'
          : listings.length === configured.length
            ? 'offline'
            : 'connecting'
  const reason = listings.find((listing) => listing.error)?.error
  return {
    state,
    total: configured.length,
    online: online.length,
    failed: failed.length,
    windows,
    status: online.length ? aggregateStatus(states) : null,
    ...(reason === undefined ? {} : { reason }),
  }
}

/** One runtime's listing as its own row reads it: no answer, a failure, work, or nothing. */
export function runtimeStatus(resource?: RuntimeResource): {
  state: 'online' | 'failed' | 'offline' | 'connecting'
  status: ProgramStatus | null
  reason?: string
} {
  if (!resource) return { state: 'connecting', status: null }
  if (resource.error) return { state: 'failed', status: null, reason: resource.error }
  if (resource.status !== 'online') return { state: 'offline', status: null }
  return {
    state: 'online',
    status: aggregateStatus(
      resource.spaces.flatMap((space) =>
        space.windows.map((window) => windowVisualState(resource, window, true).status),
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
