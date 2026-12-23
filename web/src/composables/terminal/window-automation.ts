// A window's automation as this browser sees it: the session holding it, and whether people keep it
// to themselves. Every viewer of the window holds it, whatever its
// Features; like the window's recording, it arrives on the window's channel and is kept here by
// window, for every card of it.
import type { AutomationWindowState } from '../../../../shared/automation.ts'
import { createWindowState } from './window-state.ts'

type WindowAutomation = Omit<AutomationWindowState, 'type'>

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

export const automations = createWindowState<WindowAutomation>(
  'automation',
  ({ takeover, exclusive }) => {
    if (!isTakeover(takeover) || typeof exclusive !== 'boolean') return undefined
    return takeover || exclusive ? { takeover, exclusive } : null
  },
)

/** The window's automation, when a session holds it or people keep it. */
export const windowAutomation = automations.get
