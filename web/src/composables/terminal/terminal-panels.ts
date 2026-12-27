import { computed, shallowRef, watch } from 'vue'
import type { TerminalData } from '../../api/types.ts'
import { composerHasContent } from '../../utils/terminal/composer-content.ts'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import { useAssets } from '../files/assets.ts'
import { useComposer } from './composers.ts'
import type { MountedTerminal } from './mounted-terminal.ts'

export type TerminalPanel = 'composer' | 'assets'

/**
 * What drops down over a card's terminal, one at a time: the composer, a window-owned note, and
 * the window's Assets. Neither resizes the grid.
 */
export function useTerminalPanels(
  data: () => TerminalData,
  { status, terminal, closed, kept, elsewhere, touchKeyboard, appShowing }: MountedTerminal,
) {
  const scene = useCanvasScene(),
    assets = useAssets(),
    composer = useComposer(data)
  /** A touch card only shows; its panels are those of its maximized view. */
  const usable = computed(() => !data().mobile || data().focus)
  const canCompose = computed(
    () =>
      usable.value &&
      !appShowing.value &&
      !closed.value &&
      !elsewhere.value &&
      (kept.value || data().runtimeOffline),
  )
  const canShowAssets = computed(() => assets.enabled.value && !appShowing.value && !closed.value)

  const open = shallowRef<TerminalPanel>()
  /** Asset pushed to this terminal and opened from its notice, scrolled into view and expanded. */
  const requestedAsset = shallowRef<{ assetId: string }>()
  const shown = computed(() =>
    (open.value === 'composer' ? canCompose.value : canShowAssets.value) ? open.value : undefined,
  )
  function show(panel: TerminalPanel) {
    if (open.value === panel || (panel === 'composer' && !canCompose.value)) return
    close()
    open.value = panel
  }
  function close(focusTerminal = false) {
    const panel = open.value
    if (!panel) return
    open.value = undefined
    requestedAsset.value = undefined
    if (!touchKeyboard.value) {
      if (focusTerminal) terminal.value?.focus()
    } else if (panel === 'composer') terminal.value?.composerKeyboard()
  }
  function toggle(panel: TerminalPanel) {
    if (open.value === panel) close(true)
    else show(panel)
  }
  // A composer that may not be shown closes for good; Assets come back once they may be.
  watch(canCompose, (value) => {
    if (!value && open.value === 'composer') close()
  })
  watch(scene.reveal.terminalAssets, (request) => {
    const { terminalId, focus } = data()
    if (
      request?.terminalId !== terminalId ||
      (request.mode === 'maximized') !== focus ||
      elsewhere.value ||
      !usable.value ||
      !canShowAssets.value
    )
      return
    show('assets')
    requestedAsset.value = request
  })

  return {
    canCompose,
    canShowAssets,
    shown,
    show,
    close,
    toggle,
    requestedAsset,
    /** The closed composer holds text that was not sent. */
    draft: computed(
      () =>
        open.value !== 'composer' &&
        !status.value.composerSending &&
        composerHasContent(composer.value.content),
    ),
    /** An Asset came or changed since the closed list was last open. */
    unseen: computed(() => open.value !== 'assets' && assets.unseen(data().terminalId)),
  }
}
