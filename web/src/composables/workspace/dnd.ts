// Do not disturb, per browser and per instance: the pure rule lives with the other summaries;
// this composable keeps the setting and exposes it for the active or a named instance.
import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { activeInstanceId } from '../instances/instances.ts'
import { windowDndKey, type DndState, type DndStore } from '../../utils/workspace/dnd.ts'

export * from '../../utils/workspace/dnd.ts'

const empty = (): DndState => ({ windows: {}, canvases: {} })
const stored = useLocalStorage<DndStore>('canvas:dnd', {}, { deep: true })
const EMPTY: DndState = empty()

function stateFor(instance: string, create: boolean): DndState {
  const found = stored.value[instance]
  if (found) return found
  if (!create) return EMPTY
  return (stored.value[instance] = empty())
}

/** The setting for one instance; the notifications name theirs, the interface uses the active one. */
export function useDnd(instanceId?: string) {
  const instance = computed(() => instanceId ?? activeInstanceId.value)
  const state = computed(() => stateFor(instance.value, false))
  const windowMuted = (runtimeId: string, windowId: string) =>
    !!state.value.windows[windowDndKey(runtimeId, windowId)]
  const canvasMuted = (canvasId: string) => !!state.value.canvases[canvasId]
  function setWindow(runtimeId: string, windowId: string, muted: boolean) {
    const current = stateFor(instance.value, true)
    const key = windowDndKey(runtimeId, windowId)
    if (muted) current.windows[key] = true
    else delete current.windows[key]
  }
  function setCanvas(canvasId: string, muted: boolean) {
    const current = stateFor(instance.value, true)
    if (muted) current.canvases[canvasId] = true
    else delete current.canvases[canvasId]
  }
  const toggleWindow = (runtimeId: string, windowId: string) =>
    setWindow(runtimeId, windowId, !windowMuted(runtimeId, windowId))
  const toggleCanvas = (canvasId: string) => setCanvas(canvasId, !canvasMuted(canvasId))
  return {
    windowMuted,
    canvasMuted,
    setWindow,
    setCanvas,
    toggleWindow,
    toggleCanvas,
  }
}
