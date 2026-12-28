import { logIdentifier } from '../../../../shared/log-line.ts'
import { TerminalView } from '../../utils/terminal/terminal-view.ts'
import { CellMirror } from '../../../../shared/cell-wire.ts'
import { apiFetch, isCurrentApi, uuid, type ApiContext } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { TerminalClipboard } from '../clipboard.ts'
import { TerminalInputHold } from '../../utils/terminal/terminal-input-hold.ts'
import {
  TerminalReconnect,
  terminalInputHasFocus,
} from '../../utils/terminal/terminal-reconnect.ts'
import { bindTerminalTouch } from '../../utils/terminal/terminal-touch.ts'
import { TerminalUploads } from '../../utils/terminal/uploads.ts'
import { pendingWrites } from '../pending-writes.ts'
import { CellPainter } from './cell-painter.ts'
import { openTerminalLink } from './terminal-files.ts'
import { canWrite, focusTerminal, sendInput } from './terminal-keys.ts'
import {
  schedulePresentation,
  terminalFont,
  terminalTextSize,
  terminalTheme,
} from './terminal-presentation.ts'
import { finishTerminalReadGesture, refreshReadFocus } from './terminal-read-focus.ts'
import {
  contentFocusable,
  initialStatus,
  inputActive,
  inputElement,
  maximizedElsewhere,
  online,
  setState,
  isShown,
  type Session,
} from './terminal-session.ts'
import { TerminalSelection } from './terminal-selection.ts'
import type { TerminalSettings } from './terminal-settings.ts'
import { connect, connectionFailed, painted, refreshUploads } from './terminal-stream.ts'
import { bindTerminalMouse } from './terminal-mouse.ts'
import { bindTerminalTouchpad } from './terminal-touchpad.ts'

/** Shift selects in this browser instead of reaching the program, except on a Mac. */
const selects = (event: MouseEvent) => event.shiftKey && !/Mac/.test(navigator.platform)

function uploadReadiness(
  session: Session,
  surface: HTMLElement,
  context: ApiContext,
): 'unavailable' | 'waiting' | 'ready' {
  if (
    !isCurrentApi(context) ||
    !session.host?.isConnected ||
    !contentFocusable(session) ||
    session.state.status === 'closed' ||
    session.state.status === 'disconnected' ||
    (session.state.presentation?.maximized && !session.magnified)
  )
    return 'unavailable'
  if (
    surface.ownerDocument.hidden ||
    session.uploadUnverified ||
    session.resuming ||
    !session.state.screenReady ||
    !online(session) ||
    (session.magnified && (!session.state.focusResize?.owned || maximizedElsewhere(session)))
  )
    return 'waiting'
  return 'ready'
}

function uploadUnavailableReason(session: Session) {
  return session.state.status === 'closed'
    ? t('terminal.closed')
    : maximizedElsewhere(session)
      ? t('terminal.maximized')
      : session.state.status === 'disconnected'
        ? t('terminal.upload.disconnected')
        : t('terminal.upload.targetChanged')
}

function clipboardVisible(session: Session) {
  return (
    !!session.host?.isConnected &&
    !(
      session.state.presentation?.maximized &&
      (!session.state.presentation.owned || !session.magnified)
    )
  )
}

/** A session with its screen, pointer devices and transfers; a card mounts it and adds a keyboard. */
export function createSession(
  target: Session['target'],
  settings: TerminalSettings,
  context: ApiContext,
): Session {
  const mirror = new CellMirror()
  const surface = document.createElement('div')
  surface.className = 'terminal-surface'
  Object.assign(surface.style, { transformOrigin: 'top left', width: '100%', height: '100%' })
  const painter = new CellPainter(surface, mirror, {
    font: terminalFont(terminalTextSize),
    theme: terminalTheme,
    onPaint: (revision) => painted(session, revision),
    onMetrics: () => schedulePresentation(session),
    // A selection gesture ending on a link selects.
    onLink: (uri) => {
      if (session.host?.isConnected && !session.state.transitioning && !session.selection.active)
        openTerminalLink(session, uri)
    },
  })
  const selection = new TerminalSelection(mirror, painter)
  /** May send pointer input: the user controls the window from this view. */
  const pointing = () => canWrite(session) && !session.state.transitioning
  const cell = (x: number, y: number) => painter.cellAt(x, y)
  const send = (data: string) => sendInput(session, data)
  const rowHeight = () =>
    mirror.rows ? painter.element.getBoundingClientRect().height / mirror.rows : 0
  const touching = () => session.mobile && session.magnified && pointing()
  const copyGesture = () => session.clipboard.touchSelectionCompleted()
  const touch = bindTerminalTouch(surface, {
    active: touching,
    mode: () => session.settings.touchMode,
    focus: () => focusTerminal(session),
    copyGesture,
    cell,
    send,
    rowHeight,
  })
  // The touch handler releases its mouse input first.
  surface.addEventListener('touchend', finishTerminalReadGesture)
  surface.addEventListener('touchcancel', finishTerminalReadGesture)
  // Browser uploads and composer deliveries stop if the page closes.
  const transfer = `terminal-upload:${uuid()}`
  const session: Session = {
    target: { ...target },
    logId: logIdentifier(target.terminalId),
    view: new TerminalView(uuid(), () => session.magnified),
    state: initialStatus(),
    listeners: new Set(),
    changed: () => {
      // Control can change without a DOM focus event.
      painter.setFocus(canWrite(session) && terminalInputHasFocus(inputElement(session)))
      refreshUploads(session)
      refreshReadFocus()
    },
    settings,
    mirror,
    painter,
    surface,
    fontSize: terminalTextSize,
    shown: -1,
    awaitingPaint: [],
    resuming: false,
    magnified: false,
    mobile: false,
    connectionRevision: 0,
    selectionRevision: 0,
    presentationRevision: 0,
    readGeneration: 0,
    input: new TerminalInputHold(),
    selection,
    touch,
    mouse: bindTerminalMouse(surface, {
      active: pointing,
      cell,
      send,
      hover: () => session.settings.mouseHover,
      selection,
      selects,
      withholds: (event) => painter.withholds(event),
      rowHeight,
    }),
    touchpad: bindTerminalTouchpad(surface, painter.element, {
      active: touching,
      enabled: () => session.settings.touchMode === 'touchpad',
      focus: () => focusTerminal(session),
      hover: () => session.settings.mouseHover,
      modifiers: () => session.state.modifiers,
      copyGesture,
      grid: () => mirror,
      send,
      selecting: () => selection.active,
      point: (at) => painter.setPointer(at),
      click: ({ column, row }) => {
        const uri = painter.linkAt(column, row)
        if (uri) openTerminalLink(session, uri)
      },
    }),
    clipboard: new TerminalClipboard(surface, {
      visible: () => clipboardVisible(session),
      controlsInput: () => canWrite(session),
      focused: () => inputActive(session),
      selection: () => selection.text,
      selects,
      programCopy: () => session.settings.programCopy,
      copyError: (clipboardError) => setState(session, { clipboardError }),
    }),
    reconnect: new TerminalReconnect({
      active: () => isShown(session),
      connect: (probe) => void connect(session, probe),
      waiting: (attempt) =>
        setState(session, {
          status: 'connecting',
          error: undefined,
          retryAttempt: attempt || undefined,
        }),
      failed: () => {
        session.view.forgetInput()
        setState(session, {
          status: 'disconnected',
          error: session.connectionError,
          retryAttempt: undefined,
        })
      },
      timeout: () => connectionFailed(session, t('terminal.connection.timeout')),
    }),
    uploads: new TerminalUploads({
      readiness: () => uploadReadiness(session, surface, context),
      unavailableReason: () => uploadUnavailableReason(session),
      focus: () => focusTerminal(session),
      send: (message) => !!session.connection?.send(message),
      put: async (path, file, signal) => {
        const headers = { 'Content-Type': 'application/octet-stream' }
        const response = await apiFetch(
          path,
          { method: 'PUT', body: file, headers, signal },
          context,
        )
        if (!response.ok) throw new Error('Upload failed')
      },
      changed: (upload) => {
        if (upload && ['waiting', 'preparing', 'uploading'].includes(upload.state))
          pendingWrites.start(transfer, 'upload')
        else pendingWrites.stop(transfer, 'upload')
        // Last: a change of state may begin the next upload, which reports here again.
        setState(session, { upload })
      },
    }),
  }
  return session
}

/** Ends a session for good: its devices, transfers and connection. */
export function disposeSession(session: Session) {
  session.fileRead?.abort()
  session.uploads.clear()
  session.releaseHost?.()
  session.host = undefined
  session.touch.dispose()
  session.touchpad.dispose()
  session.mouse.dispose()
  session.keyboard?.dispose()
  session.mobileInput?.dispose()
  session.desktopInput?.dispose()
  session.reconnect.pause()
  session.clipboard.dispose()
  session.painter.dispose()
}
