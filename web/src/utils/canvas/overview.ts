import { statusPriority, type ProgramStatus } from '../../../../shared/status.ts'
import type { RuntimeResource } from '../../api/types.ts'

export const overviewStatuses = ['attention', 'done', 'working', 'idle', 'unknown'] as const
/** The task-focused preset keeps windows that need attention or are active. */
export const overviewFocusStatuses = ['attention', 'done', 'working'] as const
export const overviewPerRowChoices = [0, 1, 2, 3, 4, 6, 8] as const
export type OverviewOrder = 'native' | 'status'
/** Every native window, or only those no custom canvas shows yet. */
export type OverviewScope = 'all' | 'unplaced'
export type OverviewInteraction = { runtimeId: string; windowId: string }
export interface OverviewFilter {
  statuses: readonly ProgramStatus[]
  /** `connection/window` keys to leave out, such as windows already placed on a canvas. */
  excluded?: ReadonlySet<string>
}

/** Project window aggregates without mutating native order or pane details. The window
 * being interacted with stays listed whatever the filter says. */
export function overviewResources(
  resources: readonly RuntimeResource[],
  filter: OverviewFilter,
  order: OverviewOrder,
  interacting?: OverviewInteraction,
): RuntimeResource[] {
  const selected = new Set(filter.statuses)
  return resources.flatMap((connection) => {
    const spaces = connection.spaces.flatMap((space) => {
      const windows = space.windows.filter(
        (window) =>
          (selected.has(window.status) && !filter.excluded?.has(`${connection.id}/${window.id}`)) ||
          (connection.id === interacting?.runtimeId && window.id === interacting.windowId),
      )
      if (order === 'status')
        windows.sort((a, b) => statusPriority[b.status] - statusPriority[a.status])
      return windows.length ? [{ ...space, windows }] : []
    })
    return spaces.length ? [{ ...connection, spaces }] : []
  })
}

export type OverviewCard = { width: number; height: number }
export type OverviewCardPlacement = OverviewCard & { x: number; y: number }

/** Lay out one space's cards from `origin`, starting a continuation line every
 * `perRow` cards (0 keeps one line). A create card takes the next slot, sized
 * like the last window but as tall as its line's tallest card. */
export function overviewSpaceLayout(
  windows: readonly OverviewCard[],
  perRow: number,
  create: boolean,
  fallback: OverviewCard,
  origin = { x: 0, y: 0 },
) {
  const gap = 16
  const lines: OverviewCard[][] = [[]]
  const openLine = () => {
    if (perRow > 0 && lines.at(-1)!.length === perRow) lines.push([])
    return lines.at(-1)!
  }
  for (const window of windows) openLine().push(window)
  if (create) {
    const last = windows.at(-1) ?? fallback,
      row = openLine()
    row.push({
      width: last.width,
      height: Math.max(last.height, ...row.map((card) => card.height)),
    })
  }
  const cards: OverviewCardPlacement[] = []
  let y = origin.y,
    width = 0
  for (const line of lines) {
    let x = origin.x
    for (const card of line) {
      cards.push({ ...card, x, y })
      x += card.width + gap
    }
    width = Math.max(width, x - gap - origin.x)
    y += Math.max(0, ...line.map((card) => card.height)) + gap
  }
  return { cards, width, height: y - gap - origin.y }
}
