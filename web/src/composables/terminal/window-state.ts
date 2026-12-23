import { shallowReactive } from 'vue'

/**
 * One state the server keeps for a window and sends every viewer of it on the window's channel,
 * in a message of this `type`. `parse` reads it: null when the window has none now, undefined
 * when the message is malformed and says nothing.
 */
export function createWindowState<T extends object>(
  type: string,
  parse: (message: Record<string, unknown>) => T | null | undefined,
) {
  const states = shallowReactive(new Map<string, T>())
  return {
    get: (terminalId: string) => states.get(terminalId),
    /** Whether the message was this state's. */
    receive(terminalId: string, message: Record<string, unknown>) {
      if (message.type !== type) return false
      const state = parse(message)
      if (state) states.set(terminalId, state)
      else if (state === null) states.delete(terminalId)
      return true
    },
    remove(terminalId: string) {
      states.delete(terminalId)
    },
    clear() {
      states.clear()
    },
  }
}
