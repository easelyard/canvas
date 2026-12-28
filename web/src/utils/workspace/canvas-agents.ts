import { statusPriority, type ProgramStatus } from '../../../../shared/status.ts'
import type { OverviewOrder } from '../canvas/overview.ts'
import type { Canvas, PaneSnapshot, RuntimeSnapshot, TerminalSnapshot } from '../../api/types.ts'
import { isReachable } from './runtime-status.ts'

export interface CanvasAgent {
  key: string
  runtimeId: string
  terminalId: string
  pane: PaneSnapshot
  window: TerminalSnapshot
  context: string
  status: ProgramStatus
  available: boolean
}

/** For navigation, prefer a ready agent over a busy one. Ties keep the layout order. */
const navigationPriority = {
  ...statusPriority,
  idle: statusPriority.working,
  working: statusPriority.idle,
}
export function preferredPane(panes: readonly PaneSnapshot[]) {
  let best: PaneSnapshot | undefined
  for (const pane of panes)
    if (!best || navigationPriority[pane.status] > navigationPriority[best.status]) best = pane
  return best
}

function agentEntry(
  listing: RuntimeSnapshot,
  space: { name?: string },
  window: TerminalSnapshot,
  pane: PaneSnapshot,
  masked?: (terminalId: string) => boolean,
): CanvasAgent | undefined {
  if (!pane.agent?.trim() && pane.status === 'unknown') return
  const available = isReachable(listing)
  return {
    key: `${window.id}/${pane.id}`,
    runtimeId: listing.id,
    terminalId: window.id,
    pane,
    window,
    context: [listing.name, space.name].filter(Boolean).join(' / '),
    status: available && !masked?.(window.id) ? pane.status : 'unknown',
    available,
  }
}

/** Use the same displayed topology as the canvas dot; filtering never hides agents here. */
export function canvasAgents(
  canvas: Canvas | undefined,
  topology: readonly RuntimeSnapshot[],
  order: OverviewOrder = 'native',
  masked?: (terminalId: string) => boolean,
): CanvasAgent[] {
  const terminals =
    canvas && new Set(canvas.nodes.flatMap((node) => (node.type === 'terminal' ? [node.id] : [])))
  const agents = new Map<string, CanvasAgent>()
  const windows = topology.flatMap((listing) =>
    listing.spaces.flatMap((space) =>
      space.terminals.map((window) => ({ listing, space, window })),
    ),
  )
  for (const { listing, space, window } of windows) {
    if (terminals && !terminals.has(window.id)) continue
    for (const pane of window.panes) {
      const entry = agentEntry(listing, space, window, pane, masked)
      if (entry && !agents.has(entry.key)) agents.set(entry.key, entry)
    }
  }
  const result = [...agents.values()]
  return order === 'status'
    ? result.sort((a, b) => statusPriority[b.status] - statusPriority[a.status])
    : result
}
