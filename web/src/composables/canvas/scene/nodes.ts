import { computed, shallowRef } from 'vue'
import { dequal } from 'dequal/lite'
import type { Node } from '@xyflow/vue'
import type { AssetData, NoteData, TerminalData } from '../../../api/types.ts'

/** Vue Flow's data is an open record, which an interface is not. */
type Data<T> = { [Key in keyof T]: T[Key] }
/** A node says its own size: nothing has to be measured before the camera can frame it. */
type Sized<T extends Node> = T & { width: number; height: number }
export type CardNode = Sized<
  | Node<Data<TerminalData>, 'terminal'>
  | Node<Data<NoteData>, 'note'>
  | Node<Data<AssetData>, 'asset'>
>
/** The frame of a Runtime in Overview, or the heading of one of its spaces. */
export type GroupData = {
  kind: 'runtime' | 'space'
  name: string
  subtitle?: string
  count: number
}
export type CreateData = {
  runtimeId: string
  nativeSpaceId?: string
  context: string
  available: boolean
}
export type GraphNode =
  CardNode | Sized<Node<GroupData, 'overview-group'> | Node<CreateData, 'create'>>
type Changes = { [Key in keyof GraphNode]?: GraphNode[Key] }
export const isCard = (node: GraphNode): node is CardNode =>
  node.type === 'terminal' || node.type === 'note' || node.type === 'asset'
export const nodeBounds = ({ id, position, width, height }: GraphNode) => ({
  id,
  ...position,
  width,
  height,
})

/**
 * The nodes of the canvas shown; Vue Flow only draws them. They are replaced, never changed in place:
 * a node or a data object that stays the same is not drawn again.
 */
export function useCanvasNodes() {
  const all = shallowRef<GraphNode[]>([])
  const byId = computed(() => new Map(all.value.map((node) => [node.id, node])))
  function show(next: GraphNode[]) {
    const { value } = all
    if (next.length !== value.length || next.some((node, i) => node !== value[i])) all.value = next
  }
  /** A node with these changes; the same one when they change nothing. */
  function updated(current: GraphNode, changes: Changes) {
    const { data = current.data } = changes
    const next = { ...current, ...changes, data: dequal(current.data, data) ? current.data : data }
    return dequal(current, next) ? current : (next as GraphNode)
  }
  return {
    all,
    find: (id = '') => byId.value.get(id),
    show,
    updated,
    update(id: string, changes: Changes) {
      show(all.value.map((node) => (node.id === id ? updated(node, changes) : node)))
    },
  }
}
export type CanvasNodes = ReturnType<typeof useCanvasNodes>
