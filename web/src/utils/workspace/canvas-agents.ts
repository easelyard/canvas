import { statusPriority, type ProgramStatus } from '../../../../shared/status.ts'
import type { OverviewOrder } from '../canvas/overview.ts'
import type { Canvas, PaneResource, RuntimeResource, WindowResource } from '../../api/types.ts'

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
  masked?: (runtimeId: string, windowId: string) => boolean,
): CanvasAgent[] {
  const windows =
    canvas &&
    new Set(
      canvas.nodes.flatMap((node) =>
        node.type === 'terminal' ? [`${node.runtimeId}/${node.windowId}`] : [],
      ),
    )
  const agents = new Map<string, CanvasAgent>()
  for (const resource of resources)
    for (const space of resource.spaces)
      for (const window of space.windows) {
        if (windows && !windows.has(`${resource.id}/${window.id}`)) continue
        for (const pane of window.panes) {
          if (!pane.agent?.trim() && pane.status === 'unknown') continue
          const key = `${resource.id}/${window.id}/${pane.id}`
          const available = resource.status === 'online' && !resource.error
          if (!agents.has(key))
            agents.set(key, {
              key,
              runtimeId: resource.id,
              windowId: window.id,
              pane,
              window,
              context: [resource.name, space.name].filter(Boolean).join(' / '),
              status: available && !masked?.(resource.id, window.id) ? pane.status : 'unknown',
              available,
            })
        }
      }
  const result = [...agents.values()]
  return order === 'status'
    ? result.sort((a, b) => statusPriority[b.status] - statusPriority[a.status])
    : result
}
