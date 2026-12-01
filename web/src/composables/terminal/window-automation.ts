// A window's automation as this browser sees it: the session holding it, whether people keep it to
// themselves, and the sessions started in it. Every viewer of the window holds it, whatever its
// Features; like the window's recording, it arrives on the window's channel and is kept here by
// window, for every card of it.
import { shallowReactive } from 'vue'
import type { AutomationWindowState } from '../../../../shared/automation'

type WindowAutomation = Omit<AutomationWindowState, 'type'>
const windows = shallowReactive(new Map<string, WindowAutomation>())
const key = (sourceId: string, windowId: string) => `${sourceId}/${windowId}`

/** The window's automation, when a session holds it, people keep it or a session started in it. */
export const windowAutomation = (sourceId: string, windowId: string) =>
  windows.get(key(sourceId, windowId))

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

const isSessions = (value: unknown): value is WindowAutomation['sessions'] =>
  Array.isArray(value) &&
  value.every(
    (session: WindowAutomation['sessions'][number]) =>
      !!session && typeof session.id === 'string' && typeof session.name === 'string',
  )

export function receiveAutomation(
  sourceId: string,
  windowId: string,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'automation') return false
  const { takeover, exclusive, sessions } = message
  if (!isTakeover(takeover) || typeof exclusive !== 'boolean' || !isSessions(sessions)) return true
  if (takeover || exclusive || sessions.length)
    windows.set(key(sourceId, windowId), { takeover, exclusive, sessions })
  else windows.delete(key(sourceId, windowId))
  return true
}
/** A window that is gone, or every window of a connection, is held by no one any more. */
export function removeAutomation(sourceId: string, windowId?: string) {
  if (windowId !== undefined) return void windows.delete(key(sourceId, windowId))
  for (const entry of [...windows.keys()])
    if (entry.startsWith(sourceId + '/')) windows.delete(entry)
}
/** Another account or instance: none of these windows are its. */
export function clearAutomation() {
  windows.clear()
}
