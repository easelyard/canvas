// The states every viewer of a window holds, as the server keeps them (TerminalManager.windowState):
// its capture, recording and automation. Each arrives on the window's channel and is kept by
// window; this is the one place they are taken in, and forgotten with their window or connection.
import { clearCaptures, receiveCapture, removeCaptures } from './capture.ts'
import { clearLives, receiveLive, removeLives } from './live.ts'
import { clearRecordings, receiveRecording, removeRecordings } from './recording.ts'
import { clearAutomation, receiveAutomation, removeAutomation } from './window-automation.ts'

const states = [
  { receive: receiveCapture, remove: removeCaptures, clear: clearCaptures },
  { receive: receiveRecording, remove: removeRecordings, clear: clearRecordings },
  { receive: receiveLive, remove: removeLives, clear: clearLives },
  { receive: receiveAutomation, remove: removeAutomation, clear: clearAutomation },
]

/** Whether the message was one of the window's states, which it then holds. */
export const receiveWindowState = (
  runtimeId: string,
  windowId: string,
  message: Record<string, unknown>,
) => states.some((state) => state.receive(runtimeId, windowId, message))
/** A window that is gone, or every window of a runtime, holds no state. */
export function removeWindowStates(runtimeId: string, windowId?: string) {
  for (const state of states) state.remove(runtimeId, windowId)
}
/** Another account or instance: no window state here is its. */
export function clearWindowStates() {
  for (const state of states) state.clear()
}
