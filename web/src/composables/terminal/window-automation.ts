// A window's automation as this browser sees it: the session holding it, and whether people keep it
// to themselves. Every viewer of the window holds it, whatever its
// Features; like the window's recording, it arrives on the window's channel and is kept here by
// window, for every card of it.
import { shallowReactive } from 'vue'
import type { AutomationWindowState } from '../../../../shared/automation.ts'

type WindowAutomation = Omit<AutomationWindowState, 'type'>
const windows = shallowReactive(new Map<string, WindowAutomation>())
const key = (runtimeId: string, windowId: string) => `${runtimeId}/${windowId}`

/** The window's automation, when a session holds it or people keep it. */
export const windowAutomation = (runtimeId: string, windowId: string) =>
  windows.get(key(runtimeId, windowId))

const isTakeover = (value: unknown): value is WindowAutomation['takeover'] => {
  const takeover = value as WindowAutomation['takeover']
  return (
    takeover === null ||
    (!!takeover &&
      typeof takeover === 'object' &&
      typeof takeover.sessionId === 'string' &&
      typeof takeover.name === 'string')
  )
}

export function receiveAutomation(
  runtimeId: string,
  windowId: string,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'automation') return false
  const { takeover, exclusive } = message
  if (!isTakeover(takeover) || typeof exclusive !== 'boolean') return true
  if (takeover || exclusive) windows.set(key(runtimeId, windowId), { takeover, exclusive })
  else windows.delete(key(runtimeId, windowId))
  return true
}
/** A window that is gone, or every window of a connection, is held by no one any more. */
export function removeAutomation(runtimeId: string, windowId?: string) {
  if (windowId !== undefined) return void windows.delete(key(runtimeId, windowId))
  for (const entry of [...windows.keys()])
    if (entry.startsWith(runtimeId + '/')) windows.delete(entry)
}
/** Another account or instance: none of these windows are its. */
export function clearAutomation() {
  windows.clear()
}
