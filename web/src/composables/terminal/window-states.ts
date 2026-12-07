// The states every viewer of a window holds, as the server keeps them (TerminalManager.windowState):
// its capture, recording and automation. Each arrives on the window's channel and is kept by
// window; this is the one place they are taken in, and forgotten with their window or connection.
import { clearCaptures, receiveCapture, removeCaptures } from './capture'
import { clearLives, receiveLive, removeLives } from './live'
import { clearRecordings, receiveRecording, removeRecordings } from './recording'
import { clearAutomation, receiveAutomation, removeAutomation } from './window-automation'

const states = [
  { receive: receiveCapture, remove: removeCaptures, clear: clearCaptures },
  { receive: receiveRecording, remove: removeRecordings, clear: clearRecordings },
  { receive: receiveLive, remove: removeLives, clear: clearLives },
  { receive: receiveAutomation, remove: removeAutomation, clear: clearAutomation },
]

/** Whether the message was one of the window's states, which it then holds. */
export const receiveWindowState = (
  sourceId: string,
  windowId: string,
  message: Record<string, unknown>,
) => states.some((state) => state.receive(sourceId, windowId, message))
/** A window that is gone, or with no window every window of a connection, holds no state. */
export function removeWindowStates(sourceId: string, windowId?: string) {
  for (const state of states) state.remove(sourceId, windowId)
}
/** Another account or instance: no window state here is its. */
export function clearWindowStates() {
  for (const state of states) state.clear()
}
