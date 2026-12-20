import type { TerminalRef } from '../../../../shared/ids.ts'
import { shallowRef, watch } from 'vue'
import { log } from '../../utils/diagnostics/log.ts'
import { sameCompletion } from '../../../../shared/completion.ts'
import type { PaneFocus } from '../../utils/workspace/completion-focus.ts'
import { interactive, online, paused, sessions, type Session } from './terminal-session.ts'

// Which pane the user is reading: the focused pane of the window that has logical attention,
// while its card is really on screen. A completion painted there is reported as read.

let logicalFocus: TerminalRef | undefined
let readObserver: IntersectionObserver | undefined,
  readHost: HTMLElement | undefined,
  readVisible = false
export const terminalReadFocus = shallowRef<PaneFocus>()
watch(
  terminalReadFocus,
  () => {
    for (const session of sessions.values()) reportViewState(session)
  },
  { flush: 'sync' },
)

/** Logical attention is independent of the DOM keyboard/input controller. */
export function prepareTerminalReadFocus(focus: TerminalRef) {
  const session = sessions.get(focus.terminalId)
  if (session && online(session)) {
    session.readGeneration = (session.readGeneration || 0) + 1
    session.readGesture = true
    session.completion = undefined
    session.readCompletion = undefined
  }
  refreshReadFocus()
}
/** The gesture that moved attention is over: completions painted from now on count as seen. */
export function finishTerminalReadGesture() {
  for (const session of sessions.values())
    if (session.readGesture) {
      session.readGesture = false
      session.connection?.send({ type: 'completion-fence', generation: session.readGeneration })
    }
}
export function setTerminalReadFocus(focus?: TerminalRef) {
  logicalFocus = focus
  refreshReadFocus()
}
export function refreshReadFocus() {
  const session = logicalFocus && sessions.get(logicalFocus.terminalId)
  const host = session?.host
  if (host !== readHost) {
    readObserver?.disconnect()
    readHost = host
    readVisible = false
    if (host) {
      readObserver ??= new IntersectionObserver((entries) => {
        const entry = entries.find((entry) => entry.target === readHost)
        if (entry) {
          readVisible = entry.isIntersecting
          refreshReadFocus()
        }
      })
      readObserver.observe(host)
    }
  }
  const paneId = session?.state.focusedPaneId
  if (
    !session ||
    !paneId ||
    !readVisible ||
    document.hidden ||
    !document.hasFocus() ||
    session.viewVisible === false ||
    !interactive(session) ||
    !online(session) ||
    paused(session)
  ) {
    terminalReadFocus.value = undefined
    return
  }
  const painted =
    !session.state.transitioning && session.completion?.focusedPaneId === paneId
      ? session.completion.panes.find((pane) => pane.id === paneId)?.completion
      : undefined
  const next: PaneFocus = { ...logicalFocus!, paneId, ...(painted ? { painted } : {}) }
  const previous = terminalReadFocus.value
  if (
    !previous ||
    previous.terminalId !== next.terminalId ||
    previous.paneId !== next.paneId ||
    !sameCompletion(previous.painted, next.painted)
  )
    terminalReadFocus.value = next
  const current = session.metadata?.panes.find((pane) => pane.id === paneId)
  if (
    current?.status !== 'done' ||
    !painted ||
    !sameCompletion(current.completion, painted) ||
    (session.readCompletion?.paneId === paneId &&
      sameCompletion(session.readCompletion.completion, painted))
  )
    return
  session.readCompletion = { paneId, completion: painted }
  session.connection!.send({
    type: 'completion-read',
    generation: session.readGeneration || 0,
    paneId,
    ...painted,
  })
}
export function clearReadFocus() {
  logicalFocus = undefined
  terminalReadFocus.value = undefined
  readObserver?.disconnect()
  readHost = undefined
  readVisible = false
}

/** Tells the server whether this view shows the window, and whether the user is reading it. */
export function reportViewState(session: Session) {
  if (!online(session)) return
  const visible =
    !!session.host?.isConnected &&
    session.viewVisible !== false &&
    !document.hidden &&
    !session.editing &&
    !session.appShowing
  const focus = terminalReadFocus.value
  const focused = visible && !!focus && focus.terminalId === session.target.terminalId
  if (session.reportedVisible === visible && session.reportedFocused === focused) return
  session.reportedVisible = visible
  session.reportedFocused = focused
  session.connection!.send({ type: 'view-visible', visible, focused })
  log('view', { w: session.logId, visible, focused })
}
export function syncViewVisibility(session: Session) {
  refreshReadFocus()
  reportViewState(session)
}
