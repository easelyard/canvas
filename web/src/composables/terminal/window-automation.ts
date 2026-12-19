// A window's automation as this browser sees it: the session holding it, and whether people keep it
// to themselves. Every viewer of the window holds it, whatever its
// Features; like the window's recording, it arrives on the window's channel and is kept here by
// window, for every card of it.
import { shallowReactive } from 'vue'
import type { AutomationWindowState } from '../../../../shared/automation.ts'

type WindowAutomation = Omit<AutomationWindowState, 'type'>
const windows = shallowReactive(new Map<string, WindowAutomation>())

/** The window's automation, when a session holds it or people keep it. */
export const windowAutomation = (terminalId: string) => windows.get(terminalId)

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

export function receiveAutomation(terminalId: string, message: Record<string, unknown>): boolean {
  if (message.type !== 'automation') return false
  const { takeover, exclusive } = message
  if (!isTakeover(takeover) || typeof exclusive !== 'boolean') return true
  if (takeover || exclusive) windows.set(terminalId, { takeover, exclusive })
  else windows.delete(terminalId)
  return true
}
export function removeAutomation(terminalId: string) {
  windows.delete(terminalId)
}
/** Another account or instance: none of these windows are its. */
export function clearAutomation() {
  windows.clear()
}
