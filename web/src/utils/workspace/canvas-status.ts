import { t } from '../../plugins/i18n.ts'
import { aggregateStatus, type ProgramStatus } from '../../../../shared/status.ts'
import {
  isTerminalNode,
  type Canvas,
  type CanvasNode,
  type RuntimeSnapshot,
  type TerminalSnapshot,
} from '../../api/types.ts'
import { isReachable, runtimeStatus } from './runtime-status.ts'

export interface WindowVisualState {
  status: ProgramStatus
  fresh: boolean
}
export interface CanvasIndicator {
  count: number
  status: ProgramStatus | null
}
export interface RuntimeUnavailable {
  state: 'connecting' | 'starting' | 'offline' | 'disconnected'
  text: string
}
export const needsAttention = (status: ProgramStatus) => status === 'attention' || status === 'done'

/** What a quieted terminal or canvas reports: nothing, wherever its status is summarized. */
export interface StatusMask {
  window?: (terminalId: string) => boolean
  canvas?: (canvasId: string) => boolean
}

/** Freshness gates attention animation; a background tab keeps its known status. */
export function windowVisualState(
  runtime: RuntimeSnapshot | undefined,
  window: TerminalSnapshot | undefined,
  fresh: boolean,
  masked = false,
): WindowVisualState {
  const available = !!window && isReachable(runtime)
  const current = fresh && available && !masked
  const status = available && !masked ? window.status : 'unknown'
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
  topology: readonly RuntimeSnapshot[],
  shown: (node: CanvasNode) => boolean = () => true,
  mask: StatusMask = {},
): Record<string, CanvasIndicator> {
  const terminals = new Map<string, ProgramStatus>()
  for (const runtime of topology)
    for (const space of runtime.spaces)
      for (const window of space.terminals) {
        terminals.set(
          window.id,
          windowVisualState(runtime, window, true, mask.window?.(window.id)).status,
        )
      }
  /** A quieted canvas keeps its count but reports nothing of its own. */
  const quiet = (id: string, count: number) =>
    mask.canvas?.(id) ? indicator(count ? ['unknown'] : [], count) : undefined
  const result: Record<string, CanvasIndicator> = {
    overview: quiet('overview', terminals.size) ?? indicator([...terminals.values()]),
  }
  for (const canvas of canvases) {
    const states = canvas.nodes
      .filter(isTerminalNode)
      .map((node) => terminals.get(node.id) || 'unknown')
    const count = canvas.nodes.filter(shown).length
    result[canvas.id] = quiet(canvas.id, count) ?? indicator(states, count)
  }
  return result
}

/** An online runtime summarizes its terminals; otherwise its explicit non-online state remains. */
export function runtimeIndicator(
  runtime: RuntimeSnapshot | undefined,
  connecting: string,
  mask?: (terminalId: string) => boolean,
): { indicator: CanvasIndicator } | { unavailable: RuntimeUnavailable } {
  const state = runtimeStatus(runtime)
  if (state === 'connecting') return { unavailable: { state, text: connecting } }
  if (state === 'starting') return { unavailable: { state, text: t('app.startingRuntime') } }
  if (state === 'disconnected')
    return { unavailable: { state, text: t('app.connectionDisconnected') } }
  if (state === 'offline')
    return { unavailable: { state, text: runtime?.error || t('app.runtimeOffline') } }
  return {
    indicator: indicator(
      runtime!.spaces.flatMap((space) =>
        space.terminals.map(
          (window) => windowVisualState(runtime, window, true, mask?.(window.id)).status,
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
