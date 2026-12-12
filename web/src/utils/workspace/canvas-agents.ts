import { statusPriority, type ProgramStatus } from '../../../../shared/status'
import type { OverviewOrder } from '../canvas/overview'
import type { Canvas, PaneResource, RuntimeResource, WindowResource } from '../../api/types'

export interface CanvasAgent {
  key: string
  runtimeId: string
  windowId: string
  pane: PaneResource
  window: WindowResource
  context: string
  status: ProgramStatus
  available: boolean
}

/** Use the same displayed resources as the canvas dot; filtering never hides agents here. */
export function canvasAgents(
  canvas: Canvas | undefined,
  resources: readonly RuntimeResource[],
  order: OverviewOrder = 'native',
  masked?: (connectionId: string, windowId: string) => boolean,
): CanvasAgent[] {
  const windows =
    canvas &&
    new Set(
      canvas.nodes.flatMap((node) =>
        node.type === 'terminal' ? [`${node.runtimeId}/${node.windowId}`] : [],
      ),
    )
  const agents = new Map<string, CanvasAgent>()
  for (const connection of resources)
    for (const space of connection.spaces)
      for (const window of space.windows) {
        if (windows && !windows.has(`${connection.id}/${window.id}`)) continue
        for (const pane of window.panes) {
          if (!pane.agent?.trim() && pane.status === 'unknown') continue
          const key = `${connection.id}/${window.id}/${pane.id}`
          const available = connection.status === 'online' && !connection.error
          if (!agents.has(key))
            agents.set(key, {
              key,
              runtimeId: connection.id,
              windowId: window.id,
              pane,
              window,
              context: [connection.name, space.name].filter(Boolean).join(' / '),
              status: available && !masked?.(connection.id, window.id) ? pane.status : 'unknown',
              available,
            })
        }
      }
  const result = [...agents.values()]
  return order === 'status'
    ? result.sort((a, b) => statusPriority[b.status] - statusPriority[a.status])
    : result
}
