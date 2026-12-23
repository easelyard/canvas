import { computed, watch } from 'vue'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import type { MountedTerminal } from './mounted-terminal.ts'
import { focusPane } from './terminals.ts'

/**
 * A focus request may name a pane: the window is asked to focus it once, and the terminal takes
 * the keyboard when the window says that pane has it, so no key reaches the one before.
 */
export function useRequestedPane(
  terminalId: string,
  { status, terminal, elsewhere }: MountedTerminal,
) {
  const { request } = useCanvasScene().focus
  const wanted = computed(() =>
    request.value?.card.id === terminalId ? request.value.paneId : undefined,
  )
  const shown = computed(() => !wanted.value || wanted.value === status.value.focusedPaneId)
  watch(
    () =>
      terminal.value && !elsewhere.value && status.value.focusedPaneId ? wanted.value : undefined,
    async (paneId) => {
      if (!paneId || shown.value) return
      try {
        await focusPane(terminalId, paneId)
      } catch {
        if (wanted.value === paneId) request.value = undefined
      }
    },
  )
  return shown
}
