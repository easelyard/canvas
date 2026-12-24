import type { TerminalRef } from '../../../../shared/ids.ts'
import { shallowRef, watch } from 'vue'
import { log } from '../../utils/log.ts'
import { sameCompletion, type CompletionToken } from '../../../../shared/completion.ts'
import {
  samePane,
  type PaneFocus,
  type WindowTarget,
} from '../../utils/workspace/completion-focus.ts'
import { interactive, online, paused, sessions, type Session } from './terminal-session.ts'

// Which pane the user is reading: the focused pane of the window that has logical attention,
// while its card is really on screen. A completion painted there is reported as read.

let logicalFocus: WindowTarget | undefined
let reported: CompletionToken | undefined
let readObserver: IntersectionObserver | undefined,
  readHost: HTMLElement | undefined,
  readVisible = false
export const terminalReadFocus = shallowRef<PaneFocus>()
watch(
  terminalReadFocus,
  (current, previous) => {
    reported = undefined
    if (previous?.terminalId === current?.terminalId) return
    for (const id of [previous?.terminalId, current?.terminalId]) {
      const session = id && sessions.get(id)
      if (session) reportViewState(session)
    }
  },
  { flush: 'sync' },
)

/** Logical attention is independent of the DOM keyboard/input controller. */
export function prepareTerminalReadFocus(focus: TerminalRef) {
  const session = sessions.get(focus.terminalId)
  if (session && online(session)) {
    session.readGeneration++
    session.readGesture = true
    session.completion = undefined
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
export function setTerminalReadFocus(focus?: WindowTarget) {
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
      readObserver = new host.ownerDocument.defaultView!.IntersectionObserver((entries) => {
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
    (logicalFocus?.paneId && logicalFocus.paneId !== paneId) ||
    !readVisible ||
    session.surface.ownerDocument.hidden ||
    !session.surface.ownerDocument.hasFocus() ||
    session.viewVisible === false ||
    !interactive(session) ||
    !online(session) ||
    paused(session)
  ) {
    terminalReadFocus.value = undefined
    return
  }
  const next = { terminalId: session.target.terminalId, paneId }
  if (!samePane(terminalReadFocus.value, next)) terminalReadFocus.value = next
  const frame = session.completion
  if (
    session.state.transitioning ||
    frame?.focusedPaneId !== paneId ||
    !frame.completion ||
    sameCompletion(reported, frame.completion)
  )
    return
  if (
    session.connection!.send({
      type: 'completion-read',
      generation: frame.generation,
      paneId,
      ...frame.completion,
    })
  )
    reported = frame.completion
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
    !session.surface.ownerDocument.hidden &&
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
