// Do not disturb: a terminal, a canvas or an agent-held terminal can be quieted without stopping
// anything. Presentation masks the status; agent-status notifications and the bell are held back
// while the terminal is quieted. Other notifications are not this setting's.

export interface DoNotDisturbState {
  windows: Record<string, true>
  canvases: Record<string, true>
}
export type DoNotDisturbStore = Record<string, DoNotDisturbState>

/**
 * Whether a terminal is quieted: by its own setting, by every canvas showing it being quieted, or
 * by an agent holding it, which takes responsibility for its progress. A terminal on no canvas is
 * not quieted by a canvas.
 */
export function terminalMuted(options: {
  windowMuted: boolean
  canvases: readonly string[]
  canvasMuted: (canvasId: string) => boolean
  held?: boolean
}): boolean {
  if (options.windowMuted || options.held) return true
  return options.canvases.length > 0 && options.canvases.every(options.canvasMuted)
}
