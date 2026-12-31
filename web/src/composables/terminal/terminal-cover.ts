import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { logIdentifier } from '../../../../shared/log-line.ts'
import type { TerminalData } from '../../api/types.ts'
import { log } from '../../utils/log.ts'
import { useHeld } from '../held.ts'
import type { MountedTerminal } from './mounted-terminal.ts'
import type { TerminalStatus } from './terminal-session.ts'

/** How long a lost link keeps the last frame before the card admits it is disconnected. */
const PRESENCE_GRACE_MS = 1000

/** What covers a card's terminal: a frame that does not fit yet, or the state it is in. */
export function useTerminalCover(
  { status, adopted, connected, closed, kept, elsewhere, appShowing }: MountedTerminal,
  data: () => TerminalData,
  discovering?: Readonly<Ref<boolean>>,
) {
  // A brief loss of presence holds the last frame under the interrupted cover. If it persists,
  // the card shows disconnected; from then on automatic retries keep that presentation until the
  // terminal really is connected again, so the state never oscillates through "reconnecting".
  const holding = ref(false)
  const latched = ref(false)
  const lastError = ref<string>()
  let everConnected = !!adopted
  let timer: ReturnType<typeof setTimeout> | undefined
  const clearTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }
  watch(
    [status, closed],
    ([current]) => {
      if (closed.value || current.status === 'closed') {
        clearTimer()
        holding.value = false
        latched.value = false
        lastError.value = undefined
        return
      }
      if (current.status === 'connected') {
        everConnected = true
        clearTimer()
        holding.value = false
        latched.value = false
        lastError.value = undefined
        return
      }
      if (current.error) lastError.value = current.error
      if (!everConnected) {
        if (current.status === 'disconnected') latched.value = true
        return
      }
      if (latched.value) return
      if (!holding.value) {
        holding.value = true
        timer = setTimeout(() => {
          timer = undefined
          holding.value = false
          latched.value = true
        }, PRESENCE_GRACE_MS)
      }
    },
    { immediate: true, flush: 'sync' },
  )
  onScopeDispose(clearTimer)

  /** The status as the card presents it: held interruptions and latched disconnections included. */
  const shownStatus = computed<TerminalStatus>(() => {
    const current = status.value
    if (closed.value || current.status === 'closed' || current.status === 'connected')
      return current
    if (holding.value)
      return {
        ...current,
        status: 'connecting',
        error: undefined,
        retryAttempt: undefined,
        linkDoubt: true,
      }
    if (latched.value)
      return {
        ...current,
        status: 'disconnected',
        error: current.error ?? lastError.value,
        retryAttempt: undefined,
        linkDoubt: false,
      }
    return current
  })
  /** A held frame stays in its host; a latched disconnection is shown as it would be raw. */
  const shownKept = computed(() => {
    if (closed.value) return false
    if (holding.value) return true
    if (shownStatus.value.status === 'disconnected' && latched.value) return data().available
    return kept.value
  })

  // The cover over an unsettled frame stays long enough to be seen as one, then fades.
  const covered = useHeld(() => !!(status.value.transitioning || status.value.layoutRestoring), 240)
  // A terminal that has no frame to show is under the loading panel in the cover's own material,
  // until its first settled one: loading and a cover that follows are one. A maximized terminal
  // that lost its connection has none either: the server gave its size up, so the window comes
  // back in its shared shape first. A card keeps its frame, which comes back in the same shape.
  const settled = computed<boolean>((before = adopted) =>
    connected.value || holding.value
      ? before || (!!status.value.screenReady && !covered.value)
      : before && !data().focus,
  )
  const firstFrame = computed(() => !status.value.screenReady || !settled.value)
  const loading = () =>
    shownStatus.value.status === 'connecting' ||
    // The link may be stuck: the screen stays, under the notice, and takes no input.
    (connected.value && (firstFrame.value || !!status.value.linkDoubt))
  const state = computed(() => {
    if (closed.value) return 'closed'
    if (!shownKept.value) return discovering?.value ? 'loading' : 'unavailable'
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
  return { covered, firstFrame, state, status: shownStatus, kept: shownKept }
}
