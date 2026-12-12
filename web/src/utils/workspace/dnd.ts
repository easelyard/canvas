// Do not disturb: a terminal or a canvas can be quieted without stopping anything. Presentation
// masks the status; agent-status notifications are held back only while no canvas showing the
// terminal is awake. Other notifications are not this setting's.

export interface DndState {
  windows: Record<string, true>
  canvases: Record<string, true>
}
export type DndStore = Record<string, DndState>

export const windowDndKey = (runtimeId: string, windowId: string) => `${runtimeId}/${windowId}`

/**
 * Whether an agent's change may interrupt: not when the terminal itself is quieted, and only when
 * at least one canvas showing it is awake. A terminal on no canvas is not held back by a canvas.
 */
export function agentNotificationAllowed(options: {
  windowMuted: boolean
  canvases: readonly string[]
  canvasMuted: (canvasId: string) => boolean
}): boolean {
  if (options.windowMuted) return false
  if (!options.canvases.length) return true
  return options.canvases.some((canvasId) => !options.canvasMuted(canvasId))
}
