import { computed, shallowRef } from 'vue'
import type { TerminalConnection } from '../utils/terminal/terminal-channels.ts'

const remembered = 256

/** What terminals ask this browser to show, one dialog at a time. */
export function createRequestQueue<T extends { id: string }>() {
  const requests = shallowRef<T[]>([])
  let received = new WeakMap<TerminalConnection, Set<string>>()
  return {
    current: computed(() => requests.value[0]),
    count: computed(() => requests.value.length),
    has: (id: string) => requests.value.some((request) => request.id === id),
    add(request: T) {
      requests.value = [...requests.value, request]
    },
    /** Show something else in place of the current one. */
    replace(request: T) {
      requests.value = [request, ...requests.value.slice(1)]
    },
    dismiss() {
      requests.value = requests.value.slice(1)
    },
    clear() {
      requests.value = []
      received = new WeakMap()
    },
    /** Whether a connection delivers this id for the first time; it repeats one not acknowledged. */
    first(connection: TerminalConnection, id: string) {
      const ids = received.get(connection) ?? new Set()
      if (ids.has(id)) return false
      ids.add(id)
      if (ids.size > remembered) ids.delete(ids.values().next().value!)
      received.set(connection, ids)
      return true
    },
  }
}
