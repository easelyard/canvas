import { isCompletionToken } from '../../../../shared/completion.ts'
import { isLayoutToken } from '../../../../shared/pane-context.ts'
import { isMouseAreas } from '../../../../shared/terminal-mouse.ts'
import { isWindowMetadata } from '../../../../shared/window-metadata.ts'
import { apiContext, isCurrentApi, uuid } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { terminalInputHasFocus } from '../../utils/terminal/terminal-reconnect.ts'
import { receiveDownload } from '../files/downloads.ts'
import { discardComposerDraft } from './composers.ts'
import { blurTerminal } from './terminal-keys.ts'
import { receiveWindowState, removeWindowStates } from './window-states.ts'
import { receiveDirectory } from './directories.ts'
import type { TerminalConnection } from '../../utils/terminal/terminal-channels.ts'
import { log, logging } from '../../utils/log.ts'
import { openTerminalConnection, terminalAccess } from './terminal-connection.ts'
import {
  liveTerminalMetadata,
  metadataPublishedAt,
  sawServerTime,
  updateMetadata,
} from './terminal-metadata.ts'
import {
  endFocusSize,
  present,
  schedulePresentation,
  terminalFont,
  updateFocusSize,
} from './terminal-presentation.ts'
import { refreshReadFocus, syncViewVisibility } from './terminal-read-focus.ts'
import {
  afterPaint,
  anyShown,
  claimFocus,
  disposeSession,
  inputElement,
  online,
  rememberClosedView,
  sessions,
  setState,
  isShown,
  takenOver,
  type CompletionFrame,
  type Session,
} from './terminal-session.ts'
import { receiveUrl } from './urls.ts'
import { playBellSound } from '../notifications/notification-settings.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import type { TerminalGraphics } from '../../../../shared/terminal-graphics.ts'

// A session's stream: the connection, what arrives on it, and when the screen shows it.

function clearPickerPing(session: Session) {
  if (session.pickerPing) clearTimeout(session.pickerPing.timer)
  session.pickerPing = undefined
}
/** Lets pending uploads proceed; after a file picker, first proves the connection is alive. */
export function refreshUploads(session: Session) {
  if (!session.uploads.hasPending) {
    session.uploadUnverified = false
    clearPickerPing(session)
    return
  }
  const connection = session.connection
  // A picker may deliver its change event while the page is still hidden.
  // Probe this connection only after return, without spending background retry time.
  if (session.uploadUnverified && !session.pickerPing && isShown(session) && online(session)) {
    const id = uuid()
    const timer = setTimeout(() => {
      if (session.pickerPing?.id !== id || session.connection !== connection) return
      clearPickerPing(session)
      if (!session.surface.ownerDocument.hidden)
        connectionFailed(session, t('terminal.connection.timeout'))
    }, 3000)
    session.pickerPing = { id, timer }
    connection!.send({ type: 'ping', id })
  }
  session.uploads.next()
}
/** Pending uploads wait until the next connection, or this one after an absence, answers a ping. */
function doubtUploads(session: Session) {
  clearPickerPing(session)
  if (session.uploads.hasPending) session.uploadUnverified = true
}

/** Ends the connection. The screen stays as it was until another connection's first frame. */
export function disconnect(session: Session) {
  firstFrameFontWait.delete(session)
  const connection = session.connection
  session.connection = undefined
  if (connection) log('channel', { w: session.logId, state: 'close' })
  doubtUploads(session)
  session.touchpad.cancel()
  session.pasteChoice?.abort()
  updateMetadata(session)
  session.reportedVisible = undefined
  session.reportedFocused = undefined
  session.completion = undefined
  session.readGeneration = 0
  session.readGesture = false
  session.connectionRevision++
  session.mirror.detach()
  session.painter.setGraphics()
  session.painter.setMouseAreas([])
  session.shown = -1
  session.awaitingPaint = []
  endFocusSize(session)
  session.handedLease = undefined
  connection?.close()
  session.uploads.disconnected()
  session.resizing = false
  session.presentationRevision++
  setState(session, {
    readOnly: true,
    linkDoubt: false,
    presentation: undefined,
    presentationCancelling: false,
    focusResize: undefined,
  })
}
export function connectionFailed(
  session: Session,
  error = t('terminal.connection.disconnected'),
  retry = true,
) {
  disconnect(session)
  session.connectionError = error
  session.reconnect.failed(retry)
}
/** The native window is gone: every view of it closes for good. */
export function windowRemoved(session: Session, at?: unknown) {
  const { terminalId } = session.target
  removeWindowStates(terminalId)
  if (session.state.status !== 'closed') {
    session.selectionRevision++
    session.uploads.invalidate(t('terminal.closed'))
    session.reconnect.stop()
    disconnect(session)
    session.fileRead?.abort()
    session.fileRead = undefined
    session.uploads.clear()
    session.keyboard?.blur()
    session.desktopInput?.element.blur()
    // Before the cards close their composers, which would store what is left in them.
    discardComposerDraft(session.target)
    setState(session, {
      status: 'closed',
      error: undefined,
      retryAttempt: undefined,
      fileReading: false,
    })
  }
  const key = session.target.terminalId
  metadataPublishedAt.set(key, { runtimeId: session.target.runtimeId, at: sawServerTime(at) })
  if (liveTerminalMetadata.value.get(key) !== null) {
    const next = new Map(liveTerminalMetadata.value)
    next.set(key, null)
    liveTerminalMetadata.value = next
  }
  // A closed terminal keeps no screen or listeners; only its name remains for the card showing it.
  if (sessions.get(key) === session) {
    rememberClosedView(session)
    sessions.delete(key)
    disposeSession(session)
  }
}

/** Content that was hidden shows again once a fresh frame is on screen. */
function resumed(session: Session) {
  if (!session.resuming) return
  session.resuming = false
  setState(session, { layoutRestoring: false })
  // An explicit return may focus the input while its fresh frame is pending.
  // Claim it only if the user has not moved focus elsewhere in the meantime.
  if (terminalInputHasFocus(inputElement(session))) claimFocus(session)
}
/** The layout editor or a captured app takes the place of the terminal's content, or gives it back. */
export function setContentHidden(
  session: Session,
  reason: 'editing' | 'appShowing',
  value: boolean,
) {
  if (session[reason] === value) return
  const wasHidden = !!(session.editing || session.appShowing)
  session[reason] = value
  const hidden = !!(session.editing || session.appShowing)
  if (hidden) {
    session.touchpad.cancel()
    session.desktopInput?.element.blur()
    session.keyboard?.blur()
    session.resuming = false
  } else if (wasHidden && session.state.status === 'connected') session.resuming = true
  setState(session, { layoutRestoring: session.resuming })
  syncViewVisibility(session)
  if (hidden) present(session)
  else schedulePresentation(session)
}

/** When the first cell message not yet on screen arrived, for the diagnostic log. */
const received = new WeakMap<Session, number>()
/** A cell message. One that does not apply means the stream is lost: open the channel again. */
function cells(session: Session, bytes: Uint8Array) {
  let change: { frame: boolean; rows: number[] }
  try {
    change = session.mirror.apply(bytes)
  } catch {
    log('cells-error', { w: session.logId, bytes: bytes.length })
    connectionFailed(session)
    return
  }
  if (logging()) {
    const { revision, cols, rows } = session.mirror
    // A paint may show several messages at once: its delay counts from the first of them.
    if (!received.has(session)) received.set(session, performance.now())
    log('cells', {
      w: session.logId,
      kind: change.frame ? 'frame' : 'patch',
      rev: revision,
      bytes: bytes.length,
      cols,
      rows,
      changed: change.rows.length,
    })
  }
  session.selection.changed(change)
  session.painter.update(change)
  if (!change.frame) return
  // The window's default background also fills the card around the grid.
  if (session.host) session.host.style.backgroundColor = session.painter.background
  session.completion = undefined
  refreshReadFocus()
  if (session.resuming) afterPaint(session, () => resumed(session))
}
/** Code points above the eagerly loaded text slice (U+0000-2E7F) may need on-demand font slices. */
const ON_DEMAND_FONT_CODEPOINT = 0x2e7f
/** Fail-open budget for loading on-demand font slices before revealing the first frame. */
const FIRST_FRAME_FONT_TIMEOUT_MS = 1500
const firstFrameFontWait = new WeakMap<Session, number>()

function collectNonAscii(clusters: readonly string[], seen: Set<string>) {
  for (const cluster of clusters) {
    for (const ch of cluster) {
      if ((ch.codePointAt(0) ?? 0) > ON_DEMAND_FONT_CODEPOINT) seen.add(ch)
    }
  }
}

/** Collects unique characters above U+2E7F in the screen, or '' when the frame is ASCII/text-only. */
export function nonAsciiFontSample(
  lines: readonly (readonly { text: string | string[] }[])[],
): string {
  const seen = new Set<string>()
  for (const runs of lines) {
    for (const run of runs) {
      if (typeof run.text !== 'string') collectNonAscii(run.text, seen)
    }
  }
  return seen.size ? [...seen].join('') : ''
}

/** Awaits on-demand fonts for `sample`, failing open after `timeoutMs` or on rejection. */
function waitForFirstFrameFonts(
  fonts: Pick<FontFaceSet, 'load'>,
  font: string,
  sample: string,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    Promise.resolve(fonts.load(font, sample)).then(finish, finish)
  })
}

function revealFirstFrame(session: Session, host: HTMLElement) {
  const sample = nonAsciiFontSample(session.mirror.lines)
  const fonts =
    host.ownerDocument?.fonts ?? (typeof document !== 'undefined' ? document.fonts : undefined)
  if (!sample || typeof fonts?.load !== 'function') {
    firstFrameFontWait.delete(session)
    setState(session, { screenReady: true })
    return
  }
  const connectionRevision = session.connectionRevision
  if (firstFrameFontWait.get(session) === connectionRevision) return
  firstFrameFontWait.set(session, connectionRevision)
  const family = session.painter.element?.style?.fontFamily || terminalFont(session.fontSize).family
  const font = `${session.fontSize}px ${family}`
  void waitForFirstFrameFonts(fonts, font, sample, FIRST_FRAME_FONT_TIMEOUT_MS).then(() => {
    if (firstFrameFontWait.get(session) === connectionRevision) firstFrameFontWait.delete(session)
    if (
      session.connectionRevision !== connectionRevision ||
      session.state.screenReady ||
      !session.host?.isConnected
    )
      return
    setState(session, { screenReady: true })
    present(session)
  })
}

/** The painter put a revision on screen. */
export function painted(session: Session, revision: number) {
  const { mirror, painter, host } = session
  const cell = painter.metrics
  const previous = session.painted
  const next = (session.painted = {
    cols: mirror.cols,
    rows: mirror.rows,
    width: mirror.cols * cell.width,
    height: mirror.rows * cell.height,
  })
  session.shown = revision
  if (logging()) {
    const since = received.get(session)
    received.delete(session)
    log('painted', {
      w: session.logId,
      rev: revision,
      ms: since === undefined ? undefined : performance.now() - since,
    })
  }
  const cursor = painter.cursorBox()
  if (cursor) session.desktopInput?.moveTo(cursor)
  const due = session.awaitingPaint.filter((entry) => entry.revision <= revision)
  session.awaitingPaint = session.awaitingPaint.filter((entry) => entry.revision > revision)
  for (const entry of due) entry.run()
  if (!session.state.screenReady && host?.isConnected) revealFirstFrame(session, host)
  present(session)
  refreshReadFocus()
  if (previous?.width !== next.width || previous.height !== next.height)
    schedulePresentation(session)
}

function completionFrame(message: Record<string, unknown>): CompletionFrame | undefined {
  if (!Number.isSafeInteger(message.generation)) return
  return {
    generation: message.generation as number,
    layout: isLayoutToken(message.layout) ? message.layout : undefined,
    focusedPaneId: typeof message.focusedPaneId === 'string' ? message.focusedPaneId : undefined,
    completion: isCompletionToken(message.completion) ? message.completion : undefined,
  }
}
/** One of the window's own states. A program that takes over its input puts the keyboard away. */
function receiveState(session: Session, message: Record<string, unknown>) {
  const held = takenOver(session)
  if (!receiveWindowState(session.target.terminalId, message)) return false
  if (takenOver(session) !== held) {
    if (!held && session.state.keyboardRequested) blurTerminal(session)
    // The input reads whether it may be typed into as the state changes.
    setState(session, {})
    present(session)
  }
  return true
}
function receiveMouseAreas(session: Session, message: Record<string, unknown>) {
  if (isMouseAreas(message.areas)) session.painter.setMouseAreas(message.areas)
}

function receiveMetadata(session: Session, message: Record<string, unknown>) {
  if (isWindowMetadata(message.window) && message.window.id === session.target.terminalId)
    updateMetadata(session, message.window, message.at)
}

function receiveCompletion(session: Session, message: Record<string, unknown>) {
  const frame = completionFrame(message)
  // It follows the cells that painted it: it counts once those are on screen.
  if (frame?.generation === session.readGeneration)
    afterPaint(session, () => {
      if (frame.generation !== session.readGeneration) return
      session.completion = frame
      refreshReadFocus()
    })
}

function receivePaneFocus(session: Session, message: Record<string, unknown>) {
  setState(session, {
    focusedPaneId: typeof message.paneId === 'string' ? message.paneId : undefined,
  })
}

function receiveClipboard(session: Session, message: Record<string, unknown>) {
  if (typeof message.data === 'string') session.clipboard.programCopy(message.data)
}

function receivePresentation(
  session: Session,
  connection: TerminalConnection,
  message: Record<string, unknown>,
) {
  // The server answers every request in turn. Ownership of one this view has already ended
  // is followed by its release, which would read as another view taking the window.
  if (message.owned === true && message.token !== session.focusResize?.token) {
    // The size this view had on its channel before passed to this one. A view no longer
    // maximized gives it back; a maximized one asks again and the window keeps its size, or
    // holds it until it is restored.
    if (typeof message.token !== 'string') return
    if (!session.magnified) connection.send({ type: 'focus-resize-end', token: message.token })
    else if (!session.focusResize) session.handedLease = message.token
    return
  }
  const revision = ++session.presentationRevision
  const presentation = {
    maximized: message.maximized === true,
    owned: message.owned === true,
    ...(typeof message.token === 'string' && Number.isSafeInteger(message.lease)
      ? { token: message.token, lease: message.lease as number }
      : {}),
  }
  const update = () => {
    if (session.presentationRevision !== revision) return
    if (!presentation.owned && session.state.presentation?.owned && session.focusResize)
      session.focusResize.suspended = true
    setState(session, { presentation, presentationCancelling: false })
    schedulePresentation(session)
  }
  // A view that resumes shows its fresh frame first; one that pauses is covered at once.
  if (presentation.maximized && !presentation.owned) update()
  else afterPaint(session, update)
}

function receiveStatus(session: Session, message: Record<string, unknown>, probe: boolean) {
  if (message.status === 'removed') return windowRemoved(session, message.at)
  if (message.status === 'closed' || message.status === 'error')
    return connectionFailed(session, typeof message.error === 'string' ? message.error : undefined)
  if (message.status !== 'connected' && message.status !== 'connecting') return
  const restoreInputFocus =
    probe && message.status === 'connected' && session.state.status !== 'connected'
  if (message.status === 'connected') session.reconnect.connected()
  setState(session, {
    status: message.status,
    error: undefined,
    retryAttempt: message.status === 'connected' ? undefined : session.state.retryAttempt,
    readOnly: message.readOnly === true,
  })
  syncViewVisibility(session)
  // A maximized view asks for its size at once, so the loading panel and that wait are one.
  updateFocusSize(session)
  present(session)
  schedulePresentation(session)
  if (
    restoreInputFocus &&
    session.host?.isConnected &&
    session.viewVisible !== false &&
    terminalInputHasFocus(inputElement(session))
  )
    claimFocus(session)
}

function receiveFocusResize(session: Session, message: Record<string, unknown>) {
  const request = session.focusResize
  if (!request) return
  // A competing view's token can revoke our request, but a late ended
  // acknowledgement from an older request must not end the new one.
  const revoked = !message.owned && message.reason === 'superseded'
  if (message.token !== request.token && !revoked) return
  request.suspended = message.owned !== true
  setState(session, { focusResize: { owned: message.owned === true } })
  present(session)
  schedulePresentation(session)
}

interface Received {
  session: Session
  connection: TerminalConnection
  message: Record<string, unknown>
  probe: boolean
}

const handlers = new Map<string, (received: Received) => void>([
  ['mouse-areas', ({ session, message }) => receiveMouseAreas(session, message)],
  ['metadata', ({ session, message }) => receiveMetadata(session, message)],
  ['completion-frame', ({ session, message }) => receiveCompletion(session, message)],
  [
    'graphics',
    ({ session, message }) => session.painter.setGraphics(message.graphics as TerminalGraphics),
  ],
  ['pane-focus', ({ session, message }) => receivePaneFocus(session, message)],
  ['clipboard', ({ session, message }) => receiveClipboard(session, message)],
  [
    'bell',
    ({ session }) => {
      if (!useWorkspaceStore().muted(session.target.terminalId)) playBellSound()
    },
  ],
  [
    'presentation',
    ({ session, connection, message }) => receivePresentation(session, connection, message),
  ],
  ['status', ({ session, message, probe }) => receiveStatus(session, message, probe)],
  ['focus-resize', ({ session, message }) => receiveFocusResize(session, message)],
])

/** A JSON message; `probe` marks a connection that replaced a lost one. */
function receive(
  session: Session,
  connection: TerminalConnection,
  message: Record<string, unknown>,
  probe: boolean,
) {
  if (message.type === 'pong' && session.pickerPing?.id === message.id) {
    clearPickerPing(session)
    session.uploadUnverified = false
    refreshUploads(session)
    return
  }
  if (
    receiveDownload(connection, message) ||
    receiveState(session, message) ||
    receiveDirectory(connection, message) ||
    receiveUrl(connection, message) ||
    session.uploads.receive(message)
  )
    return
  handlers.get(String(message.type))?.({ session, connection, message, probe })
}

export async function connect(session: Session, probe: boolean) {
  const revision = ++session.connectionRevision,
    context = apiContext()
  if (probe) {
    try {
      const runtimeIds = await terminalAccess(context)
      if (session.connectionRevision !== revision) return
      if (runtimeIds === 'expired') {
        connectionFailed(session, t('terminal.connection.expired'), false)
        return
      }
      if (!runtimeIds.has(session.target.runtimeId)) {
        connectionFailed(session, t('terminal.connection.removed'), false)
        return
      }
    } catch {
      if (session.connectionRevision === revision)
        connectionFailed(session, t('terminal.connection.failed'))
      return
    }
  }
  if (session.connectionRevision !== revision || !isShown(session)) return
  const connection: TerminalConnection = openTerminalConnection(
    context,
    session.target,
    session.view,
    {
      message: (message) => {
        if (isCurrentApi(context)) receive(session, connection, message, probe)
      },
      cells: (bytes) => {
        if (isCurrentApi(context)) cells(session, bytes)
      },
      // The server ends a channel when the connection changed, and the socket when the session
      // expired. The reconnect probe verifies the session before signing out.
      closed: (end) => {
        log('channel', { w: session.logId, state: end === 'failed' ? 'error' : end })
        connectionFailed(
          session,
          end === 'failed'
            ? t('terminal.connection.failed')
            : end === 'stalled'
              ? t('terminal.connection.timeout')
              : undefined,
        )
      },
      // A working agent's screen keeps changing, so there silence can mean a stuck socket.
      watching: () =>
        !!session.reportedVisible &&
        !!session.metadata?.panes.some((pane) => pane.status === 'working'),
      busy: () => session.uploads.transferring,
      doubted: (on) => {
        if (session.connection !== connection || session.state.linkDoubt === on) return
        log('channel', { w: session.logId, state: on ? 'doubt' : 'clear' })
        setState(session, { linkDoubt: on })
      },
    },
    anyShown,
  )
  session.connection = connection
  log('channel', { w: session.logId, state: 'open' })
}

/** The page went to the background or came back. */
export function terminalVisibilityChanged(session: Session) {
  syncViewVisibility(session)
  if (session.surface.ownerDocument.hidden) {
    doubtUploads(session)
    // Typed just before leaving, it would land in whatever the screen shows on return.
    session.view.forgetInput()
    session.reconnect.pause()
    // Keep healthy connections alive. Pending authentication and handshakes are
    // restarted in the foreground instead of timing out behind the user.
    if (session.state.status !== 'connected') disconnect(session)
  } else if (isShown(session)) {
    if (session.state.status === 'connected') {
      if (session.connection?.open) session.reconnect.connected()
      else connectionFailed(session)
    } else session.reconnect.resume()
    refreshUploads(session)
  }
}
