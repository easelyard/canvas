// What a card's "Canvases" control asks: which canvases hold it, and joining or leaving one.
// Every card type goes through here, so add, remove and the current canvas's undo agree.
import { ref } from 'vue'
import { segment, uuid, write } from '../../api/api.ts'
import { notify } from '../notify.ts'
import type { Canvas } from '../../api/types.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'
import {
  nodeForCard,
  nodeForWindow,
  placeBelow,
  placeTerminalNodes,
  type WindowRef,
} from '../../utils/workspace/canvas-membership.ts'

export type MembershipTarget =
  | ({ kind: 'terminal' } & WindowRef)
  | { kind: 'note'; nodeId: string; assetId?: never }
  | { kind: 'card'; canvasId: string; nodeId: string; assetId?: string }

export function useMembership(scene: CanvasScene) {
  const { workspace } = scene
  const busy = ref(false)

  function member(target: MembershipTarget, canvas: Canvas): boolean {
    return target.kind === 'terminal'
      ? !!nodeForWindow(canvas, target.runtimeId, target.windowId)
      : !!nodeForCard(canvas, target.nodeId, target.assetId)
  }

  async function join(target: MembershipTarget, canvas: Canvas) {
    if (target.kind === 'terminal') {
      const [node] = placeTerminalNodes(
        canvas,
        [target],
        (item) => workspace.windowSize(item),
        uuid,
      )
      await write(`/api/canvases/${segment(canvas.id)}/nodes`, 'POST', { nodes: [node] })
    } else if (target.kind === 'note') {
      if (!(await scene.edits.flushNotes())) return
      const note = workspace.noteById(target.nodeId)
      if (!note) return
      const [at] = placeBelow(canvas, [note])
      const { id, type, width, height } = note
      await write(`/api/canvases/${segment(canvas.id)}/nodes`, 'POST', {
        nodes: [{ id, type, width, height, ...at }],
      })
    } else {
      // A shared card shows what it holds now: an edit still on its way is stored first, so the
      // reference never starts from older content.
      if (!(await scene.edits.flushAll())) return
      // A reference keeps the card's own size, and lands where any card joining a canvas does.
      const card = workspace.canvases
        .find((item) => item.id === target.canvasId)
        ?.nodes.find((node) => node.id === target.nodeId)
      const [at] = placeBelow(canvas, [card ?? { width: 0, height: 0 }])
      await write(`/api/canvases/${segment(canvas.id)}/references`, 'POST', {
        sourceCanvasId: target.canvasId,
        nodeId: target.nodeId,
        ...at!,
      })
    }
    await workspace.sync()
  }

  async function leave(target: MembershipTarget, canvas: Canvas) {
    const node =
      target.kind === 'terminal'
        ? nodeForWindow(canvas, target.runtimeId, target.windowId)
        : nodeForCard(canvas, target.nodeId, target.assetId)
    if (!node) return
    // Leaving the canvas being shown is that canvas's own remove: it keeps the undo offer.
    if (scene.route.canvasId.value === canvas.id) {
      await scene.cards.remove(node.id)
      return
    }
    await write(`/api/canvases/${segment(canvas.id)}/nodes/${segment(node.id)}`, 'DELETE')
    await workspace.sync()
  }

  async function set(target: MembershipTarget, canvas: Canvas, joined: boolean) {
    if (busy.value) return
    busy.value = true
    try {
      if (joined) await join(target, canvas)
      else await leave(target, canvas)
    } catch (reason) {
      notify.error(reason)
    } finally {
      busy.value = false
    }
  }

  return { busy, member, set }
}
