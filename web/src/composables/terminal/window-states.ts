// The states every viewer of a window holds, as the server keeps them (TerminalManager.windowState):
// its capture, recording and automation. Each arrives on the window's channel and is kept by
// window; this is the one place they are taken in, and forgotten with their window or connection.
import { clearCaptures, receiveCapture, removeCaptures } from './capture.ts'
import { lives } from './live.ts'
import { recordings } from './recording.ts'
import { automations } from './window-automation.ts'

const states = [
  { receive: receiveCapture, remove: removeCaptures, clear: clearCaptures },
  recordings,
  lives,
  automations,
]

/** Whether the message was one of the window's states, which it then holds. */
export const receiveWindowState = (terminalId: string, message: Record<string, unknown>) =>
  states.some((state) => state.receive(terminalId, message))
/** Forget all transient state when the terminal closes. */
export function removeWindowStates(terminalId: string) {
  for (const state of states) state.remove(terminalId)
}
/** Another account or instance: no window state here is its. */
export function clearWindowStates() {
  for (const state of states) state.clear()
}
