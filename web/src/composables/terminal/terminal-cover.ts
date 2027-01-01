import { computed, watch, type Ref } from 'vue'
import { logIdentifier } from '../../../../shared/log-line.ts'
import type { TerminalData } from '../../api/types.ts'
import { log } from '../../utils/log.ts'
import { useHeld } from '../held.ts'
import type { MountedTerminal } from './mounted-terminal.ts'

/** What covers a card's terminal: a frame that does not fit yet, or the state it is in. */
export function useTerminalCover(
  { status, adopted, connected, closed, kept, elsewhere, appShowing }: MountedTerminal,
  data: () => TerminalData,
  discovering?: Readonly<Ref<boolean>>,
) {
  // The cover over an unsettled frame stays long enough to be seen as one, then fades.
  const covered = useHeld(() => !!(status.value.transitioning || status.value.layoutRestoring), 240)
  // A terminal that has no frame to show is under the loading panel in the cover's own material,
  // until its first settled one: loading and a cover that follows are one. A maximized terminal
  // that lost its connection has none either: the server gave its size up, so the window comes
  // back in its shared shape first. A card keeps its frame, which comes back in the same shape.
  const settled = computed<boolean>((before = adopted) =>
    connected.value
      ? before || (!!status.value.screenReady && !covered.value)
      : before && !data().focus,
  )
  const firstFrame = computed(() => !status.value.screenReady || !settled.value)
  const loading = () =>
    status.value.status === 'connecting' ||
    // The link may be stuck: the screen stays, under the notice, and takes no input.
    (connected.value && (firstFrame.value || !!status.value.linkDoubt))
  const state = computed(() => {
    if (closed.value) return 'closed'
    if (!kept.value) return discovering?.value ? 'loading' : 'unavailable'
    if (elsewhere.value) return 'maximized'
    return !appShowing.value && loading() ? 'loading' : undefined
  })
  watch(
    () => state.value === 'loading',
    (on) =>
      log('loading', {
        w: logIdentifier(data().terminalId),
        on,
        opaque: firstFrame.value,
      }),
  )
  return { covered, firstFrame, state, status, kept }
}
