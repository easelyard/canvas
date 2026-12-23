import { computed, onScopeDispose, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { dequal } from 'dequal/lite'
import type { NavigationOrder, NavigationOrderKind } from '../../../../shared/navigation-order.ts'

/** Apply known preferences, retaining new or unranked items in their supplied order. */
export function orderedItems<T extends { id: string }>(items: readonly T[], order: unknown): T[] {
  const rank = new Map<string, number>()
  if (Array.isArray(order))
    for (const id of order) if (typeof id === 'string' && !rank.has(id)) rank.set(id, rank.size)
  return [...items].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
}

/** Optimistic rows, one serialized writer per list; the shared snapshot owns saved order. */
export function useSidebarOrder(
  shared: MaybeRefOrGetter<NavigationOrder | undefined>,
  instance: MaybeRefOrGetter<unknown>,
  save: (kind: NavigationOrderKind, ids: string[]) => Promise<void>,
  error: (reason: unknown) => void,
) {
  const pending = shallowRef<Partial<NavigationOrder>>({})
  let generation = 0
  const idsFor = (kind: NavigationOrderKind) =>
    computed<string[]>((previous) => {
      const ids = pending.value[kind] ?? toValue(shared)?.[kind] ?? []
      return previous && dequal(ids, previous) ? previous : ids
    })
  const order = { connections: idsFor('connections'), canvases: idsFor('canvases') }
  const reset = () => {
    generation++
    pending.value = {}
  }
  watch(() => toValue(instance), reset, { flush: 'sync' })
  onScopeDispose(reset)
  const settle = (kind: NavigationOrderKind) => {
    pending.value = { ...pending.value, [kind]: undefined }
  }
  /** A list has a writer exactly while it has pending rows. */
  async function remember(kind: NavigationOrderKind, ids: string[]) {
    const writing = !!pending.value[kind]
    pending.value = { ...pending.value, [kind]: [...ids] }
    if (writing) return
    const revision = generation
    try {
      while (revision === generation && pending.value[kind]) {
        const batch = pending.value[kind]
        await save(kind, batch)
        if (revision === generation && pending.value[kind] === batch) settle(kind)
      }
    } catch (reason) {
      if (revision !== generation) return
      settle(kind)
      error(reason)
    }
  }
  return { order, remember }
}
