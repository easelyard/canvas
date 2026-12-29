// Do not disturb, per browser and per instance: the pure rule lives with the other summaries;
// this composable keeps the setting.
import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { activeInstanceId } from '../instances/instances.ts'
import type { DoNotDisturbState, DoNotDisturbStore } from '../../utils/workspace/do-not-disturb.ts'

const empty = (): DoNotDisturbState => ({ windows: {}, canvases: {} })
const stored = useLocalStorage<DoNotDisturbStore>('canvas:do-not-disturb', {}, { deep: true })
const EMPTY: DoNotDisturbState = empty()

function stateFor(instance: string, create: boolean): DoNotDisturbState {
  const found = stored.value[instance]
  if (found) return found
  if (!create) return EMPTY
  return (stored.value[instance] = empty())
}

/** The setting for the active instance. */
export function useDoNotDisturb() {
  const state = computed(() => stateFor(activeInstanceId.value, false))
  const windowMuted = (terminalId: string) => !!state.value.windows[terminalId]
  const canvasMuted = (canvasId: string) => !!state.value.canvases[canvasId]
  function setWindow(terminalId: string, muted: boolean) {
    const current = stateFor(activeInstanceId.value, true)
    if (muted) current.windows[terminalId] = true
    else delete current.windows[terminalId]
  }
  function setCanvas(canvasId: string, muted: boolean) {
    const current = stateFor(activeInstanceId.value, true)
    if (muted) current.canvases[canvasId] = true
    else delete current.canvases[canvasId]
  }
  return {
    windowMuted,
    canvasMuted,
    setWindow,
    setCanvas,
  }
}
