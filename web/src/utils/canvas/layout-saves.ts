import type { CanvasNode } from '../../api/types.ts'
import { createKeepaliveCopies } from '../keepalive.ts'

export type LayoutPatch = Partial<Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>>

/** One writer per canvas; pending includes the batch until its acknowledgement. */
export function createLayoutSaves() {
  const pending = new Map<string, Map<string, LayoutPatch>>()
  const running = new Map<string, Promise<void>>()
  const copies = createKeepaliveCopies()
  const carried = (nodes: ReadonlyMap<string, LayoutPatch>) => JSON.stringify([...nodes])
  let generation = 0

  function set(canvasId: string, id: string, patch: LayoutPatch) {
    const nodes = pending.get(canvasId) || new Map<string, LayoutPatch>()
    nodes.set(id, { ...nodes.get(id), ...patch })
    pending.set(canvasId, nodes)
  }

  function flush(
    canvasId: string,
    write: (batch: ReadonlyMap<string, LayoutPatch>) => Promise<void>,
    acknowledged?: () => void,
    keepalive = false,
  ): Promise<void> {
    const existing = running.get(canvasId)
    if (existing) {
      // A closing page may cancel the write in flight, so a keepalive copy of every pending patch goes out,
      // unless a keepalive request already carries exactly these.
      // The running save still writes and acknowledges them afterwards.
      const nodes = pending.get(canvasId)
      if (keepalive && nodes?.size) {
        const value = carried(nodes)
        if (copies.claim(canvasId, value))
          void write(new Map(nodes)).catch(() => copies.release(canvasId, value))
      }
      return existing
    }
    const revision = generation
    async function drain() {
      while (generation === revision) {
        const nodes = pending.get(canvasId)
        if (!nodes?.size) {
          pending.delete(canvasId)
          return
        }
        const batch = new Map(nodes)
        // A copy sent before this batch may hold patches that the batch now replaces.
        copies.forget(canvasId)
        if (keepalive) copies.claim(canvasId, carried(batch))
        await write(batch)
        if (generation !== revision || running.get(canvasId) !== task) return
        if (pending.get(canvasId) === nodes) {
          for (const [id, patch] of batch) if (nodes.get(id) === patch) nodes.delete(id)
          if (!nodes.size) pending.delete(canvasId)
        }
        acknowledged?.()
      }
    }
    const task = drain().finally(() => {
      if (running.get(canvasId) !== task) return
      running.delete(canvasId)
      copies.forget(canvasId)
    })
    running.set(canvasId, task)
    return task
  }

  function discard(canvasId: string) {
    pending.delete(canvasId)
    running.delete(canvasId)
    copies.forget(canvasId)
  }

  return {
    pending,
    set,
    flush,
    discard,
    get saving() {
      return running.size > 0
    },
    reset() {
      generation++
      pending.clear()
      running.clear()
      copies.forget()
    },
  }
}
