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
  for (const listing of topology)
    for (const space of listing.spaces)
      for (const window of space.terminals) {
        if (terminals && !terminals.has(window.id)) continue
        for (const pane of window.panes) {
          if (!pane.agent?.trim() && pane.status === 'unknown') continue
          const key = `${window.id}/${pane.id}`
          const available = isReachable(listing)
          if (!agents.has(key))
            agents.set(key, {
              key,
              runtimeId: listing.id,
              terminalId: window.id,
              pane,
              window,
              context: [listing.name, space.name].filter(Boolean).join(' / '),
              status: available && !masked?.(window.id) ? pane.status : 'unknown',
              available,
            })
        }
      }
  const result = [...agents.values()]
  return order === 'status'
    ? result.sort((a, b) => statusPriority[b.status] - statusPriority[a.status])
    : result
}
