import { DEVICE_QUIET_MS } from '../../../../shared/device-activity.ts'
import type { DeviceActivity } from '../../../../shared/presence.ts'

interface ActivityWindow {
  id: number
  from: number
  to: number
  canvases: Map<
    string,
    {
      name: string
      targets: Map<string | undefined, { view: DeviceActivity; count: number }>
    }
  >
}

/** Newest first. Adjacent rows can span a page boundary, so group only after appending pages. */
export function activityWindows(rows: DeviceActivity[]) {
  const windows: ActivityWindow[] = []
  for (const view of rows) {
    let dot = windows.at(-1)
    if (!dot || dot.from - view.activeAt > DEVICE_QUIET_MS) {
      dot = { id: view.id, from: view.startedAt, to: view.activeAt, canvases: new Map() }
      windows.push(dot)
    }
    dot.from = view.startedAt
    let canvas = dot.canvases.get(view.canvas)
    if (!canvas) {
      canvas = { name: view.canvasName, targets: new Map() }
      dot.canvases.set(view.canvas, canvas)
    }
    // A repeated target opens its latest view. Panning on the canvas has its own entry.
    const previous = canvas.targets.get(view.resourceId)
    if (previous) previous.count++
    else canvas.targets.set(view.resourceId, { view, count: 1 })
  }
  return windows
}
